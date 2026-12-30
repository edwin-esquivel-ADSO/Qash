import { assertSafeUserId } from '../../database/multiUserHelpers';
import { INITIAL_CATEGORIES } from '../../database/seed';
import type {
  Loan,
  LoanPayment,
  PendingNotificationItem,
  QashSnapshot,
} from '../../types/models';
import { parseBankNotification } from '../notifications/bankRegexParser';
import type {
  IQashNotificationBridge,
  RawBankNotificationEvent,
} from '../notifications/constants';
import { notificationListenerBridge } from '../notifications/notificationBridge';
import { tryOpenNativeQashStore } from './nativeStoreLoader';
import type { QashStoreFacade } from './qashStoreFacade';

export { tryOpenNativeQashStore };

const MAX_BRIDGE_SEEN_KEYS = 200;
const DEFAULT_CATEGORY_IDS = new Set(INITIAL_CATEGORIES.map((c) => c.id));

/**
 * Convierte un evento crudo sanitizado del bridge Android en una alerta
 * lista para la bandeja de confirmación 1-toque de Qash (filtrando OTPs,
 * rechazos y promociones mediante `parseBankNotification`).
 */
export function parseNotificationEventToPendingItem(
  rawEvent: RawBankNotificationEvent,
): PendingNotificationItem | null {
  const parsed = parseBankNotification({
    sourceApp: rawEvent.sourceApp,
    packageName: rawEvent.packageName,
    title: rawEvent.title,
    text: rawEvent.text,
    timestamp: rawEvent.timestamp,
    dedupeKey: rawEvent.dedupeKey,
  });
  if (!parsed) {
    return null;
  }

  const safeSuffix = (parsed.dedupeKey ?? `${parsed.rawTimestamp}_${parsed.amount}`)
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 48);

  return {
    id: `notif_bridge_${safeSuffix}`,
    app_origen: parsed.sourceApp,
    tipo: parsed.type,
    monto: parsed.amount,
    comercio_o_contacto: parsed.counterpartyOrPlace,
    texto_original: parsed.originalText,
    fecha_detectada: parsed.detectedAtIso,
  };
}

export interface NotificationUiSessionCoordinatorDeps {
  bridge?: IQashNotificationBridge;
  nowMs?: () => number;
  onPendingNotification: (item: PendingNotificationItem, usuarioId: string) => void;
  onError?: (err: Error) => void;
}

export interface NotificationUiSessionSyncInput {
  usuarioId: string | null;
  unlocked: boolean;
  notificationsEnabled: boolean;
  sessionStartedAtMs?: number;
}

/**
 * Coordina el ciclo de vida del `NotificationListenerService` nativo con
 * el estado de sesión en la UI (`QashProvider`):
 * - Solo captura y drena alertas cuando hay un usuario desbloqueado y con
 *   `notificaciones_habilitadas === true`.
 * - Descarta eventos previos al inicio/desbloqueo de sesión para impedir fugas
 *   entre cuentas distintas.
 * - Apaga la captura y limpia el búfer en cuanto la sesión se bloquea o cierra.
 */
export class NotificationUiSessionCoordinator {
  private readonly bridge: IQashNotificationBridge;
  private readonly nowMs: () => number;
  private readonly onPendingNotification: (
    item: PendingNotificationItem,
    usuarioId: string,
  ) => void;
  private readonly onError?: (err: Error) => void;

  private activeUsuarioId: string | null = null;
  private unlocked = false;
  private notificationsEnabled = false;
  private sessionStartedAtMs = 0;
  private generation = 0;
  private unsubscribe: (() => void) | null = null;
  private seenKeys = new Set<string>();
  private opQueue: Promise<void> = Promise.resolve();

  constructor(deps: NotificationUiSessionCoordinatorDeps) {
    this.bridge = deps.bridge ?? notificationListenerBridge;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.onPendingNotification = deps.onPendingNotification;
    this.onError = deps.onError;
  }

  private runSerialized(task: () => Promise<void>): Promise<void> {
    const next = this.opQueue.then(task);
    this.opQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private rememberKey(key: string): boolean {
    if (this.seenKeys.has(key)) return false;
    if (this.seenKeys.size >= MAX_BRIDGE_SEEN_KEYS) {
      const oldest = this.seenKeys.values().next().value;
      if (oldest !== undefined) {
        this.seenKeys.delete(oldest);
      }
    }
    this.seenKeys.add(key);
    return true;
  }

  private async stopCaptureLocked(): Promise<void> {
    if (this.unsubscribe) {
      try {
        this.unsubscribe();
      } catch {
        // Ignorar fallos al limpiar suscripción nativa.
      }
      this.unsubscribe = null;
    }
    this.seenKeys.clear();
    try {
      await this.bridge.setCaptureEnabled(false);
    } finally {
      await this.bridge.clearBuffer().catch(() => undefined);
    }
  }

  private deliverEvent(
    rawEvent: RawBankNotificationEvent,
    expectedUsuarioId: string,
    expectedGen: number,
  ): void {
    if (
      this.generation !== expectedGen ||
      !this.unlocked ||
      !this.notificationsEnabled ||
      this.activeUsuarioId !== expectedUsuarioId
    ) {
      return;
    }
    if (rawEvent.timestamp < this.sessionStartedAtMs) {
      return;
    }
    const dedupeToken =
      rawEvent.dedupeKey ||
      `${rawEvent.sourceApp}:${rawEvent.timestamp}:${rawEvent.text}`;
    if (!this.rememberKey(dedupeToken)) {
      return;
    }

    const pendingItem = parseNotificationEventToPendingItem(rawEvent);
    if (!pendingItem) {
      return;
    }
    this.onPendingNotification(pendingItem, expectedUsuarioId);
  }

  async syncSession(input: NotificationUiSessionSyncInput): Promise<void> {
    await this.runSerialized(async () => {
      const shouldCapture =
        Boolean(input.usuarioId) &&
        input.unlocked &&
        input.notificationsEnabled &&
        this.bridge.isSupported();

      if (!shouldCapture || !input.usuarioId) {
        this.generation += 1;
        this.activeUsuarioId = input.usuarioId;
        this.unlocked = false;
        this.notificationsEnabled = false;
        this.sessionStartedAtMs = 0;
        await this.stopCaptureLocked();
        return;
      }

      const safeUserId = assertSafeUserId(input.usuarioId, 'usuario_id');
      if (
        this.activeUsuarioId === safeUserId &&
        this.unlocked &&
        this.notificationsEnabled &&
        this.unsubscribe !== null
      ) {
        return;
      }

      await this.stopCaptureLocked();
      this.generation += 1;
      const myGen = this.generation;
      this.activeUsuarioId = safeUserId;
      this.unlocked = true;
      this.notificationsEnabled = true;
      this.sessionStartedAtMs =
        typeof input.sessionStartedAtMs === 'number' &&
        Number.isFinite(input.sessionStartedAtMs)
          ? Math.max(0, Math.trunc(input.sessionStartedAtMs))
          : this.nowMs();

      try {
        await this.bridge.setCaptureEnabled(true);
        if (this.generation !== myGen) {
          await this.stopCaptureLocked();
          return;
        }
        this.unsubscribe = this.bridge.subscribe((evt) => {
          this.deliverEvent(evt, safeUserId, myGen);
        });
        const buffered = await this.bridge.drainBufferedNotifications();
        for (const evt of buffered) {
          this.deliverEvent(evt, safeUserId, myGen);
        }
      } catch (err) {
        await this.stopCaptureLocked();
        this.unlocked = false;
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  getState(): {
    activeUsuarioId: string | null;
    captureActive: boolean;
    notificationsEnabled: boolean;
    unlocked: boolean;
  } {
    return {
      activeUsuarioId: this.activeUsuarioId,
      captureActive: this.unsubscribe !== null && this.unlocked && this.notificationsEnabled,
      notificationsEnabled: this.notificationsEnabled,
      unlocked: this.unlocked,
    };
  }

  async dispose(): Promise<void> {
    await this.syncSession({
      usuarioId: null,
      unlocked: false,
      notificationsEnabled: false,
    });
  }
}

export function createNotificationUiSessionCoordinator(
  deps: NotificationUiSessionCoordinatorDeps,
): NotificationUiSessionCoordinator {
  return new NotificationUiSessionCoordinator(deps);
}

/**
 * Sincroniza atómicamente el estado financiero del usuario desbloqueado
 * hacia las tablas SQLite aisladas por `usuario_id`, preservando intactos los
 * registros de otros usuarios y el `pin_hash` administrado por Keystore/AccountService.
 */
export async function syncUserSnapshotToSqliteStore(
  store: QashStoreFacade,
  snapshot: QashSnapshot,
): Promise<boolean> {
  await store.initialize();
  const userId = assertSafeUserId(snapshot.profile.id, 'profile.id');
  const nowIso = new Date().toISOString();
  const profile = snapshot.profile;
  const pct = Math.min(100, Math.max(0, Math.round(profile.porcentaje_ahorro_default ?? 20)));
  const ahorroMode = profile.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje';
  const fixedSavings = Math.max(0, Math.round(profile.monto_ahorro_default ?? 0));
  const safeTheme = profile.tema === 'oscuro' ? 'oscuro' : 'claro';

  await store.db.withTransactionAsync(async () => {
    const existingUser = await store.db.getFirstAsync<{ id: string }>(
      'SELECT id FROM usuarios WHERE id = ?;',
      [userId],
    );
    if (existingUser) {
      await store.db.runAsync(
        `UPDATE usuarios
         SET nombre = ?,
             email = ?,
             moneda = ?,
             tema = ?,
             porcentaje_ahorro_default = ?,
             modo_ahorro_default = ?,
             monto_ahorro_default = ?,
             pin_habilitado = ?,
             biometria_habilitada = ?,
             notificaciones_habilitadas = ?,
             updated_at = ?
         WHERE id = ?;`,
        [
          profile.nombre.trim() || 'Usuario Qash',
          profile.email.trim().toLowerCase(),
          profile.moneda,
          safeTheme,
          pct,
          ahorroMode,
          fixedSavings,
          profile.pin_habilitado ? 1 : 0,
          profile.biometria_habilitada ? 1 : 0,
          profile.notificaciones_habilitadas ? 1 : 0,
          nowIso,
          userId,
        ],
      );
    } else {
      await store.db.runAsync(
        `INSERT INTO usuarios (
           id, nombre, email, moneda, tema, porcentaje_ahorro_default,
           modo_ahorro_default, monto_ahorro_default,
           pin_habilitado, pin_hash, biometria_habilitada, notificaciones_habilitadas,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?);`,
        [
          userId,
          profile.nombre.trim() || 'Usuario Qash',
          profile.email.trim().toLowerCase(),
          profile.moneda,
          safeTheme,
          pct,
          ahorroMode,
          fixedSavings,
          profile.pin_habilitado ? 1 : 0,
          profile.biometria_habilitada ? 1 : 0,
          profile.notificaciones_habilitadas ? 1 : 0,
          nowIso,
          nowIso,
        ],
      );
    }

    // Limpiar cuenta semilla vacía ('user-1') si aún no ha sido usada por nadie real
    if (userId !== 'user-1') {
      await store.db.runAsync(
        `DELETE FROM usuarios
         WHERE id = 'user-1'
           AND COALESCE(TRIM(email), '') = ''
           AND pin_habilitado = 0
           AND NOT EXISTS (SELECT 1 FROM transacciones WHERE usuario_id = 'user-1')
           AND NOT EXISTS (SELECT 1 FROM prestamos WHERE usuario_id = 'user-1')
           AND NOT EXISTS (SELECT 1 FROM metas_ahorro WHERE usuario_id = 'user-1')
           AND NOT EXISTS (SELECT 1 FROM notificaciones_pendientes WHERE usuario_id = 'user-1');`,
      );
    }

    // Categorías: asegurar existencia de categorías usadas por este usuario sin pisar las de otro usuario
    for (const cat of snapshot.categories) {
      const existingCat = await store.db.getFirstAsync<{ id: string; usuario_id: string | null }>(
        'SELECT id, usuario_id FROM categorias WHERE id = ?;',
        [cat.id],
      );
      if (!existingCat) {
        const isDefaultCat = DEFAULT_CATEGORY_IDS.has(cat.id);
        await store.db.runAsync(
          `INSERT INTO categorias (id, nombre, tipo, icono, color, es_default, usuario_id)
           VALUES (?, ?, ?, ?, ?, ?, ?);`,
          [
            cat.id,
            cat.nombre.trim() || 'Otros',
            cat.tipo,
            cat.icono || 'pricetag-outline',
            cat.color || '#64748B',
            isDefaultCat ? 1 : 0,
            isDefaultCat ? null : userId,
          ],
        );
      } else if (existingCat.usuario_id === userId) {
        await store.db.runAsync(
          `UPDATE categorias
           SET nombre = ?, icono = ?, color = ?
           WHERE id = ? AND usuario_id = ?;`,
          [cat.nombre.trim() || 'Otros', cat.icono, cat.color, cat.id, userId],
        );
      }
    }

    // Reemplazar libros contables exclusivamente para este usuario dentro de la transacción atómica
    await store.db.runAsync(
      'DELETE FROM abonos WHERE prestamo_id IN (SELECT id FROM prestamos WHERE usuario_id = ?);',
      [userId],
    );
    await store.db.runAsync('DELETE FROM prestamos WHERE usuario_id = ?;', [userId]);
    await store.db.runAsync('DELETE FROM transacciones WHERE usuario_id = ?;', [userId]);
    await store.db.runAsync('DELETE FROM metas_ahorro WHERE usuario_id = ?;', [userId]);
    await store.db.runAsync('DELETE FROM notificaciones_pendientes WHERE usuario_id = ?;', [
      userId,
    ]);

    for (const tx of snapshot.transactions) {
      const monto = Math.round(tx.monto);
      if (!Number.isFinite(monto) || monto <= 0) continue;
      const ahorro =
        tx.tipo === 'ingreso' && typeof tx.ahorro_asignado === 'number'
          ? Math.min(monto, Math.max(0, Math.round(tx.ahorro_asignado)))
          : null;
      await store.db.runAsync(
        `INSERT INTO transacciones (
           id, usuario_id, categoria_id, monto, tipo, descripcion, ubicacion,
           fecha_registro, origen, ahorro_asignado
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          tx.id,
          userId,
          tx.categoria_id,
          monto,
          tx.tipo,
          tx.descripcion || 'Movimiento',
          tx.ubicacion ?? null,
          tx.fecha_registro,
          tx.origen === 'notificacion' ? 'notificacion' : 'manual',
          ahorro,
        ],
      );
    }

    const insertedLoanIds = new Set<string>();
    for (const loan of snapshot.loans) {
      const montoInicial = Math.round(loan.monto_inicial);
      const total = Math.max(montoInicial, Math.round(loan.total_a_pagar));
      const pending = Math.min(total, Math.max(0, Math.round(loan.saldo_pendiente)));
      const normalizedEstado: Loan['estado'] =
        pending === 0 ? 'saldado' : loan.estado === 'abonado' ? 'abonado' : 'pendiente';
      if (montoInicial <= 0) continue;
      insertedLoanIds.add(loan.id);
      await store.db.runAsync(
        `INSERT INTO prestamos (
           id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes,
           tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado,
           fecha_creacion, fecha_pactada, observaciones
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          loan.id,
          userId,
          loan.tipo,
          loan.contacto_nombre || 'Contacto',
          montoInicial,
          loan.modo_interes,
          loan.modo_interes === 'ninguno' ? 0 : Math.max(0, loan.tasa_o_valor_interes),
          total,
          pending,
          normalizedEstado,
          loan.fecha_creacion,
          loan.fecha_pactada ?? null,
          loan.observaciones ?? null,
        ],
      );
    }

    for (const payment of snapshot.loanPayments) {
      if (!insertedLoanIds.has(payment.prestamo_id)) continue;
      const amt = Math.round(payment.monto_abonado);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      await store.db.runAsync(
        `INSERT INTO abonos (id, prestamo_id, monto_abonado, fecha_abono, nota)
         VALUES (?, ?, ?, ?, ?);`,
        [payment.id, payment.prestamo_id, amt, payment.fecha_abono, payment.nota ?? null],
      );
    }

    for (const goal of snapshot.savingsGoals) {
      const target = Math.round(goal.monto_objetivo);
      const current = Math.max(0, Math.round(goal.monto_actual));
      const rawFromAvail = (goal as { monto_desde_disponible?: number }).monto_desde_disponible ?? 0;
      const fromAvailable = Math.min(current, Math.max(0, Math.round(rawFromAvail)));
      if (target <= 0) continue;
      await store.db.runAsync(
        `INSERT INTO metas_ahorro (
           id, usuario_id, titulo, monto_objetivo, monto_actual,
           monto_desde_disponible, fecha_limite, icono, color
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          goal.id,
          userId,
          goal.titulo || 'Meta',
          target,
          current,
          fromAvailable,
          goal.fecha_limite ?? null,
          goal.icono || 'sparkles-outline',
          goal.color || '#10B981',
        ],
      );
    }

    for (const notif of snapshot.pendingNotifications) {
      const amt = Math.round(notif.monto);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      await store.db.runAsync(
        `INSERT INTO notificaciones_pendientes (
           id, usuario_id, app_origen, tipo, monto, comercio_o_contacto,
           texto_original, fecha_detectada, dedupe_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          notif.id,
          userId,
          notif.app_origen,
          notif.tipo,
          amt,
          notif.comercio_o_contacto ?? null,
          notif.texto_original,
          notif.fecha_detectada,
          notif.id,
        ],
      );
    }
  });

  return true;
}

/**
 * Carga un `QashSnapshot` completo desde SQLite para el usuario indicado si existe
 * en la base local nativa; devuelve `null` si aún no ha sido registrado en SQLite.
 */
export async function loadSnapshotFromSqliteIfPresent(
  store: QashStoreFacade,
  usuarioId: string,
): Promise<QashSnapshot | null> {
  await store.initialize();
  const safeId = assertSafeUserId(usuarioId, 'usuario_id');
  const account = await store.accounts.getAccountById(safeId);
  if (!account) {
    return null;
  }

  const categories = await store.categories.listCategories(safeId);
  const transactions = await store.transactions.list({ usuario_id: safeId });
  const loans = await store.accounting.listLoans({ usuario_id: safeId });
  const savingsGoals = await store.accounting.listSavingsGoals(safeId);
  const pendingNotifications = await store.notifications.listPending(undefined, safeId);
  const loanPayments = await store.db.getAllAsync<LoanPayment>(
    `SELECT a.id, a.prestamo_id, a.monto_abonado, a.fecha_abono, a.nota
     FROM abonos a
     INNER JOIN prestamos p ON p.id = a.prestamo_id
     WHERE p.usuario_id = ?
     ORDER BY a.fecha_abono DESC;`,
    [safeId],
  );

  return {
    profile: {
      id: account.id,
      nombre: account.nombre,
      email: account.email,
      moneda: account.moneda,
      tema: account.tema,
      porcentaje_ahorro_default: account.porcentaje_ahorro_default,
      modo_ahorro_default: account.modo_ahorro_default,
      monto_ahorro_default: account.monto_ahorro_default,
      pin_habilitado: account.pin_habilitado,
      biometria_habilitada: account.biometria_habilitada,
      notificaciones_habilitadas: account.notificaciones_habilitadas,
    },
    categories,
    transactions,
    loans,
    loanPayments,
    savingsGoals,
    pendingNotifications,
  };
}

/**
 * Elimina de SQLite todos los datos del usuario eliminado (`ON DELETE CASCADE`)
 * dentro de una transacción segura, sin afectar las demás cuentas locales.
 */
export async function deleteAccountFromSqliteStore(
  store: QashStoreFacade,
  usuarioId: string,
): Promise<boolean> {
  await store.initialize();
  const safeId = assertSafeUserId(usuarioId, 'usuario_id');
  const res = await store.db.runAsync('DELETE FROM usuarios WHERE id = ?;', [safeId]);
  return res.changes > 0;
}
