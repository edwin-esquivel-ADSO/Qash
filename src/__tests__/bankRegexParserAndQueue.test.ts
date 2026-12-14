import {
  DEFAULT_USER_ID,
  initializeDatabase,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import {
  createPendingNotificationQueueService,
  MAX_PENDING_QUEUE_SIZE,
  normalizeColombianMonetaryAmount,
  parseBankNotification,
  PendingNotificationQueueService,
} from '../services/notifications/parser';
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
    throw new Error('Solo se admiten parámetros posicionales.');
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
            // Rollback ya aplicado por SQLite.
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

describe('Parser Regex Bancario On-Device y Cola Local E2E (Tarea A5)', () => {
  test('normaliza montos colombianos/internacionales y rechaza formatos malformados', () => {
    expect(normalizeColombianMonetaryAmount('15.000')).toBe(15000);
    expect(normalizeColombianMonetaryAmount('1.800.000')).toBe(1800000);
    expect(normalizeColombianMonetaryAmount('45,000')).toBe(45000);
    expect(normalizeColombianMonetaryAmount('45.000,50')).toBe(45001);
    expect(normalizeColombianMonetaryAmount('45,000.50')).toBe(45001);
    expect(normalizeColombianMonetaryAmount('125000')).toBe(125000);

    for (const invalid of ['', '0', '-5000', '1,23.4,5', '12.34.56', '12abc', '99999999999999', '1'.repeat(65)]) {
      expect(normalizeColombianMonetaryAmount(invalid)).toBeNull();
    }
    expect(normalizeColombianMonetaryAmount(null as unknown as string)).toBeNull();
  });

  test('batería real Nequi, Daviplata y Bancolombia / A la Mano (gastos, ingresos y comercios)', () => {
    const cases = [
      // Nequi
      {
        input: {
          packageName: 'com.nequi.MobileApp',
          title: 'Nequi',
          text: '¡Listo! Enviaste $ 15.000 a Juan Pérez',
          timestamp: 1700000000000,
        },
        expected: { sourceApp: 'nequi', type: 'gasto', amount: 15000, counterpartyOrPlace: 'Juan Pérez' },
      },
      {
        input: {
          sourceApp: 'nequi' as const,
          text: 'Pagaste $22.500 en D1 desde tu Nequi',
          timestamp: 1700000010000,
        },
        expected: { sourceApp: 'nequi', type: 'gasto', amount: 22500, counterpartyOrPlace: 'D1' },
      },
      {
        input: {
          packageName: 'com.nequi.MobileApp',
          text: 'Retiraste $100.000 en cajero Bancolombia',
        },
        expected: { sourceApp: 'nequi', type: 'gasto', amount: 100000, counterpartyOrPlace: 'cajero Bancolombia' },
      },
      {
        input: {
          packageName: 'com.nequi.MobileApp',
          text: '¡Recibiste $50.000 de María Gómez!',
        },
        expected: { sourceApp: 'nequi', type: 'ingreso', amount: 50000, counterpartyOrPlace: 'María Gómez' },
      },
      {
        input: {
          sourceApp: 'nequi' as const,
          text: 'Te enviaron $120.000 de Andrés',
        },
        expected: { sourceApp: 'nequi', type: 'ingreso', amount: 120000, counterpartyOrPlace: 'Andrés' },
      },
      {
        input: {
          sourceApp: 'nequi' as const,
          text: 'Recarga exitosa a tu Nequi por $30.000',
        },
        expected: { sourceApp: 'nequi', type: 'ingreso', amount: 30000, counterpartyOrPlace: undefined },
      },
      {
        input: {
          sourceApp: 'nequi' as const,
          text: 'Recargaste $10.000 a Claro',
        },
        expected: { sourceApp: 'nequi', type: 'gasto', amount: 10000, counterpartyOrPlace: 'Claro' },
      },

      // Daviplata
      {
        input: {
          packageName: 'com.davivienda.daviplataapp',
          text: 'Pasaste $30.000 a Carlos Ruiz desde tu Daviplata',
        },
        expected: { sourceApp: 'daviplata', type: 'gasto', amount: 30000, counterpartyOrPlace: 'Carlos Ruiz' },
      },
      {
        input: {
          packageName: 'com.davivienda.daviplataapp',
          text: 'Te pasaron $40.000 de Laura',
        },
        expected: { sourceApp: 'daviplata', type: 'ingreso', amount: 40000, counterpartyOrPlace: 'Laura' },
      },
      {
        input: {
          packageName: 'com.davivienda.daviplataapp',
          text: 'Compra exitosa por $28.500 en Ara',
        },
        expected: { sourceApp: 'daviplata', type: 'gasto', amount: 28500, counterpartyOrPlace: 'Ara' },
      },
      {
        input: {
          packageName: 'com.davivienda.daviplataapp',
          text: 'Retiro exitoso por $200.000',
        },
        expected: { sourceApp: 'daviplata', type: 'gasto', amount: 200000, counterpartyOrPlace: undefined },
      },
      {
        input: {
          sourceApp: 'daviplata' as const,
          text: 'Recibiste un abono de $95.000 de Empresa SAS',
        },
        expected: { sourceApp: 'daviplata', type: 'ingreso', amount: 95000, counterpartyOrPlace: 'Empresa SAS' },
      },

      // Bancolombia & A la Mano
      {
        input: {
          packageName: 'com.todo1.mobile',
          text: 'Bancolombia le informa Compra por $45.000 en EXITO COLOMBIA con tarjeta *1234. Hora 14:22.',
        },
        expected: { sourceApp: 'bancolombia', type: 'gasto', amount: 45000, counterpartyOrPlace: 'EXITO COLOMBIA' },
      },
      {
        input: {
          packageName: 'com.todo1.mobile',
          text: 'Bancolombia le informa Transferencia por $150.000 desde cta *1234 a cta *5678.',
        },
        expected: { sourceApp: 'bancolombia', type: 'gasto', amount: 150000, counterpartyOrPlace: undefined },
      },
      {
        input: {
          packageName: 'com.todo1.mobile',
          text: 'Bancolombia le informa Transferencia de CARLOS RUIZ por $250.000 a su cta *1234.',
        },
        expected: { sourceApp: 'bancolombia', type: 'ingreso', amount: 250000, counterpartyOrPlace: 'CARLOS RUIZ' },
      },
      {
        input: {
          packageName: 'com.todo1.mobile',
          text: 'Pago PSE por $64.200 en ENEL. Tu saldo disponible es $900.000',
        },
        expected: { sourceApp: 'bancolombia', type: 'gasto', amount: 64200, counterpartyOrPlace: 'ENEL' },
      },
      {
        input: {
          packageName: 'com.bancolombia.alamano',
          text: 'Abono de nómina por $1.800.000 a tu cuenta A la Mano',
        },
        expected: { sourceApp: 'bancolombia', type: 'ingreso', amount: 1800000, counterpartyOrPlace: 'nómina' },
      },
    ];

    for (const tc of cases) {
      const parsed = parseBankNotification(tc.input);
      expect(parsed).not.toBeNull();
      expect(parsed?.sourceApp).toBe(tc.expected.sourceApp);
      expect(parsed?.type).toBe(tc.expected.type);
      expect(parsed?.amount).toBe(tc.expected.amount);
      expect(parsed?.counterpartyOrPlace).toBe(tc.expected.counterpartyOrPlace);
    }
  });

  test('rechaza paquetes no autorizados, OTP, fallos/rechazos, promos, BiDi y protege contra ReDoS', () => {
    expect(
      parseBankNotification({
        packageName: 'com.whatsapp',
        sourceApp: 'nequi',
        text: 'Enviaste $20.000 a Juan',
      }),
    ).toBeNull();

    expect(
      parseBankNotification({
        packageName: 'com.nequi.MobileApp',
        sourceApp: 'daviplata',
        text: 'Enviaste $20.000 a Juan',
      }),
    ).toBeNull();

    expect(
      parseBankNotification({
        packageName: '__proto__',
        text: 'Enviaste $20.000',
      }),
    ).toBeNull();

    const blockedTexts = [
      'Tu clave dinámica Bancolombia es 482910. No compartas este código.',
      'Clave temporal 482910 para continuar tu proceso.',
      'Código de confirmación 774411 para compra por $40.000',
      'Código de autorización 998877 para retiro por $100.000',
      'OTP 882211 para operación en tu app',
      'Código OTP 991122 para aprobar compra por $50.000',
      'Compra rechazada por $85.000 en Exito por fondos insuficientes.',
      'Compra declinada por $50.000 en Ara.',
      'Transacción anulada por $30.000.',
      'No se pudo realizar tu pago por $20.000.',
      'Compra en tienda de 24 horas',
      'Transferencia fallida por $100.000. Sin fondos disponibles.',
      'Aprovecha esta promoción exclusiva con 50% descuento en compras por $100.000',
      'Saldo disponible $320.000',
      'Tu saldo disponible hoy es $320.000',
      '   ',
    ];
    for (const bad of blockedTexts) {
      expect(
        parseBankNotification({
          packageName: 'com.nequi.MobileApp',
          text: bad,
        }),
      ).toBeNull();
    }

    // STX-A5-01 / STX-A5-02 / STX-A5-04 / STX-A5-06: bordes de comercio, saldo inicial, fechas y packageName
    const edgeShop = parseBankNotification({
      packageName: 'com.todo1.mobile',
      text: 'Compra en Droguería Ecop 10 por $80.000',
    });
    expect(edgeShop?.amount).toBe(80000);

    const edge24hWithAmount = parseBankNotification({
      packageName: 'com.nequi.MobileApp',
      text: 'Compra en tienda de 24 horas por $25.000',
    });
    expect(edge24hWithAmount?.amount).toBe(25000);

    const edgeSaldoFirst = parseBankNotification({
      packageName: 'com.nequi.MobileApp',
      text: 'Tu saldo anterior es $500.000. Pagaste $20.000 en D1',
    });
    expect(edgeSaldoFirst?.amount).toBe(20000);
    expect(edgeSaldoFirst?.type).toBe('gasto');

    const edgeOutOfRangeTs = parseBankNotification({
      sourceApp: 'nequi',
      packageName: '   ',
      text: 'Enviaste $15.000 a Juan',
      timestamp: 8_640_000_000_000_000,
    });
    expect(edgeOutOfRangeTs).not.toBeNull();
    expect(edgeOutOfRangeTs?.packageName).toBeUndefined();
    expect(edgeOutOfRangeTs?.detectedAtIso.startsWith('+')).toBe(false);

    expect(
      parseBankNotification({
        sourceApp: 'nequi',
        packageName: 123 as unknown as string,
        text: 'Enviaste $15.000 a Juan',
      }),
    ).toBeNull();

    // Saneamiento de caracteres BiDi / control + límite seguro contra ReDoS
    const dirty = `Enviaste\u0007\u202E $25.000 a Cafetería\u200B SENA ${'x'.repeat(8000)}`;
    const parsedDirty = parseBankNotification({
      packageName: 'com.nequi.MobileApp',
      text: dirty,
      timestamp: 1700000000000,
    });
    expect(parsedDirty).not.toBeNull();
    expect(parsedDirty?.amount).toBe(25000);
    expect(parsedDirty?.originalText.length).toBeLessThanOrEqual(600);
    expect(parsedDirty?.counterpartyOrPlace).not.toMatch(/[\u0007\u202E\u200B]/);
  });

  test('cola SQLite E2E: ingesta, deduplicación por ventana/concurrencia, confirmación en 1 toque y descarte', async () => {
    const db = createInMemoryDb();
    await initializeDatabase(db);
    const queue: PendingNotificationQueueService = createPendingNotificationQueueService(db);
    const txService = createTransactionService(db);

    try {
      const baseTs = 1700000040000;
      const first = await queue.ingestRawEvent({
        packageName: 'com.nequi.MobileApp',
        sourceApp: 'nequi',
        text: 'Pagaste $18.000 en Cafetería SENA',
        timestamp: baseTs,
      });
      expect(first.enqueued).toBe(true);
      expect(first.item?.monto).toBe(18000);
      expect(first.item?.comercio_o_contacto).toBe('Cafetería SENA');

      // Misma notificación en la misma ventana de 60s -> duplicada
      const dupSameWindow = await queue.ingestRawEvent({
        packageName: 'com.nequi.MobileApp',
        sourceApp: 'nequi',
        text: 'Pagaste $18.000 en Cafetería SENA',
        timestamp: baseTs + 10_000,
      });
      expect(dupSameWindow.enqueued).toBe(false);
      expect(dupSameWindow.reason).toBe('duplicate');

      // OTP no se encola
      const otp = await queue.ingestRawEvent({
        packageName: 'com.todo1.mobile',
        text: 'Tu clave dinámica es 884422',
        timestamp: baseTs + 20_000,
      });
      expect(otp.enqueued).toBe(false);
      expect(otp.reason).toBe('unrecognized');

      // Concurrencia simultánea sobre misma notificación con dedupeKey explícita
      const concurrent = await Promise.allSettled([
        queue.ingestRawEvent({
          packageName: 'com.todo1.mobile',
          sourceApp: 'bancolombia',
          text: 'Transferencia de MARIA RUIZ por $200.000 a su cta *1234',
          timestamp: baseTs + 30_000,
          dedupeKey: 'bc_income_key_001',
        }),
        queue.ingestRawEvent({
          packageName: 'com.todo1.mobile',
          sourceApp: 'bancolombia',
          text: 'Transferencia de MARIA RUIZ por $200.000 a su cta *1234',
          timestamp: baseTs + 30_000,
          dedupeKey: 'bc_income_key_001',
        }),
      ]);
      expect(concurrent.filter((r) => r.status === 'fulfilled' && r.value.enqueued)).toHaveLength(1);
      expect(await queue.listPending()).toHaveLength(2);

      // Encolar gasto para descartar luego
      const toDismiss = await queue.ingestRawEvent({
        packageName: 'com.davivienda.daviplataapp',
        text: 'Retiro exitoso por $50.000',
        timestamp: baseTs + 40_000,
      });
      expect(toDismiss.enqueued).toBe(true);
      expect(await queue.dismissNotification(toDismiss.item!.id)).toBe(true);
      expect(await queue.dismissNotification(toDismiss.item!.id)).toBe(false);

      // Confirmar gasto en 1 toque rechazando categoría incompatible ('ingreso')
      await expect(
        queue.confirmNotification({
          notificationId: first.item!.id,
          categoria_id: 'cat-salary',
        }),
      ).rejects.toThrow(/no coincide/i);

      // Confirmar gasto válido
      const confirmedExpense = await queue.confirmNotification({
        notificationId: first.item!.id,
        categoria_id: 'cat-food',
      });
      expect(confirmedExpense.transaction.origen).toBe('notificacion');
      expect(confirmedExpense.transaction.monto).toBe(18000);
      expect(confirmedExpense.transaction.ubicacion).toBe('Cafetería SENA');

      // Doble confirmación debe fallar
      await expect(
        queue.confirmNotification({
          notificationId: first.item!.id,
          categoria_id: 'cat-food',
        }),
      ).rejects.toThrow();

      // Confirmar ingreso aplica regla de ahorro default (20% sobre $200.000 = $40.000)
      const pendingList = await queue.listPending();
      expect(pendingList).toHaveLength(1);
      const incomeNotif = pendingList[0];
      const confirmedIncome = await queue.confirmNotification({
        notificationId: incomeNotif.id,
        categoria_id: 'cat-salary',
      });
      expect(confirmedIncome.transaction.tipo).toBe('ingreso');
      expect(confirmedIncome.transaction.ahorro_asignado).toBe(40000);
      expect(confirmedIncome.transaction.origen).toBe('notificacion');
      expect(await queue.listPending()).toEqual([]);

      const storedTxs = await txService.list({ usuario_id: DEFAULT_USER_ID });
      expect(storedTxs).toHaveLength(2);

      // Cota máxima MAX_PENDING_QUEUE_SIZE evita crecimiento ilimitado en SQLite
      for (let i = 0; i < MAX_PENDING_QUEUE_SIZE + 5; i++) {
        await queue.ingestRawEvent({
          packageName: 'com.nequi.MobileApp',
          text: `Pagaste $${1000 + i} en Comercio ${i}`,
          timestamp: baseTs + 100_000 + i * 60_000,
          dedupeKey: `cap_key_${i}_pad`,
        });
      }
      const capped = await queue.listPending(200);
      expect(capped).toHaveLength(MAX_PENDING_QUEUE_SIZE);

      // Ítem más antiguo que la cola saturada no debe reportarse como encolado
      const staleEnqueue = await queue.ingestRawEvent({
        packageName: 'com.nequi.MobileApp',
        text: 'Pagaste $9.900 en Viejo Comercio',
        timestamp: baseTs - 500_000,
        dedupeKey: 'stale_overflow_key_01',
      });
      expect(staleEnqueue.enqueued).toBe(false);

      // Validación directa de fronteras en enqueueParsed (STX-A5-05)
      expect(
        await queue.enqueueParsed({
          sourceApp: 'paypal' as unknown as 'nequi',
          type: 'gasto',
          amount: 10000,
          rawTimestamp: baseTs,
          detectedAtIso: new Date(baseTs).toISOString(),
          originalText: 'test',
        }),
      ).toEqual({ enqueued: false, reason: 'invalid', item: null });

      expect(await queue.clearAll()).toBe(MAX_PENDING_QUEUE_SIZE);

      // Compatibilidad V2: confirmar ingreso cuando usuarios tiene modo_ahorro_default = 'fijo' (evita ALTER duplicado si A3 ya aplicó migración V2)
      const userCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(usuarios)');
      if (!userCols.some((c) => c.name === 'modo_ahorro_default')) {
        await db.execAsync(
          "ALTER TABLE usuarios ADD COLUMN modo_ahorro_default TEXT NOT NULL DEFAULT 'porcentaje';",
        );
      }
      if (!userCols.some((c) => c.name === 'monto_ahorro_default')) {
        await db.execAsync(
          'ALTER TABLE usuarios ADD COLUMN monto_ahorro_default INTEGER NOT NULL DEFAULT 0;',
        );
      }
      await db.runAsync(
        "UPDATE usuarios SET modo_ahorro_default = 'fijo', monto_ahorro_default = 35000 WHERE id = ?",
        [DEFAULT_USER_ID],
      );
      const v2Income = await queue.ingestRawEvent({
        packageName: 'com.nequi.MobileApp',
        text: 'Recibiste $150.000 de Contrato V2',
        timestamp: baseTs + 9_999_000,
        dedupeKey: 'v2_fixed_income_01',
      });
      expect(v2Income.enqueued).toBe(true);
      const confirmedV2 = await queue.confirmNotification({
        notificationId: v2Income.item!.id,
        categoria_id: 'cat-salary',
      });
      expect(confirmedV2.transaction.ahorro_asignado).toBe(35000);
    } finally {
      await db.closeAsync();
    }
  });
});
