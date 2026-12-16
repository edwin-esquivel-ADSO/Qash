import {
  DEFAULT_USER_ID,
  initializeDatabase,
  MIGRATION_V1_STATEMENTS,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import {
  AccountingService,
  calculateIncomeSavingsSplit,
  computeLoanTotalWithInterest,
  createAccountingService,
  type IncomeSavingsRule,
} from '../services/accounting';
import { createTransactionService } from '../services/transactions';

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
  let txQueue: Promise<void> = Promise.resolve();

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
    withTransactionAsync(task) {
      const next = txQueue.then(async () => {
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
      });
      txQueue = next.catch(() => {});
      return next;
    },
    async closeAsync() {
      raw.close();
    },
  };
}

describe('Motor Contable, Ahorro Automático y Préstamos E2E (A3)', () => {
  let db: IQashDatabase;
  let accounting: AccountingService;

  beforeEach(async () => {
    db = createInMemoryDb();
    await initializeDatabase(db);
    accounting = createAccountingService(db);
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('cálculo puro de split ahorro (porcentaje, monto fijo) e interés de préstamos', () => {
    expect(calculateIncomeSavingsSplit(1000000, { mode: 'default' }, 20)).toEqual({
      montoTotal: 1000000,
      ahorroAsignado: 200000,
      disponibleNeto: 800000,
      porcentajeAplicado: 20,
    });

    expect(calculateIncomeSavingsSplit(500000, { mode: 'monto_fijo', monto_fijo: 75000 })).toEqual({
      montoTotal: 500000,
      ahorroAsignado: 75000,
      disponibleNeto: 425000,
      porcentajeAplicado: 15,
    });

    // Rechaza modo inválido, objeto nulo o decimales en montos enteros
    expect(() =>
      calculateIncomeSavingsSplit(50000, { mode: 'default' }, null as unknown as number),
    ).toThrow(/defaultConfig/i);
    expect(() =>
      calculateIncomeSavingsSplit(50000, { mode: 'custom' } as unknown as IncomeSavingsRule, 20),
    ).toThrow();
    expect(() =>
      calculateIncomeSavingsSplit(50000, null as unknown as IncomeSavingsRule, 20),
    ).toThrow();
    expect(() =>
      calculateIncomeSavingsSplit(12.5, { mode: 'default' }, 20),
    ).toThrow();
    expect(() =>
      calculateIncomeSavingsSplit(50000, { mode: 'monto_fijo', monto_fijo: 60000 }),
    ).toThrow();
    expect(() =>
      calculateIncomeSavingsSplit(50000, { mode: 'porcentaje', porcentaje: 120 }),
    ).toThrow();
    expect(() =>
      calculateIncomeSavingsSplit(Number.NaN, { mode: 'porcentaje', porcentaje: 10 }),
    ).toThrow();

    expect(computeLoanTotalWithInterest(100000, 'ninguno', 0)).toEqual({
      montoInicial: 100000,
      tasaOValor: 0,
      totalAPagar: 100000,
    });
    expect(() => computeLoanTotalWithInterest(100000, 'ninguno', 99)).toThrow();
    expect(
      calculateIncomeSavingsSplit(100000, { mode: 'default' }, {
        porcentaje_ahorro_default: 20,
        modo_ahorro_default: 'fijo',
        monto_ahorro_default: 35000,
      }),
    ).toEqual({
      montoTotal: 100000,
      ahorroAsignado: 35000,
      disponibleNeto: 65000,
      porcentajeAplicado: 35,
    });
    expect(
      calculateIncomeSavingsSplit(20000, { mode: 'default' }, {
        porcentaje_ahorro_default: 20,
        modo_ahorro_default: 'fijo',
        monto_ahorro_default: 50000,
      }),
    ).toEqual({
      montoTotal: 20000,
      ahorroAsignado: 20000,
      disponibleNeto: 0,
      porcentajeAplicado: 100,
    });
    expect(computeLoanTotalWithInterest(200000, 'porcentaje', 15)).toEqual({
      montoInicial: 200000,
      tasaOValor: 15,
      totalAPagar: 230000,
    });
    expect(computeLoanTotalWithInterest(100000, 'fijo', 18000)).toEqual({
      montoInicial: 100000,
      tasaOValor: 18000,
      totalAPagar: 118000,
    });
    expect(() => computeLoanTotalWithInterest(100000, 'porcentaje', -5)).toThrow();
  });

  test('regresión multi-ingreso y metas: traslados desde disponible NO se desbloquean al recibir nuevos ingresos', async () => {
    // Ingreso 1: $1.000.000 (20% = $200k ahorro, $800k disponible)
    const r1 = await accounting.recordIncomeWithSavings({
      categoria_id: 'cat-salary',
      monto: 1000000,
      descripcion: 'Ingreso 1',
      fecha_registro: '2026-12-01T10:00:00.000Z',
    });
    expect(r1.summary.saldo_ahorro).toBe(200000);
    expect(r1.summary.saldo_disponible).toBe(800000);

    // Meta con $300.000: $200k salen de reserva de ahorro + $100k se trasladan de disponible
    const goal = await accounting.createSavingsGoal({
      titulo: 'Meta clave',
      monto_objetivo: 500000,
      monto_actual: 300000,
    });
    expect(goal.monto_actual).toBe(300000);

    let summary = await accounting.getSummary();
    expect(summary.saldo_ahorro).toBe(300000);
    expect(summary.saldo_disponible).toBe(700000);

    // Ingreso 2: $1.000.000 (20% = $200k ahorro, $800k disponible)
    const r2 = await accounting.recordIncomeWithSavings({
      categoria_id: 'cat-salary',
      monto: 1000000,
      descripcion: 'Ingreso 2',
      fecha_registro: '2026-12-02T10:00:00.000Z',
    });

    // El traslado previo de $100k debe seguir reservado en ahorro ($500k ahorro, $1.500k disponible)
    expect(r2.summary.saldo_ahorro).toBe(500000);
    expect(r2.summary.saldo_disponible).toBe(1500000);

    // Aporte adicional de $150k consume los $200k de reserva libre sin tocar saldo_disponible
    const c2 = await accounting.contributeToGoal(goal.id, 150000);
    expect(c2.goal.monto_actual).toBe(450000);
    expect(c2.summary.saldo_ahorro).toBe(500000);
    expect(c2.summary.saldo_disponible).toBe(1500000);
  });

  test('flujo E2E completo: ingresos con ahorro, gastos, préstamos por cobrar/pagar con interés, abonos y metas', async () => {
    const txService = createTransactionService(db);

    const inc1 = await accounting.recordIncomeWithSavings({
      categoria_id: 'cat-salary',
      monto: 1800000,
      descripcion: 'Pago quincenal',
      ubicacion: 'Nequi',
      fecha_registro: '2026-12-01T10:00:00.000Z',
    });
    expect(inc1.split.ahorroAsignado).toBe(360000);
    expect(inc1.summary.saldo_disponible).toBe(1440000);

    await txService.create({
      categoria_id: 'cat-food',
      monto: 48500,
      tipo: 'gasto',
      descripcion: 'Mercado semanal',
      ubicacion: 'D1',
      fecha_registro: '2026-12-01T14:00:00.000Z',
    });
    await txService.create({
      categoria_id: 'cat-services',
      monto: 83000,
      tipo: 'gasto',
      descripcion: 'Internet y móvil',
      fecha_registro: '2026-12-02T09:00:00.000Z',
    });

    // Préstamo por cobrar con 10% -> capital sale de caja; NO infla saldo disponible
    const loanReceivable = await accounting.createLoan({
      tipo: 'por_cobrar',
      contacto_nombre: 'Carlos Mendoza',
      monto_inicial: 100000,
      modo_interes: 'porcentaje',
      tasa_o_valor_interes: 10,
      fecha_pactada: '2026-12-15',
      observaciones: 'Acuerdo 10%',
    });

    let summary = await accounting.getSummary();
    expect(summary.saldo_disponible).toBe(1208500);
    expect(summary.total_por_cobrar).toBe(110000);

    // Abono parcial
    const pay1 = await accounting.registerLoanPayment({
      prestamo_id: loanReceivable.id,
      monto_abonado: 50000,
      nota: 'Primer abono Nequi',
    });
    expect(pay1.loan.estado).toBe('abonado');
    expect(pay1.loan.saldo_pendiente).toBe(60000);
    expect(pay1.summary.saldo_disponible).toBe(1258500);

    // Préstamo por pagar CON interés fijo ($40k + $5k = $45k) y abono parcial
    const loanPayable = await accounting.createLoan({
      tipo: 'por_pagar',
      contacto_nombre: 'Laura Gómez',
      monto_inicial: 40000,
      modo_interes: 'fijo',
      tasa_o_valor_interes: 5000,
    });
    summary = await accounting.getSummary();
    expect(summary.saldo_disponible).toBe(1298500);
    expect(summary.total_por_pagar).toBe(45000);

    const payPayable = await accounting.registerLoanPayment({
      prestamo_id: loanPayable.id,
      monto_abonado: 15000,
    });
    expect(payPayable.loan.estado).toBe('abonado');
    expect(payPayable.loan.saldo_pendiente).toBe(30000);
    expect(payPayable.summary.saldo_disponible).toBe(1283500);
    expect(payPayable.summary.total_por_pagar).toBe(30000);

    // Rechazar sobreabono
    await expect(
      accounting.registerLoanPayment({
        prestamo_id: loanReceivable.id,
        monto_abonado: 90000,
      }),
    ).rejects.toThrow();

    // Saldar préstamo por cobrar y verificar rechazo de doble liquidación
    const settled = await accounting.settleLoan(loanReceivable.id, 'Liquidado total');
    expect(settled.loan.estado).toBe('saldado');
    expect(settled.summary.total_por_cobrar).toBe(0);
    expect(settled.summary.saldo_disponible).toBe(1343500);
    await expect(accounting.settleLoan(loanReceivable.id)).rejects.toThrow();
    await expect(
      accounting.registerLoanPayment({ prestamo_id: loanReceivable.id, monto_abonado: 1000 }),
    ).rejects.toThrow();

    // Metas de ahorro
    const goal1 = await accounting.createSavingsGoal({
      titulo: 'Fondo de emergencia',
      monto_objetivo: 1000000,
      monto_actual: 360000,
      fecha_limite: '2027-03-01',
    });
    const contrib = await accounting.contributeToGoal(goal1.id, 100000);
    expect(contrib.goal.monto_actual).toBe(460000);
    expect(contrib.summary.saldo_ahorro).toBe(460000);
    expect(contrib.summary.saldo_disponible).toBe(1243500);

    await expect(accounting.contributeToGoal(goal1.id, 99999999)).rejects.toThrow();

    // Métricas de periodo y breakdown
    const period = await accounting.getPeriodMetrics(DEFAULT_USER_ID, {
      desde: '2026-12-01',
      hasta: '2026-12-01',
    });
    expect(period).toEqual({
      total_ingresos: 1800000,
      total_gastos: 48500,
      ahorro_asignado: 360000,
      flujo_neto: 1391500,
    });

    const breakdown = await accounting.getExpenseCategoryBreakdown(DEFAULT_USER_ID);
    expect(breakdown[0].categoria.id).toBe('cat-services');
    expect(breakdown[1].categoria.id).toBe('cat-food');
  });

  test('concurrencia serializada en abonos y aislamiento completo multiusuario', async () => {
    await db.runAsync(
      `INSERT INTO usuarios (id, nombre, email, moneda, tema, porcentaje_ahorro_default, created_at, updated_at)
       VALUES (?, ?, ?, 'COP', 'claro', 10, ?, ?)`,
      ['user-2', 'User Two', 'u2@qash.app', new Date().toISOString(), new Date().toISOString()],
    );

    const inc2 = await accounting.recordIncomeWithSavings(
      {
        categoria_id: 'cat-freelance',
        monto: 100000,
        descripcion: 'Trabajo user-2',
      },
      'user-2',
    );
    expect(inc2.split.ahorroAsignado).toBe(10000);

    const loanU2 = await accounting.createLoan(
      {
        tipo: 'por_cobrar',
        contacto_nombre: 'Deudor U2',
        monto_inicial: 20000,
        modo_interes: 'fijo',
        tasa_o_valor_interes: 5000,
      },
      'user-2',
    );
    const goalU2 = await accounting.createSavingsGoal(
      { titulo: 'Meta U2', monto_objetivo: 50000, monto_actual: 5000 },
      'user-2',
    );

    // Aislamiento estricto: user-1 no accede ni muta recursos de user-2
    expect((await accounting.getSummary(DEFAULT_USER_ID)).total_ingresos).toBe(0);
    expect(await accounting.getLoanById(loanU2.id, DEFAULT_USER_ID)).toBeNull();
    expect(await accounting.listLoans({ usuario_id: DEFAULT_USER_ID })).toEqual([]);
    expect(await accounting.listPaymentsForLoan(loanU2.id, DEFAULT_USER_ID)).toEqual([]);
    expect(await accounting.listSavingsGoals(DEFAULT_USER_ID)).toEqual([]);
    expect((await accounting.getPeriodMetrics(DEFAULT_USER_ID)).total_ingresos).toBe(0);
    expect(await accounting.getExpenseCategoryBreakdown(DEFAULT_USER_ID)).toEqual([]);
    await expect(
      accounting.registerLoanPayment({ prestamo_id: loanU2.id, monto_abonado: 1000 }, DEFAULT_USER_ID),
    ).rejects.toThrow();
    await expect(accounting.settleLoan(loanU2.id, undefined, DEFAULT_USER_ID)).rejects.toThrow();
    await expect(accounting.contributeToGoal(goalU2.id, 1000, DEFAULT_USER_ID)).rejects.toThrow();
    expect(await accounting.deleteSavingsGoal(goalU2.id, DEFAULT_USER_ID)).toBe(false);

    // Concurrencia: dos abonos paralelos de 15.000 sobre préstamo de 25.000 -> uno pasa y el otro falla
    const concurrent = await Promise.allSettled([
      accounting.registerLoanPayment({ prestamo_id: loanU2.id, monto_abonado: 15000 }, 'user-2'),
      accounting.registerLoanPayment({ prestamo_id: loanU2.id, monto_abonado: 15000 }, 'user-2'),
    ]);
    const fulfilled = concurrent.filter((r) => r.status === 'fulfilled');
    const rejected = concurrent.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((await accounting.getLoanById(loanU2.id, 'user-2'))?.saldo_pendiente).toBe(10000);
  });

  test('rechaza entradas malformadas, payloads SQLi, fechas ambiguas y colores inválidos', async () => {
    await expect(
      accounting.createLoan(null as unknown as Parameters<AccountingService['createLoan']>[0]),
    ).rejects.toThrow();

    await expect(
      accounting.createLoan({
        tipo: 'por_cobrar',
        contacto_nombre: "'; DROP TABLE prestamos; --",
        monto_inicial: 1e25,
        modo_interes: 'ninguno',
      }),
    ).rejects.toThrow();

    // Fecha con desplazamiento que cae en 1969 UTC debe ser rechazada
    await expect(
      accounting.registerLoanPayment({
        prestamo_id: 'loan-x',
        monto_abonado: 1000,
        fecha_abono: '1970-01-01T00:00:00.000+05:00',
      }),
    ).rejects.toThrow();

    // Fecha ambigua sin zona horaria ISO-8601 debe ser rechazada
    await expect(
      accounting.getPeriodMetrics(DEFAULT_USER_ID, { desde: '2026-12-01 10:00:00' }),
    ).rejects.toThrow();

    await expect(
      accounting.createSavingsGoal({
        titulo: 'Meta color inválido',
        monto_objetivo: 50000,
        color: 'javascript:alert(1)',
      }),
    ).rejects.toThrow();

    await expect(
      accounting.createSavingsGoal({
        titulo: 'Meta inválida',
        monto_objetivo: '50000' as unknown as number,
      }),
    ).rejects.toThrow();

    // SQLi con montos válidos: se almacena literal sin alterar ni borrar tablas
    const sqliLoan = await accounting.createLoan({
      tipo: 'por_cobrar',
      contacto_nombre: "'; DROP TABLE prestamos; --",
      monto_inicial: 10000,
      modo_interes: 'ninguno',
      observaciones: "' OR '1'='1",
    });
    expect(sqliLoan.contacto_nombre).toBe("'; DROP TABLE prestamos; --");
    expect(await accounting.getLoanById(sqliLoan.id)).not.toBeNull();

    // Fail-closed cuando no existe WebCrypto ni ExpoCrypto disponible
    const originalCrypto = globalThis.crypto;
    const expoCryptoMod = require('expo-crypto') as { randomUUID?: () => string };
    const originalExpoUuid = expoCryptoMod.randomUUID;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    Object.defineProperty(expoCryptoMod, 'randomUUID', { value: undefined, configurable: true });
    try {
      await expect(
        accounting.createSavingsGoal({ titulo: 'Sin CSPRNG', monto_objetivo: 10000 }),
      ).rejects.toThrow(/criptográfico/i);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: originalCrypto, configurable: true });
      Object.defineProperty(expoCryptoMod, 'randomUUID', { value: originalExpoUuid, configurable: true });
    }
  });

  test('regla por defecto fija/porcentual persistente en usuarios, redondeo exacto 100% de desglose y migración V1→V2 sin alterar saldo disponible', async () => {
    const initialProfile = await accounting.getUserProfile(DEFAULT_USER_ID);
    expect(initialProfile?.modo_ahorro_default).toBe('porcentaje');
    expect(initialProfile?.monto_ahorro_default).toBe(0);

    // Cambiar regla por defecto del usuario a monto fijo de $50.000
    const updatedFixed = await accounting.updateDefaultSavingsRule({
      modo_ahorro_default: 'fijo',
      monto_ahorro_default: 50000,
    });
    expect(updatedFixed.modo_ahorro_default).toBe('fijo');
    expect(updatedFixed.monto_ahorro_default).toBe(50000);

    const incFixed = await accounting.recordIncomeWithSavings({
      categoria_id: 'cat-salary',
      monto: 200000,
      descripcion: 'Ingreso con regla fija default',
    });
    expect(incFixed.split.ahorroAsignado).toBe(50000);
    expect(incFixed.summary.saldo_disponible).toBe(150000);
    expect(incFixed.summary.saldo_ahorro).toBe(50000);

    // Regla fija se acota al ingreso si el ingreso es menor a monto_ahorro_default
    const incSmall = await accounting.recordIncomeWithSavings({
      categoria_id: 'cat-freelance',
      monto: 20000,
      descripcion: 'Ingreso menor al fijo',
    });
    expect(incSmall.split.ahorroAsignado).toBe(20000);
    expect(incSmall.summary.saldo_disponible).toBe(150000);
    expect(incSmall.summary.saldo_ahorro).toBe(70000);

    // Rechazar actualización de regla inválida
    await expect(
      accounting.updateDefaultSavingsRule({
        modo_ahorro_default: 'porcentaje',
        porcentaje_ahorro_default: 150,
      }),
    ).rejects.toThrow();

    // Tres gastos iguales (33.33% c/u) deben sumar exactamente 100% (34 + 33 + 33)
    const txService = createTransactionService(db);
    await txService.create({
      categoria_id: 'cat-food',
      monto: 10000,
      tipo: 'gasto',
      descripcion: 'Gasto 1',
    });
    await txService.create({
      categoria_id: 'cat-transport',
      monto: 10000,
      tipo: 'gasto',
      descripcion: 'Gasto 2',
    });
    await txService.create({
      categoria_id: 'cat-services',
      monto: 10000,
      tipo: 'gasto',
      descripcion: 'Gasto 3',
    });
    const breakdown = await accounting.getExpenseCategoryBreakdown(DEFAULT_USER_ID);
    expect(breakdown).toHaveLength(3);
    expect(breakdown.reduce((acc, item) => acc + item.porcentaje, 0)).toBe(100);
    expect(breakdown.map((b) => b.porcentaje)).toEqual([34, 33, 33]);

    // Migración V1 -> V2 con backfill: conserva el saldo disponible exacto antes y después de migrar
    const v1Db = createInMemoryDb();
    try {
      await v1Db.execAsync('PRAGMA foreign_keys = ON;');
      for (const stmt of MIGRATION_V1_STATEMENTS) {
        await v1Db.execAsync(stmt);
      }
      await v1Db.runAsync('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)', [
        '2026-12-01T00:00:00.000Z',
      ]);
      await v1Db.runAsync(
        `INSERT INTO usuarios (id, nombre, email, created_at, updated_at)
         VALUES (?, 'Legacy V1', 'v1@qash.app', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
        [DEFAULT_USER_ID],
      );
      await v1Db.runAsync(
        `INSERT INTO categorias (id, nombre, tipo, icono, color, es_default)
         VALUES ('cat-salary', 'Salario', 'ingreso', 'wallet-outline', '#22C55E', 1)`,
      );
      await v1Db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen, ahorro_asignado)
         VALUES ('tx-v1', ?, 'cat-salary', 1000000, 'ingreso', 'Salario V1', '2026-12-01T00:00:00.000Z', 'manual', 100000)`,
        [DEFAULT_USER_ID],
      );
      await v1Db.runAsync(
        `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual)
         VALUES ('goal-v1-1', ?, 'Meta 1', 300000, 120000), ('goal-v1-2', ?, 'Meta 2', 300000, 130000)`,
        [DEFAULT_USER_ID, DEFAULT_USER_ID],
      );

      // En V1: 1.000k ingreso - 100k ahorro_ingresos = 900k; metas = 250k -> exceso 150k -> disponible = 750k, ahorro = 250k
      await initializeDatabase(v1Db);
      const v2Accounting = createAccountingService(v1Db);
      const summaryAfterMigration = await v2Accounting.getSummary(DEFAULT_USER_ID);
      expect(summaryAfterMigration.saldo_ahorro).toBe(250000);
      expect(summaryAfterMigration.saldo_disponible).toBe(750000);

      // Nuevo ingreso posterior no desbloquea el exceso preexistente de V1
      const nextInc = await v2Accounting.recordIncomeWithSavings({
        categoria_id: 'cat-salary',
        monto: 500000,
        descripcion: 'Ingreso Post-Migración',
      });
      expect(nextInc.split.ahorroAsignado).toBe(100000);
      expect(nextInc.summary.saldo_ahorro).toBe(350000);
      expect(nextInc.summary.saldo_disponible).toBe(1150000);
    } finally {
      await v1Db.closeAsync();
    }
  });
});
