import {
  assertValidDatabaseName,
  DEFAULT_USER_ID,
  getCurrentSchemaVersion,
  INITIAL_CATEGORIES,
  initializeDatabase,
  MIGRATION_V1_STATEMENTS,
  SCHEMA_VERSION,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';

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

function createInMemorySqliteAdapter(): { db: IQashDatabase; raw: NodeSqliteDatabase } {
  const raw = new DatabaseSync(':memory:');
  const db: IQashDatabase = {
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
          // SQLite ya pudo revertir la transacción automáticamente.
        }
        throw err;
      }
    },
    async closeAsync() {
      raw.close();
    },
  };
  return { db, raw };
}

describe('Esquema SQLite y Contratos (A1)', () => {
  let db: IQashDatabase;

  beforeEach(() => {
    db = createInMemorySqliteAdapter().db;
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('inicializa todas las tablas, índices y versión de migración de forma idempotente', async () => {
    expect(await getCurrentSchemaVersion(db)).toBe(0);

    const first = await initializeDatabase(db);
    expect(first).toEqual({ version: SCHEMA_VERSION, migrated: true });
    expect(await getCurrentSchemaVersion(db)).toBe(SCHEMA_VERSION);

    const second = await initializeDatabase(db);
    expect(second).toEqual({ version: SCHEMA_VERSION, migrated: false });

    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const tableNames = tables.map((t) => t.name);
    expect(SCHEMA_VERSION).toBe(3);
    expect(tableNames).toEqual(
      expect.arrayContaining([
        'schema_migrations',
        'usuarios',
        'categorias',
        'categorias_ocultas_usuario',
        'transacciones',
        'prestamos',
        'abonos',
        'metas_ahorro',
        'notificaciones_pendientes',
      ]),
    );
  });

  test('inserta semilla inicial con moneda COP, sin PIN en texto plano y 8 categorías únicas', async () => {
    await initializeDatabase(db);

    const user = await db.getFirstAsync<{
      id: string;
      moneda: string;
      porcentaje_ahorro_default: number;
      pin_habilitado: number;
      pin_hash: string | null;
    }>('SELECT id, moneda, porcentaje_ahorro_default, pin_habilitado, pin_hash FROM usuarios WHERE id = ?', [
      DEFAULT_USER_ID,
    ]);

    expect(user).toEqual({
      id: DEFAULT_USER_ID,
      moneda: 'COP',
      porcentaje_ahorro_default: 20,
      pin_habilitado: 0,
      pin_hash: null,
    });

    const catCount = await db.getFirstAsync<{ total: number }>(
      'SELECT COUNT(*) AS total FROM categorias',
    );
    expect(catCount?.total).toBe(INITIAL_CATEGORIES.length);
  });

  test('aplica restricciones CHECK, integridad de estado y claves foráneas', async () => {
    await initializeDatabase(db);

    // Monto <= 0 debe fallar
    await expect(
      db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ['tx-bad-1', DEFAULT_USER_ID, 'cat-food', 0, 'gasto', 'Inválido', new Date().toISOString(), 'manual'],
      ),
    ).rejects.toThrow();

    // Categoría inexistente debe fallar por FK
    await expect(
      db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ['tx-bad-2', DEFAULT_USER_ID, 'cat-no-existe', 5000, 'gasto', 'Sin cat', new Date().toISOString(), 'manual'],
      ),
    ).rejects.toThrow();

    // ahorro_asignado mayor que monto debe fallar por CHECK
    await expect(
      db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen, ahorro_asignado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['tx-bad-3', DEFAULT_USER_ID, 'cat-salary', 10000, 'ingreso', 'Exceso', new Date().toISOString(), 'manual', 20000],
      ),
    ).rejects.toThrow();

    // Gasto con ahorro_asignado > 0 debe fallar por CHECK
    await expect(
      db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen, ahorro_asignado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['tx-bad-4', DEFAULT_USER_ID, 'cat-food', 10000, 'gasto', 'Gasto ahorro', new Date().toISOString(), 'manual', 1000],
      ),
    ).rejects.toThrow();

    // Préstamo saldado con saldo_pendiente > 0 debe fallar por CHECK
    await expect(
      db.runAsync(
        `INSERT INTO prestamos (id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes, tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado, fecha_creacion)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['loan-bad-1', DEFAULT_USER_ID, 'por_cobrar', 'Ana', 50000, 'ninguno', 0, 50000, 10000, 'saldado', new Date().toISOString()],
      ),
    ).rejects.toThrow();
  });

  test('migra una base existente v1 hacia v2 agregando modo_ahorro_default, monto_ahorro_default y backfill de metas sin corromper saldos', async () => {
    await db.execAsync('PRAGMA foreign_keys = ON;');
    for (const stmt of MIGRATION_V1_STATEMENTS) {
      await db.execAsync(stmt);
    }
    await db.runAsync('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)', [
      '2026-12-01T00:00:00.000Z',
    ]);
    await db.runAsync(
      `INSERT INTO usuarios (id, nombre, email, created_at, updated_at)
       VALUES (?, 'Usuario V1', 'v1@qash.app', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      [DEFAULT_USER_ID],
    );
    await db.runAsync(
      `INSERT INTO usuarios (id, nombre, email, created_at, updated_at)
       VALUES ('user-v1-b', 'Usuario V1 B', 'v1b@qash.app', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    );
    await db.runAsync(
      `INSERT INTO categorias (id, nombre, tipo, icono, color, es_default)
       VALUES ('cat-salary', 'Salario', 'ingreso', 'wallet-outline', '#22C55E', 1)`,
    );
    // Usuario DEFAULT_USER_ID: ingreso con 150.000 en ahorro y dos metas que suman 300.000 (150.000 desde disponible)
    await db.runAsync(
      `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen, ahorro_asignado)
       VALUES ('tx-v1-1', ?, 'cat-salary', 1000000, 'ingreso', 'Ingreso V1', '2026-12-01T00:00:00.000Z', 'manual', 150000)`,
      [DEFAULT_USER_ID],
    );
    await db.runAsync(
      `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual)
       VALUES ('goal-v1-a', ?, 'Meta V1 A', 500000, 100000)`,
      [DEFAULT_USER_ID],
    );
    await db.runAsync(
      `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual)
       VALUES ('goal-v1-b', ?, 'Meta V1 B', 500000, 200000)`,
      [DEFAULT_USER_ID],
    );
    // Usuario user-v1-b: ahorro_desde_ingresos (300k) >= metas (100k) -> monto_desde_disponible = 0
    await db.runAsync(
      `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen, ahorro_asignado)
       VALUES ('tx-v1-b', 'user-v1-b', 'cat-salary', 1000000, 'ingreso', 'Ingreso V1 B', '2026-12-01T00:00:00.000Z', 'manual', 300000)`,
    );
    await db.runAsync(
      `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual)
       VALUES ('goal-v1-res', 'user-v1-b', 'Meta Reserva', 200000, 100000)`,
    );
    await db.runAsync(
      `INSERT INTO notificaciones_pendientes (
        id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
      ) VALUES (
        'notif-v1-1', 'nequi', 'gasto', 25000, 'Café Legacy', 'Pagaste $25.000 en Café Legacy',
        '2026-12-01T12:00:00.000Z', 'legacy-dedupe-001'
      )`,
    );

    const upgraded = await initializeDatabase(db);
    expect(upgraded).toEqual({ version: SCHEMA_VERSION, migrated: true });
    expect(await getCurrentSchemaVersion(db)).toBe(SCHEMA_VERSION);

    // Con >1 usuario previo sin usuario_id en notificaciones_pendientes, V3 no asigna filas huérfanas a user-1
    // ni a ningún otro usuario (evita fugas entre cuentas) y las resguarda en cuarentena aislada.
    const activePending = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM notificaciones_pendientes WHERE id = ?',
      ['notif-v1-1'],
    );
    expect(activePending).toBeNull();
    const quarantinedNotif = await db.getFirstAsync<{
      id: string;
      monto: number;
      dedupe_key: string;
    }>(
      'SELECT id, monto, dedupe_key FROM notificaciones_pendientes_legacy_cuarentena WHERE id = ?',
      ['notif-v1-1'],
    );
    expect(quarantinedNotif).toEqual({
      id: 'notif-v1-1',
      monto: 25000,
      dedupe_key: 'legacy-dedupe-001',
    });

    // En V3 el mismo dedupe_key se permite entre cuentas distintas, pero falla dentro de la misma
    await expect(
      db.runAsync(
        `INSERT INTO notificaciones_pendientes (
          id, usuario_id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
        ) VALUES (
          'notif-v3-user-a', ?, 'nequi', 'gasto', 25000, 'Café A', 'Pagaste $25.000',
          '2026-12-01T12:00:00.000Z', 'legacy-dedupe-001'
        )`,
        [DEFAULT_USER_ID],
      ),
    ).resolves.toBeDefined();
    await expect(
      db.runAsync(
        `INSERT INTO notificaciones_pendientes (
          id, usuario_id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
        ) VALUES (
          'notif-v3-user-b', 'user-v1-b', 'nequi', 'gasto', 25000, 'Café Legacy', 'Pagaste $25.000',
          '2026-12-01T12:01:00.000Z', 'legacy-dedupe-001'
        )`,
      ),
    ).resolves.toBeDefined();
    await expect(
      db.runAsync(
        `INSERT INTO notificaciones_pendientes (
          id, usuario_id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
        ) VALUES (
          'notif-v3-dup-a', ?, 'nequi', 'gasto', 25000, 'Café Legacy', 'Pagaste $25.000',
          '2026-12-01T12:02:00.000Z', 'legacy-dedupe-001'
        )`,
        [DEFAULT_USER_ID],
      ),
    ).rejects.toThrow();

    const userRow = await db.getFirstAsync<{
      modo_ahorro_default: string;
      monto_ahorro_default: number;
    }>('SELECT modo_ahorro_default, monto_ahorro_default FROM usuarios WHERE id = ?', [
      DEFAULT_USER_ID,
    ]);
    expect(userRow).toEqual({ modo_ahorro_default: 'porcentaje', monto_ahorro_default: 0 });

    const goalA = await db.getFirstAsync<{ monto_actual: number; monto_desde_disponible: number }>(
      'SELECT monto_actual, monto_desde_disponible FROM metas_ahorro WHERE id = ?',
      ['goal-v1-a'],
    );
    const goalB = await db.getFirstAsync<{ monto_actual: number; monto_desde_disponible: number }>(
      'SELECT monto_actual, monto_desde_disponible FROM metas_ahorro WHERE id = ?',
      ['goal-v1-b'],
    );
    const goalRes = await db.getFirstAsync<{ monto_actual: number; monto_desde_disponible: number }>(
      'SELECT monto_actual, monto_desde_disponible FROM metas_ahorro WHERE id = ?',
      ['goal-v1-res'],
    );
    expect(goalA).toEqual({ monto_actual: 100000, monto_desde_disponible: 100000 });
    expect(goalB).toEqual({ monto_actual: 200000, monto_desde_disponible: 50000 });
    expect(goalRes).toEqual({ monto_actual: 100000, monto_desde_disponible: 0 });
  });

  test('migración V1→V3 revierte atómicamente sin perder notificaciones si usuarios está vacío y asigna primer usuario si falta user-1', async () => {
    await db.execAsync('PRAGMA foreign_keys = ON;');
    for (const stmt of MIGRATION_V1_STATEMENTS) {
      await db.execAsync(stmt);
    }
    await db.runAsync('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)', [
      '2026-12-01T00:00:00.000Z',
    ]);
    await db.runAsync(
      `INSERT INTO notificaciones_pendientes (
        id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
      ) VALUES (
        'notif-orphan-1', 'nequi', 'gasto', 18000, 'Tienda', 'Pagaste $18.000',
        '2026-12-01T12:00:00.000Z', 'orphan-key-001'
      )`,
    );

    // Con 0 usuarios en tabla usuarios y filas pendientes, NOT NULL revierte sin borrar notificaciones_pendientes
    await expect(initializeDatabase(db)).rejects.toThrow();
    expect(await getCurrentSchemaVersion(db)).toBe(1);
    const preserved = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM notificaciones_pendientes WHERE id = ?',
      ['notif-orphan-1'],
    );
    expect(preserved?.id).toBe('notif-orphan-1');

    // Al existir otra cuenta distinta de 'user-1', V3 migra sin perder filas y la asigna al primer usuario real
    await db.runAsync(
      `INSERT INTO usuarios (id, nombre, email, created_at, updated_at)
       VALUES ('usr-alpha', 'Alpha', 'alpha@qash.app', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    );
    const ok = await initializeDatabase(db);
    expect(ok).toEqual({ version: SCHEMA_VERSION, migrated: true });
    const migrated = await db.getFirstAsync<{ usuario_id: string }>(
      'SELECT usuario_id FROM notificaciones_pendientes WHERE id = ?',
      ['notif-orphan-1'],
    );
    expect(migrated?.usuario_id).toBe('usr-alpha');
  });

  test('rechaza nombres de base de datos inseguros con path traversal o caracteres inválidos', () => {
    expect(() => assertValidDatabaseName('qash.db')).not.toThrow();
    expect(() => assertValidDatabaseName('qash_test-1')).not.toThrow();
    expect(() => assertValidDatabaseName('../evil.db')).toThrow();
    expect(() => assertValidDatabaseName('dir/qash.db')).toThrow();
    expect(() => assertValidDatabaseName('')).toThrow();
  });
});
