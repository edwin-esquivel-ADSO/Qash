import {
  DEFAULT_USER_ID,
  initializeDatabase,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import { createTransactionService } from '../services/transactions';
import type { ITransactionService } from '../types/services';

interface NodeSqliteRunInfo {
  lastInsertRowid: number | bigint;
  changes: number | bigint;
}

interface NodeSqliteStatement {
  run: (...args: SQLiteBindValue[]) => NodeSqliteRunInfo;
  get: (...args: SQLiteBindValue[]) => unknown;
  all: (...args: SQLiteBindValue[]) => unknown[];
}

interface NodeSqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => NodeSqliteStatement;
  close: () => void;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => NodeSqliteDatabase;
};

function bindArgs(params?: SQLiteBindParams): SQLiteBindValue[] {
  if (!params) return [];
  if (!Array.isArray(params)) {
    throw new Error('El adaptador de pruebas solo acepta parámetros posicionales.');
  }
  return params;
}

function createInMemoryDb(): IQashDatabase {
  const raw = new DatabaseSync(':memory:');
  return {
    async execAsync(source) {
      raw.exec(source);
    },
    async runAsync(source, params) {
      const stmt = raw.prepare(source);
      const res = stmt.run(...bindArgs(params));
      return {
        lastInsertRowId: Number(res.lastInsertRowid),
        changes: Number(res.changes),
      };
    },
    async getFirstAsync<T>(source: string, params?: SQLiteBindParams): Promise<T | null> {
      const stmt = raw.prepare(source);
      const row = stmt.get(...bindArgs(params)) as T | undefined;
      return row ?? null;
    },
    async getAllAsync<T>(source: string, params?: SQLiteBindParams): Promise<T[]> {
      const stmt = raw.prepare(source);
      return stmt.all(...bindArgs(params)) as T[];
    },
    async withTransactionAsync(task) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        await task();
        raw.exec('COMMIT');
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // SQLite ya revirtió la transacción.
        }
        throw err;
      }
    },
    async closeAsync() {
      raw.close();
    },
  };
}

describe('CRUD de Gastos e Ingresos e Historial Filtrable (A2)', () => {
  let db: IQashDatabase;
  let service: ITransactionService;

  beforeEach(async () => {
    db = createInMemoryDb();
    await initializeDatabase(db);
    service = createTransactionService(db);
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('crea gastos e ingresos con timestamp automático o manual, ubicación opcional y ahorro', async () => {
    const expense = await service.create({
      categoria_id: 'cat-food',
      monto: 18500,
      tipo: 'gasto',
      descripcion: 'Almuerzo ejecutivo',
      ubicacion: 'D1 Centro',
    });

    expect(expense.id).toMatch(/^tx-/);
    expect(expense.usuario_id).toBe(DEFAULT_USER_ID);
    expect(expense.origen).toBe('manual');
    expect(expense.ubicacion).toBe('D1 Centro');
    expect(expense.ahorro_asignado).toBeUndefined();
    expect(Number.isNaN(new Date(expense.fecha_registro).getTime())).toBe(false);

    const income = await service.create({
      categoria_id: 'cat-salary',
      monto: 1000000,
      tipo: 'ingreso',
      descripcion: 'Quincena Nequi',
      fecha_registro: '2026-12-01T14:30:00.000Z',
      origen: 'notificacion',
      ahorro_asignado: 200000,
    });

    expect(income.origen).toBe('notificacion');
    expect(income.ahorro_asignado).toBe(200000);

    const fetched = await service.getById(income.id);
    expect(fetched).toEqual(income);
  });

  test('rechaza montos inválidos, desbordamientos, fechas inválidas y ahorro en gastos', async () => {
    await expect(
      service.create({
        categoria_id: 'cat-food',
        monto: 0,
        tipo: 'gasto',
        descripcion: 'Cero',
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-food',
        monto: Number.NaN,
        tipo: 'gasto',
        descripcion: 'NaN',
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-food',
        monto: 1e25,
        tipo: 'gasto',
        descripcion: 'Overflow',
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-inexistente',
        monto: 5000,
        tipo: 'gasto',
        descripcion: 'No existe',
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-salary',
        monto: 5000,
        tipo: 'gasto',
        descripcion: 'Tipo cruzado',
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-food',
        monto: 50000,
        tipo: 'gasto',
        descripcion: 'Ahorro en gasto',
        ahorro_asignado: 10000,
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-salary',
        monto: 100000,
        tipo: 'ingreso',
        descripcion: 'Ahorro excesivo',
        ahorro_asignado: 150000,
      }),
    ).rejects.toThrow();

    await expect(
      service.create({
        categoria_id: 'cat-food',
        monto: 10000,
        tipo: 'gasto',
        descripcion: 'Fecha imposible',
        fecha_registro: '2026-02-31',
      }),
    ).rejects.toThrow();
  });

  test('filtra historial con escape de comodines LIKE, SQLi seguro, rango de fechas y paginación segura', async () => {
    await service.create({
      categoria_id: 'cat-food',
      monto: 25000,
      tipo: 'gasto',
      descripcion: 'Mercado 100% natural a\\b',
      ubicacion: 'D1',
      fecha_registro: '2026-11-28T10:00:00.000Z',
    });
    await service.create({
      categoria_id: 'cat-transport',
      monto: 12000,
      tipo: 'gasto',
      descripcion: 'Pasaje bus_urbano',
      ubicacion: 'SENA',
      fecha_registro: '2026-12-01T08:15:00.000Z',
      origen: 'notificacion',
    });
    await service.create({
      categoria_id: 'cat-freelance',
      monto: 300000,
      tipo: 'ingreso',
      descripcion: 'Diseño API',
      fecha_registro: '2026-12-01T22:45:00.000Z',
      ahorro_asignado: 60000,
    });

    // Búsqueda por ubicación case-insensitive
    const byLocation = await service.list({ query: 'sena' });
    expect(byLocation).toHaveLength(1);
    expect(byLocation[0].descripcion).toBe('Pasaje bus_urbano');

    // Comodines LIKE escapados: '%', '_' y '\' literales
    expect(await service.list({ query: '100%' })).toHaveLength(1);
    expect(await service.list({ query: 'bus_urbano' })).toHaveLength(1);
    expect(await service.list({ query: 'a\\b' })).toHaveLength(1);

    // Payload tipo SQLi tratado como texto plano sin error ni fuga
    expect(await service.list({ query: "' OR 1=1 --" })).toEqual([]);

    // Rango de fechas inclusivo YYYY-MM-DD y rechazo de fecha inválida en filtro
    const decFirst = await service.list({ desde: '2026-12-01', hasta: '2026-12-01' });
    expect(decFirst).toHaveLength(2);
    expect(decFirst[0].descripcion).toBe('Diseño API');
    await expect(service.list({ desde: '2026-02-30' })).rejects.toThrow();

    // Paginación segura: rechaza NaN/Infinity y aplica offset sin limit
    await expect(service.list({ limit: Number.NaN })).rejects.toThrow();
    await expect(service.list({ limit: 10, offset: Number.POSITIVE_INFINITY })).rejects.toThrow();

    const offsetOnly = await service.list({ offset: 1 });
    expect(offsetOnly).toHaveLength(2);

    const totals = await service.getTotals({ desde: '2026-12-01', hasta: '2026-12-01', limit: 1 });
    expect(totals).toEqual({
      totalIngresos: 300000,
      totalGastos: 12000,
      balanceNeto: 288000,
      totalAhorroAsignado: 60000,
      count: 2,
    });
  });

  test('aisla por usuario_id en todos los métodos y mantiene atomicidad en update', async () => {
    await db.runAsync(
      `INSERT INTO usuarios (id, nombre, email, moneda, tema, porcentaje_ahorro_default, created_at, updated_at)
       VALUES (?, ?, ?, 'COP', 'claro', 20, ?, ?)`,
      ['user-2', 'Otro Usuario', 'otro@qash.app', new Date().toISOString(), new Date().toISOString()],
    );

    const created = await service.create({
      categoria_id: 'cat-salary',
      monto: 500000,
      tipo: 'ingreso',
      descripcion: 'Pago inicial',
      ubicacion: 'Banco',
      ahorro_asignado: 100000,
    });

    // Aislamiento entre user-1 y user-2 en getById, list, getTotals, update y remove
    expect(await service.getById(created.id, 'user-2')).toBeNull();
    expect(await service.list({ usuario_id: 'user-2' })).toEqual([]);
    expect((await service.getTotals({ usuario_id: 'user-2' })).count).toBe(0);
    expect(await service.update(created.id, { monto: 999 }, 'user-2')).toBeNull();
    expect(await service.remove(created.id, 'user-2')).toBe(false);
    await expect(service.create({ categoria_id: 'cat-food', monto: 1000, tipo: 'gasto', descripcion: 'x' }, '')).rejects.toThrow();

    // Update fallido (reducir monto debajo de ahorro_asignado existente o categoría inválida) no altera el registro
    await expect(service.update(created.id, { monto: 50000 })).rejects.toThrow();
    await expect(service.update(created.id, { categoria_id: 'cat-no-existe' })).rejects.toThrow();
    expect((await service.getById(created.id))?.monto).toBe(500000);

    // Cambiar de ingreso a gasto limpia ahorro_asignado
    const updated = await service.update(created.id, {
      tipo: 'gasto',
      categoria_id: 'cat-services',
      monto: 85000,
      ubicacion: null,
      descripcion: 'Pago factura internet',
    });

    expect(updated?.tipo).toBe('gasto');
    expect(updated?.monto).toBe(85000);
    expect(updated?.ubicacion).toBeUndefined();
    expect(updated?.ahorro_asignado).toBeUndefined();

    expect(await service.remove(created.id)).toBe(true);
    expect(await service.getById(created.id)).toBeNull();
    expect(await service.remove(created.id)).toBe(false);
  });
});
