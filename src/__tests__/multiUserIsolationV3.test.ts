import {
  DEFAULT_USER_ID,
  INITIAL_CATEGORIES,
  initializeDatabase,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import { createAccountingService } from '../services/accounting';
import { createAccountService } from '../services/accounts';
import { createCategoryService } from '../services/categories';
import { createLocalExportService, parseAndValidateJsonBackup } from '../services/export';
import type { Category } from '../types/models';
import {
  createPendingNotificationQueueService,
  MAX_PENDING_QUEUE_SIZE,
} from '../services/notifications/pendingNotificationQueue';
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

function createInMemorySqliteAdapter(): IQashDatabase {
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
          // SQLite ya pudo revertir la transacción automáticamente.
        }
        throw err;
      }
    },
    async closeAsync() {
      raw.close();
    },
  };
}

describe('Aislamiento multiusuario SQLite V3 (A7)', () => {
  let db: IQashDatabase;

  beforeEach(async () => {
    db = createInMemorySqliteAdapter();
    await initializeDatabase(db);
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('gestiona cuentas independientes, valida correos únicos, perfil y borrado en cascada seguro', async () => {
    const accounts = createAccountService(db);

    const initial = await accounts.listAccounts();
    expect(initial.map((u) => u.id)).toEqual([DEFAULT_USER_ID]);

    // No se puede eliminar la última cuenta del dispositivo
    await expect(accounts.deleteAccount(DEFAULT_USER_ID)).rejects.toThrow(/al menos una cuenta/i);

    const userB = await accounts.createAccount({
      nombre: 'Laura Gómez',
      email: 'LAURA@qash.app ',
      moneda: 'USD',
      tema: 'oscuro',
      porcentaje_ahorro_default: 30,
      modo_ahorro_default: 'porcentaje',
      monto_ahorro_default: 0,
    });
    expect(userB.email).toBe('laura@qash.app');
    expect(userB.moneda).toBe('USD');
    expect(userB.tema).toBe('oscuro');

    // Correo duplicado, demasiado largo, BiDi/control o formato inválido debe rechazarse sin truncar
    await expect(
      accounts.createAccount({ nombre: 'Otra', email: 'laura@qash.app' }),
    ).rejects.toThrow(/correo/i);
    await expect(
      accounts.createAccount({ nombre: 'Mala', email: 'sin-arroba' }),
    ).rejects.toThrow(/correo/i);
    await expect(
      accounts.createAccount({ nombre: 'Larga', email: `${'a'.repeat(115)}@qash.app` }),
    ).rejects.toThrow(/120/i);
    await expect(
      accounts.createAccount({ nombre: 'Inyectada\u202E', email: 'bidi@qash.app' }),
    ).rejects.toThrow(/control/i);
    await expect(
      accounts.createAccount({ id: DEFAULT_USER_ID, nombre: 'Reservada', email: 'res@qash.app' }),
    ).rejects.toThrow(/reservado/i);
    await expect(
      accounts.getAccountById('__proto__'),
    ).rejects.toThrow(/inválido/i);

    // No se puede activar PIN sin proporcionar un PIN válido ni manipular pin_habilitado en updateProfile
    await expect(
      accounts.createAccount({ nombre: 'SinPin', email: 'sinpin@qash.app', pin_habilitado: true }),
    ).rejects.toThrow(/PIN/i);
    await expect(
      accounts.updateProfile(userB.id, { pin_habilitado: true } as unknown as Record<string, unknown>),
    ).rejects.toThrow(/autenticados de seguridad/i);

    // Ciclo de vida autenticado de PIN por usuario (aislado de otras cuentas y con verify/disable/delete)
    const protectedB = await accounts.enableAccountPin(userB.id, '2580');
    expect(protectedB.pin_habilitado).toBe(true);
    const hashRowB = await db.getFirstAsync<{ pin_hash: string | null }>(
      'SELECT pin_hash FROM usuarios WHERE id = ?',
      [userB.id],
    );
    expect(hashRowB?.pin_hash).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(await accounts.verifyAccountPin(userB.id, '2580')).toBe(true);
    expect(await accounts.verifyAccountPin(userB.id, '9999')).toBe(false);
    expect(await accounts.verifyAccountPin(DEFAULT_USER_ID, '2580')).toBe(false);

    await accounts.setAccountBiometrics(userB.id, true, '2580');
    expect((await accounts.getAccountById(userB.id))?.biometria_habilitada).toBe(true);

    // Cambiar/desactivar o eliminar cuenta con PIN requiere PIN actual válido
    await expect(accounts.enableAccountPin(userB.id, '7410', '0000')).rejects.toThrow(/PIN|contraseña/i);
    await expect(accounts.disableAccountPin(userB.id, '0000')).rejects.toThrow(/PIN|contraseña/i);
    await expect(accounts.deleteAccount(userB.id, '0000')).rejects.toThrow(/PIN|contraseña/i);

    // Soporta contraseñas fuertes PBKDF2 y rechaza contraseñas débiles (B7/A7)
    await expect(
      accounts.createAccount({ nombre: 'Debil', email: 'debil@qash.app', pin_codigo: 'Admin123!' }),
    ).rejects.toThrow(/obvias|segura/i);

    const userStrong = await accounts.createAccount({
      nombre: 'Diana Fuerte',
      email: 'diana@qash.app',
      pin_codigo: 'Qash$Segura2026!',
    });
    expect(userStrong.pin_habilitado).toBe(true);
    const hashRowStrong = await db.getFirstAsync<{ pin_hash: string | null }>(
      'SELECT pin_hash FROM usuarios WHERE id = ?',
      [userStrong.id],
    );
    expect(hashRowStrong?.pin_hash).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(await accounts.verifyAccountPin(userStrong.id, 'Qash$Segura2026!')).toBe(true);
    expect(await accounts.verifyAccountPin(userStrong.id, 'Qash$Segura2025!')).toBe(false);
    await accounts.disableAccountPin(userStrong.id, 'Qash$Segura2026!');
    expect(await accounts.deleteAccount(userStrong.id)).toBe(true);

    // Población y borrado usando PIN o contraseña
    const userC = await accounts.createAccount({
      nombre: 'Carlos C',
      email: 'carlos@qash.app',
      pin_codigo: '3690',
    });
    expect(userC.pin_habilitado).toBe(true);
    expect(await accounts.verifyAccountPin(userC.id, '3690')).toBe(true);
    await accounts.disableAccountPin(userC.id, '3690');
    const cDisabledRow = await db.getFirstAsync<{ pin_habilitado: number; pin_hash: string | null }>(
      'SELECT pin_habilitado, pin_hash FROM usuarios WHERE id = ?',
      [userC.id],
    );
    expect(cDisabledRow).toEqual({ pin_habilitado: 0, pin_hash: null });

    const updatedB = await accounts.updateProfile(userB.id, {
      nombre: 'Laura G.',
      modo_ahorro_default: 'fijo',
      monto_ahorro_default: 150000,
    });
    expect(updatedB.nombre).toBe('Laura G.');
    expect(updatedB.modo_ahorro_default).toBe('fijo');
    expect(updatedB.monto_ahorro_default).toBe(150000);

    // Poblar datos en ambas cuentas y verificar que eliminar userB no toca DEFAULT_USER_ID
    const categories = createCategoryService(db);
    const txService = createTransactionService(db);
    const accounting = createAccountingService(db);
    const queue = createPendingNotificationQueueService(db);

    const catCustomB = await categories.createCategory(
      { nombre: 'Gimnasio Laura', tipo: 'gasto', icono: 'barbell-outline', color: '#EC4899' },
      userB.id,
    );
    await txService.create(
      {
        categoria_id: catCustomB.id,
        monto: 90000,
        tipo: 'gasto',
        descripcion: 'Mensualidad Gym',
      },
      userB.id,
    );
    await accounting.createLoan(
      {
        tipo: 'por_cobrar',
        contacto_nombre: 'Pedro',
        monto_inicial: 50000,
        modo_interes: 'ninguno',
        tasa_o_valor_interes: 0,
      },
      userB.id,
    );
    await accounting.createSavingsGoal({ titulo: 'Viaje Laura', monto_objetivo: 400000 }, userB.id);
    await queue.ingestRawEvent(
      {
        packageName: 'com.nequi.MobileApp',
        text: 'Pagaste $15.000 en Panadería B',
        timestamp: Date.parse('2026-12-10T10:00:00.000Z'),
        dedupeKey: 'userb_delete_cleanup_01',
      },
      userB.id,
    );

    // Movimiento propio de DEFAULT_USER_ID
    await txService.create(
      {
        categoria_id: 'cat-food',
        monto: 22000,
        tipo: 'gasto',
        descripcion: 'Almuerzo User A',
      },
      DEFAULT_USER_ID,
    );

    expect(await accounts.deleteAccount(userB.id, '2580')).toBe(true);
    expect(await accounts.getAccountById(userB.id)).toBeNull();
    expect((await accounts.listAccounts()).map((u) => u.id)).toEqual([DEFAULT_USER_ID, userC.id]);
    expect(await txService.list({ usuario_id: DEFAULT_USER_ID })).toHaveLength(1);
    expect(await txService.list({ usuario_id: userB.id })).toEqual([]);

    // Borrar DEFAULT_USER_ID habiendo otra cuenta real y re-ejecutar initializeDatabase no resucita 'user-1'
    expect(await accounts.deleteAccount(DEFAULT_USER_ID)).toBe(true);
    await initializeDatabase(db);
    expect((await accounts.listAccounts()).map((u) => u.id)).toEqual([userC.id]);
  });

  test('aisla categorías personalizadas y ocultamiento por usuario sin cruzar transacciones ni ingresos', async () => {
    const accounts = createAccountService(db);
    const categories = createCategoryService(db);
    const txService = createTransactionService(db);
    const accounting = createAccountingService(db);

    const userB = await accounts.createAccount({
      nombre: 'Mateo B',
      email: 'mateo@qash.app',
    });

    const catCustomA = await categories.createCategory(
      { nombre: 'Freelo A', tipo: 'ingreso', icono: 'briefcase-outline', color: '#10B981' },
      DEFAULT_USER_ID,
    );
    const catCustomB = await categories.createCategory(
      { nombre: 'Mascota B', tipo: 'gasto', icono: 'paw-outline', color: '#F59E0B' },
      userB.id,
    );

    const listA = await categories.listCategories(DEFAULT_USER_ID);
    const listB = await categories.listCategories(userB.id);
    expect(listA.some((c) => c.id === catCustomA.id)).toBe(true);
    expect(listA.some((c) => c.id === catCustomB.id)).toBe(false);
    expect(listB.some((c) => c.id === catCustomB.id)).toBe(true);
    expect(listB.some((c) => c.id === catCustomA.id)).toBe(false);

    // No se puede usar categoría privada de otra cuenta
    await expect(
      txService.create(
        {
          categoria_id: catCustomB.id,
          monto: 30000,
          tipo: 'gasto',
          descripcion: 'Cross category attack',
        },
        DEFAULT_USER_ID,
      ),
    ).rejects.toThrow(/no pertenece a la cuenta activa/i);

    await expect(
      accounting.recordIncomeWithSavings(
        { categoria_id: catCustomA.id, monto: 200000, descripcion: 'Cross category attack' },
        userB.id,
      ),
    ).rejects.toThrow(/no pertenece a la cuenta activa/i);

    // Ocultar categoría default 'cat-food' en Cuenta A no la oculta en Cuenta B
    const hideResult = await categories.deleteCategory('cat-food', DEFAULT_USER_ID);
    expect(hideResult).toEqual({ ok: true });
    expect((await categories.listCategories(DEFAULT_USER_ID)).some((c) => c.id === 'cat-food')).toBe(false);
    expect((await categories.listCategories(userB.id)).some((c) => c.id === 'cat-food')).toBe(true);

    // Cuenta A ya no puede registrar nuevas transacciones bajo una categoría oculta por ella misma
    await expect(
      txService.create(
        {
          categoria_id: 'cat-food',
          monto: 12000,
          tipo: 'gasto',
          descripcion: 'Oculta en A',
        },
        DEFAULT_USER_ID,
      ),
    ).rejects.toThrow(/fue eliminada para esta cuenta/i);

    // Cuenta B sigue pudiendo usar 'cat-food' normalmente
    const txB = await txService.create(
      {
        categoria_id: 'cat-food',
        monto: 12000,
        tipo: 'gasto',
        descripcion: 'Visible en B',
      },
      userB.id,
    );
    expect(txB.categoria_id).toBe('cat-food');

    // Cuenta B no puede eliminar la categoría privada de Cuenta A
    const crossDelete = await categories.deleteCategory(catCustomA.id, userB.id);
    expect(crossDelete.ok).toBe(false);

    // Eliminar categoría propia de Cuenta B reasigna solo sus transacciones a otra categoría válida
    const txBCustom = await txService.create(
      {
        categoria_id: catCustomB.id,
        monto: 45000,
        tipo: 'gasto',
        descripcion: 'Veterinario B',
      },
      userB.id,
    );
    const deleteOwnB = await categories.deleteCategory(catCustomB.id, userB.id);
    expect(deleteOwnB).toEqual({ ok: true });
    const reloadedB = await txService.getById(txBCustom.id, userB.id);
    expect(reloadedB).not.toBeNull();
    expect(reloadedB!.categoria_id).not.toBe(catCustomB.id);

    // No se puede ocultar la última categoría visible del mismo tipo
    const incomeIdsA = (await categories.listCategories(DEFAULT_USER_ID))
      .filter((c) => c.tipo === 'ingreso')
      .map((c) => c.id);
    for (let i = 0; i < incomeIdsA.length - 1; i++) {
      expect(await categories.deleteCategory(incomeIdsA[i], DEFAULT_USER_ID)).toEqual({ ok: true });
    }
    const lastIncomeId = incomeIdsA[incomeIdsA.length - 1];
    const lastDelete = await categories.deleteCategory(lastIncomeId, DEFAULT_USER_ID);
    expect(lastDelete.ok).toBe(false);
    expect(lastDelete.error).toMatch(/al menos una categoría/i);
  });

  test('aisla cola de notificaciones pendientes, dedupe por usuario, límite por usuario y respaldo sin fugas', async () => {
    const accounts = createAccountService(db);
    const categories = createCategoryService(db);
    const accounting = createAccountingService(db);
    const queue = createPendingNotificationQueueService(db);
    const exportService = createLocalExportService(db);

    const userB = await accounts.createAccount({
      nombre: 'Camila B',
      email: 'camila@qash.app',
      porcentaje_ahorro_default: 50,
    });

    const catPrivateB = await categories.createCategory(
      { nombre: 'Secreto Camila', tipo: 'gasto', icono: 'lock-closed-outline', color: '#6366F1' },
      userB.id,
    );

    const ts = Date.parse('2026-12-10T15:00:00.000Z');
    const sharedEvent = {
      packageName: 'com.nequi.MobileApp',
      text: 'Pagaste $35.000 en Tienda Central',
      timestamp: ts,
      dedupeKey: 'shared_tx_notif_001',
    };

    // Ambas cuentas pueden encolar su propia copia sin colisionar por dedupe_key global
    const enqA1 = await queue.ingestRawEvent(sharedEvent, DEFAULT_USER_ID);
    const enqB1 = await queue.ingestRawEvent(sharedEvent, userB.id);
    expect(enqA1.enqueued).toBe(true);
    expect(enqB1.enqueued).toBe(true);

    // Mismo usuario sí deduplica
    const enqA2 = await queue.ingestRawEvent(sharedEvent, DEFAULT_USER_ID);
    expect(enqA2.enqueued).toBe(false);
    expect(enqA2.reason).toBe('duplicate');

    // Cuenta B no puede leer, confirmar, descartar ni limpiar notificaciones de Cuenta A
    expect(await queue.getById(enqA1.item!.id, userB.id)).toBeNull();
    await expect(
      queue.confirmNotification({
        notificationId: enqA1.item!.id,
        categoria_id: 'cat-food',
        usuario_id: userB.id,
      }),
    ).rejects.toThrow(/no existe|ya fue procesada/i);
    expect(await queue.dismissNotification(enqA1.item!.id, userB.id)).toBe(false);

    // IDOR en transacciones y préstamos/abonos/metas entre A y B bloqueado
    const txService = createTransactionService(db);
    const txA = await txService.create(
      { categoria_id: 'cat-food', monto: 20000, tipo: 'gasto', descripcion: 'Solo A' },
      DEFAULT_USER_ID,
    );
    expect(await txService.getById(txA.id, userB.id)).toBeNull();
    expect(await txService.update(txA.id, { monto: 99999 }, userB.id)).toBeNull();
    expect(await txService.remove(txA.id, userB.id)).toBe(false);
    const loanA = await accounting.createLoan(
      {
        tipo: 'por_cobrar',
        contacto_nombre: 'Préstamo A',
        monto_inicial: 60000,
        modo_interes: 'ninguno',
        tasa_o_valor_interes: 0,
      },
      DEFAULT_USER_ID,
    );
    const goalA = await accounting.createSavingsGoal(
      { titulo: 'Meta Privada A', monto_objetivo: 100000 },
      DEFAULT_USER_ID,
    );
    expect(await accounting.listPaymentsForLoan(loanA.id, userB.id)).toEqual([]);
    await expect(
      accounting.registerLoanPayment({ prestamo_id: loanA.id, monto_abonado: 10000 }, userB.id),
    ).rejects.toThrow(/no encontrado/i);
    await expect(accounting.settleLoan(loanA.id, undefined, userB.id)).rejects.toThrow(/no encontrado/i);
    await expect(accounting.contributeToGoal(goalA.id, 10000, userB.id)).rejects.toThrow(/no encontrada/i);
    expect(await accounting.deleteSavingsGoal(goalA.id, userB.id)).toBe(false);
    expect(await queue.clearAll(userB.id)).toBe(1);
    expect(await queue.listPending(10, DEFAULT_USER_ID)).toHaveLength(1);

    // Cuenta A tampoco puede confirmar su propia notificación con categoría privada de B
    await expect(
      queue.confirmNotification({
        notificationId: enqA1.item!.id,
        categoria_id: catPrivateB.id,
        usuario_id: DEFAULT_USER_ID,
      }),
    ).rejects.toThrow(/no pertenece a la cuenta activa/i);

    // Saturar la cola de Cuenta B no afecta la notificación pendiente de Cuenta A
    for (let i = 0; i < MAX_PENDING_QUEUE_SIZE + 5; i++) {
      await queue.ingestRawEvent(
        {
          packageName: 'com.nequi.MobileApp',
          text: `Pagaste $${2000 + i} en Comercio B ${i}`,
          timestamp: ts + (i + 1) * 60_000,
          dedupeKey: `overflow_b_key_${i}`,
        },
        userB.id,
      );
    }
    expect(await queue.listPending(200, userB.id)).toHaveLength(MAX_PENDING_QUEUE_SIZE);
    expect(await queue.listPending(50, DEFAULT_USER_ID)).toHaveLength(1);

    // Operaciones financieras en B no contaminan el resumen ni respaldo JSON/CSV de A
    await accounting.recordIncomeWithSavings(
      { categoria_id: 'cat-salary', monto: 500000, descripcion: 'Ingreso A' },
      DEFAULT_USER_ID,
    );
    await accounting.recordIncomeWithSavings(
      { categoria_id: 'cat-salary', monto: 900000, descripcion: 'Secreto Ingreso B' },
      userB.id,
    );

    const summaryA = await accounting.getSummary(DEFAULT_USER_ID);
    const summaryB = await accounting.getSummary(userB.id);
    expect(summaryA.total_ingresos).toBe(500000);
    expect(summaryA.saldo_ahorro).toBe(100000);
    expect(summaryB.total_ingresos).toBe(900000);
    expect(summaryB.saldo_ahorro).toBe(450000);

    // Exportar Cuenta A debe excluir transacciones, categorías privadas y notificaciones de B
    const backupA = await exportService.buildBackupPayload({ usuarioId: DEFAULT_USER_ID });
    expect(backupA.profile.id).toBe(DEFAULT_USER_ID);
    expect('pin_hash' in (backupA.profile as unknown as Record<string, unknown>)).toBe(false);
    expect(backupA.categories).toHaveLength(INITIAL_CATEGORIES.length);
    expect(backupA.categories.some((c: Category) => c.id === catPrivateB.id)).toBe(false);
    expect(backupA.transactions).toHaveLength(2);
    expect(backupA.transactions.some((t) => t.descripcion === 'Ingreso A')).toBe(true);
    expect(backupA.pendingNotifications).toHaveLength(1);
    expect(JSON.stringify(backupA)).not.toContain('Secreto Camila');
    expect(JSON.stringify(backupA)).not.toContain('Secreto Ingreso B');

    // Respaldo JSON manipulado mezclando usuario_id ajeno debe rechazarse
    const tamperedBackup = {
      ...backupA,
      transactions: [
        ...backupA.transactions,
        { ...backupA.transactions[0], id: 'tx-tampered', usuario_id: userB.id },
      ],
    };
    expect(parseAndValidateJsonBackup(JSON.stringify(tamperedBackup))).toBeNull();

    const csvA = await exportService.exportDatabaseToCsv({
      usuarioId: DEFAULT_USER_ID,
      csvScope: 'ledger',
    });
    expect(csvA).toContain('Ingreso A');
    expect(csvA).not.toContain('Secreto Ingreso B');
    expect(csvA).not.toContain('Comercio B');
  });
});
