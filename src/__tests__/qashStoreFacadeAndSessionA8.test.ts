import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  DEFAULT_USER_ID,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import {
  createNotificationListenerBridge,
  MAX_EPOCH_MS,
} from '../services/notifications';
import type {
  NativeNotificationListenerModule,
  NotificationEventEmitterLike,
} from '../services/notifications/constants';
import {
  ACCOUNT_PIN_LOCKOUT_MS,
  createQashStoreFacade,
  isSqliteStorageAvailable,
  LOCKOUT_DURATIONS_MS,
  MAX_ACCOUNT_PIN_ATTEMPTS,
  openQashStoreFacade,
} from '../services/qashStore';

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

function createFakeAndroidListenerEnv() {
  let captureEnabled = false;
  let buffered: Array<Record<string, unknown>> = [];
  const listeners = new Set<(payload: unknown) => void>();
  const captureHistory: boolean[] = [];
  let clearCount = 0;

  const nativeModule: NativeNotificationListenerModule = {
    async isPermissionGranted() {
      return true;
    },
    async openNotificationAccessSettings() {
      return true;
    },
    async getWhitelistedPackages() {
      return { 'com.nequi.MobileApp': 'nequi' };
    },
    async drainPendingRawNotifications() {
      const copy = [...buffered];
      buffered = [];
      return copy;
    },
    async setCaptureEnabled(enabled: boolean) {
      captureEnabled = enabled;
      captureHistory.push(enabled);
      if (!enabled) {
        buffered = [];
      }
      return enabled;
    },
    async clearPendingBuffer() {
      clearCount += 1;
      buffered = [];
      return true;
    },
    addListener() {},
    removeListeners() {},
  };

  const emitter: NotificationEventEmitterLike = {
    addListener(_eventType, listener) {
      listeners.add(listener);
      return {
        remove() {
          listeners.delete(listener);
        },
      };
    },
  };

  const bridge = createNotificationListenerBridge({
    platformOs: 'android',
    nativeModule,
    createEmitter: () => emitter,
  });

  return {
    bridge,
    pushBuffered: (payload: Record<string, unknown>) => {
      buffered.push(payload);
    },
    emitLive: (payload: unknown) => {
      for (const fn of Array.from(listeners)) {
        fn(payload);
      }
    },
    isCaptureEnabled: () => captureEnabled,
    getCaptureHistory: () => captureHistory,
    getClearCount: () => clearCount,
    getListenerCount: () => listeners.size,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
};

describe('Fachada unificada SQLite QashStoreFacade y Listener de Sesión (A8)', () => {
  let db: IQashDatabase;

  beforeEach(async () => {
    db = createInMemorySqliteAdapter();
    await AsyncStorage.clear();
    const secureMock = SecureStore as unknown as { __store?: Map<string, string> };
    secureMock.__store?.clear();
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('detecta disponibilidad de SQLite por plataforma y falla de forma segura en Web', async () => {
    expect(isSqliteStorageAvailable('android')).toBe(true);
    expect(isSqliteStorageAvailable('ios')).toBe(true);
    expect(isSqliteStorageAvailable('web')).toBe(false);

    const originalOs = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    try {
      await expect(openQashStoreFacade()).rejects.toThrow(/Web|respaldo/i);
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
    }
  });

  test('flujo E2E unificado multiusuario: autenticación fail-closed, contabilidad, respaldo y frontera de notificaciones', async () => {
    const fakeEnv = createFakeAndroidListenerEnv();
    let currentClockMs = Date.parse('2026-12-12T10:00:00.000Z');
    const enqueuedEvents: Array<{ id: string; userId: string }> = [];

    const store = createQashStoreFacade({
      db,
      notificationBridge: fakeEnv.bridge,
      nowMs: () => currentClockMs,
      onNotificationEnqueued: (item, usuarioId) => {
        enqueuedEvents.push({ id: item.id, userId: usuarioId });
      },
    });

    await store.initialize();

    // Antes de iniciar sesión, todo acceso operativo está bloqueado y la captura nativa apagada
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    expect(fakeEnv.getListenerCount()).toBe(0);
    await expect(store.loadSnapshot()).rejects.toThrow(/iniciar y desbloquear/i);
    await expect(
      store.addTransaction({
        categoria_id: 'cat-food',
        monto: 10000,
        tipo: 'gasto',
        descripcion: 'Sin sesión',
      }),
    ).rejects.toThrow(/iniciar y desbloquear/i);

    // Creamos Cuenta A protegida con PIN y Cuenta B protegida con otro PIN
    const userA = await store.createAccountAndSignIn({
      nombre: 'Ana Principal',
      email: 'ana@qash.app',
      pin_codigo: '2580',
      porcentaje_ahorro_default: 20,
    });
    expect(store.getSessionState().captureActive).toBe(true);
    expect(fakeEnv.isCaptureEnabled()).toBe(true);
    expect(fakeEnv.getListenerCount()).toBe(1);

    // Evento viejo con timestamp anterior a la apertura de sesión es descartado
    fakeEnv.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Pago anterior',
      text: 'Pagaste $12.000 en Panadería Vieja',
      timestamp: currentClockMs - 10_000,
      dedupeKey: 'stale_prelogin_event_1',
    });
    await flushMicrotasks();
    await store.flushNotificationSession();
    expect(await store.listPendingNotifications()).toEqual([]);

    // Evento vigente >= cutoff ingresa únicamente a Cuenta A
    fakeEnv.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Pago Nequi',
      text: 'Pagaste $32.000 en Café Ana',
      timestamp: currentClockMs + 500,
      dedupeKey: 'live_ana_event_001',
    });
    await flushMicrotasks();
    await store.flushNotificationSession();
    const pendingA = await store.listPendingNotifications();
    expect(pendingA).toHaveLength(1);
    expect(enqueuedEvents).toEqual([{ id: pendingA[0].id, userId: userA.id }]);

    // Confirmar notificación + ingreso + préstamo + abono + meta dentro de la fachada unificada
    await store.confirmPendingNotification(pendingA[0].id, 'cat-food', 'Chapinero');
    await store.recordIncomeWithSavings({
      categoria_id: 'cat-salary',
      monto: 1_000_000,
      descripcion: 'Salario Ana',
    });
    const loanA = await store.addLoan({
      tipo: 'por_cobrar',
      contacto_nombre: 'Luis',
      monto_inicial: 100_000,
      modo_interes: 'fijo',
      tasa_o_valor_interes: 10_000,
    });
    const payRes = await store.registerLoanPayment({
      prestamo_id: loanA.id,
      monto_abonado: 60_000,
      nota: 'Primer abono',
    });
    expect(payRes.ok).toBe(true);
    const goalA = await store.addSavingsGoal({
      titulo: 'Laptop Ana',
      monto_objetivo: 500_000,
      monto_actual: 250_000,
    });
    const contribRes = await store.contributeToGoal(goalA.id, 50_000);
    expect(contribRes.ok).toBe(true);

    const snapA = await store.loadSnapshot();
    expect(snapA.profile.id).toBe(userA.id);
    // 1M ingreso - 200k ahorro - 32k gasto - 100k prestamo + 60k abono - 100k traslado disponible a meta = 628.000
    expect(snapA.summary.saldo_disponible).toBe(628_000);
    expect(snapA.summary.saldo_ahorro).toBe(300_000);
    expect(snapA.summary.total_por_cobrar).toBe(50_000);
    expect(snapA.transactions).toHaveLength(2);
    expect(snapA.loans).toHaveLength(1);
    expect(snapA.loanPayments).toHaveLength(1);
    expect(snapA.savingsGoals).toHaveLength(1);

    // Apagar notificaciones en perfil corta el listener nativo inmediatamente
    await store.updateProfile({ notificaciones_habilitadas: false });
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    expect(fakeEnv.getListenerCount()).toBe(0);

    // Reactivar notificaciones y bloquear sesión detiene captura fail-closed
    await store.updateProfile({ notificaciones_habilitadas: true });
    expect(fakeEnv.isCaptureEnabled()).toBe(true);
    await store.lockSession();
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    expect(fakeEnv.getListenerCount()).toBe(0);
    await expect(store.loadSnapshot()).rejects.toThrow(/iniciar y desbloquear/i);

    // Desbloqueo exige PIN válido de Cuenta A
    expect(await store.unlockSession('0000')).toBe(false);
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    expect(await store.unlockSession('2580')).toBe(true);
    expect(fakeEnv.isCaptureEnabled()).toBe(true);

    // Al cerrar sesión y cambiar a Cuenta B, se limpia el buffer nativo y nada de A se mezcla con B
    await store.signOut();
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    const clearsAfterSignOut = fakeEnv.getClearCount();
    expect(clearsAfterSignOut).toBeGreaterThanOrEqual(1);

    currentClockMs += 60_000;
    const userB = await store.createAccountAndSignIn({
      nombre: 'Bruno B',
      email: 'bruno@qash.app',
      pin_codigo: '7410',
    });

    // Evento emitido después de sign-in en B pertenece únicamente a B
    fakeEnv.emitLive({
      sourceApp: 'bancolombia',
      packageName: 'com.todo1.mobile',
      title: 'Transferencia',
      text: 'Recibiste $400.000 de Cliente Bruno',
      timestamp: currentClockMs + 200,
      dedupeKey: 'live_bruno_event_001',
    });
    await flushMicrotasks();
    await store.flushNotificationSession();

    const snapB = await store.loadSnapshot();
    expect(snapB.profile.id).toBe(userB.id);
    expect(snapB.transactions).toEqual([]);
    expect(snapB.loans).toEqual([]);
    expect(snapB.savingsGoals).toEqual([]);
    expect(snapB.pendingNotifications).toHaveLength(1);
    expect(snapB.pendingNotifications[0]?.app_origen).toBe('bancolombia');

    // Cambiar de cuenta con PIN incorrecto cierra la sesión anterior fail-closed
    const badSwitch = await store.signIn(userA.id, '9999');
    expect(badSwitch).toMatchObject({
      ok: false,
      requiresPin: true,
      remainingAttempts: 4,
      error: expect.stringMatching(/PIN o contraseña incorrecta/i),
    });
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
    expect(fakeEnv.getListenerCount()).toBe(0);

    // Reingresar a Cuenta A conserva su estado intacto y no ve nada de Cuenta B
    const goodSwitch = await store.signIn(userA.id, '2580');
    expect(goodSwitch.ok).toBe(true);
    expect(await store.listPendingNotifications()).toEqual([]);
    const jsonA = await store.exportAsJson();
    expect(jsonA).toContain('Laptop Ana');
    expect(jsonA).not.toContain('Bruno');

    // Eliminar Cuenta B exige PIN válido de B y nunca borra a Cuenta A ni DEFAULT_USER_ID
    await expect(store.deleteAccount(userB.id, '0000')).rejects.toThrow(/PIN/i);
    expect(await store.deleteAccount(userB.id, '7410')).toBe(true);
    const remainingIds = (await store.listAccounts()).map((a) => a.id);
    expect(remainingIds).toEqual([DEFAULT_USER_ID, userA.id]);

    await store.dispose();
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
  });

  test('protege contra fuerza bruta (lockout PIN por cuenta), fallos de activación y carreras TOCTOU de sesión', async () => {
    let currentClockMs = Date.parse('2026-12-13T12:00:00.000Z');
    let failOnEnableCapture = false;

    const fakeEnv = createFakeAndroidListenerEnv();
    const originalSetCapture = fakeEnv.bridge.setCaptureEnabled;
    const flakyBridge = {
      ...fakeEnv.bridge,
      setCaptureEnabled: async (enabled: boolean) => {
        if (enabled && failOnEnableCapture) {
          throw new Error('Fallo simulado de hardware al habilitar captura.');
        }
        await originalSetCapture(enabled);
      },
    };

    const store = createQashStoreFacade({
      db,
      notificationBridge: flakyBridge,
      nowMs: () => currentClockMs,
    });

    // Doble inicialización concurrente comparte initPromise sin error
    await Promise.all([store.initialize(), store.initialize()]);

    // Reversión fail-closed si falla la activación del listener nativo
    await expect(
      store.sessionController.activateSession({
        usuarioId: DEFAULT_USER_ID,
        unlocked: true,
        notificationsEnabled: true,
        sessionStartedAtMs: -500,
      }),
    ).rejects.toThrow(/fuera de rango/i);
    await expect(
      store.sessionController.activateSession({
        usuarioId: DEFAULT_USER_ID,
        unlocked: true,
        notificationsEnabled: true,
        sessionStartedAtMs: MAX_EPOCH_MS + 1000,
      }),
    ).rejects.toThrow(/fuera de rango/i);

    failOnEnableCapture = true;
    await expect(
      store.sessionController.activateSession({
        usuarioId: DEFAULT_USER_ID,
        unlocked: true,
        notificationsEnabled: true,
      }),
    ).rejects.toThrow(/hardware/i);
    expect(store.getSessionState()).toMatchObject({
      activeUsuarioId: null,
      isSessionUnlocked: false,
      captureActive: false,
    });
    expect(fakeEnv.getListenerCount()).toBe(0);
    failOnEnableCapture = false;

    // Creamos Cuenta Protegida para probar lockout (5 intentos -> bloqueo 30s)
    const protectedAcc = await store.createAccountAndSignIn({
      nombre: 'Laura Segura',
      email: 'laura.lock@qash.app',
      pin_codigo: '4826',
    });

    // Concurrencia: updateProfile vs lockSession no debe re-desbloquear ni reactivar captura
    const profilePromise = store.updateProfile({ nombre: 'Laura Mod' });
    const lockPromise = store.lockSession();
    await Promise.all([profilePromise, lockPromise]);
    expect(store.getSessionState().isSessionUnlocked).toBe(false);
    expect(store.getSessionState().captureActive).toBe(false);

    // Probar rate-limiting por cuenta (MAX_ACCOUNT_PIN_ATTEMPTS intentos fallidos -> bloqueo)
    await store.signOut();
    for (let i = 1; i < MAX_ACCOUNT_PIN_ATTEMPTS; i++) {
      const attempt = await store.signIn(protectedAcc.id, '0000');
      expect(attempt.ok).toBe(false);
      expect(attempt.remainingAttempts).toBe(MAX_ACCOUNT_PIN_ATTEMPTS - i);
    }
    const lockedAttempt = await store.signIn(protectedAcc.id, '0000');
    expect(lockedAttempt.ok).toBe(false);
    expect(lockedAttempt.remainingAttempts).toBe(0);
    expect(lockedAttempt.lockedUntil).toBe(currentClockMs + ACCOUNT_PIN_LOCKOUT_MS);

    // Incluso con el PIN correcto, mientras siga vigente el bloqueo permanece fail-closed
    const blockedValidPin = await store.signIn(protectedAcc.id, '4826');
    expect(blockedValidPin.ok).toBe(false);
    expect(blockedValidPin.error).toMatch(/Demasiados intentos/i);

    // Backoff exponencial real: tras vencer los 30s, el intento #6 sube a 60s y #7 a 120s
    currentClockMs += ACCOUNT_PIN_LOCKOUT_MS + 1000;
    const sixthAttempt = await store.signIn(protectedAcc.id, '0000');
    expect(sixthAttempt.ok).toBe(false);
    expect(sixthAttempt.lockedUntil).toBe(currentClockMs + LOCKOUT_DURATIONS_MS[1]);

    currentClockMs += LOCKOUT_DURATIONS_MS[1] + 1000;
    const seventhAttempt = await store.signIn(protectedAcc.id, '0000');
    expect(seventhAttempt.ok).toBe(false);
    expect(seventhAttempt.lockedUntil).toBe(currentClockMs + LOCKOUT_DURATIONS_MS[2]);

    // Pasado el cooldown el PIN válido desbloquea y reinicia intentos
    currentClockMs += LOCKOUT_DURATIONS_MS[2] + 1000;
    const unlockedAfterCooldown = await store.signIn(protectedAcc.id, '4826');
    expect(unlockedAfterCooldown.ok).toBe(true);
    const lockStateReset = await store.getAccountPinLockoutState(protectedAcc.id);
    expect(lockStateReset).toEqual({ failedAttempts: 0, lockedUntil: 0 });

    // También soporta contraseñas fuertes PBKDF2-HMAC-SHA256 desde QashStoreFacade
    await store.enablePin('Qash$Segura2026!', '4826');
    await store.lockSession();
    expect(await store.unlockSession('4826')).toBe(false);
    expect(await store.unlockSession('Qash$Segura2026!')).toBe(true);

    // unlockSession también respeta el rate-limit
    await store.lockSession();
    for (let i = 0; i < MAX_ACCOUNT_PIN_ATTEMPTS; i++) {
      expect(await store.unlockSession('1111')).toBe(false);
    }
    expect(await store.unlockSession('Qash$Segura2026!')).toBe(false);
    currentClockMs += ACCOUNT_PIN_LOCKOUT_MS + 1000;
    expect(await store.unlockSession('Qash$Segura2026!')).toBe(true);

    // En móvil fail-closed si SecureStore deja de estar disponible: nunca degrada a AsyncStorage
    const isAvailSpy = jest
      .spyOn(SecureStore, 'isAvailableAsync')
      .mockResolvedValue(false);
    const originalOs = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    try {
      await expect(store.signIn(protectedAcc.id, 'Qash$Segura2026!')).rejects.toThrow(/Keystore/i);
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
      isAvailSpy.mockRestore();
    }

    // signIn con cuenta inexistente cierra sesión activa actual
    const nonExistent = await store.signIn('cuenta-no-existe');
    expect(nonExistent.ok).toBe(false);
    expect(store.getSessionState().activeUsuarioId).toBeNull();
    expect(fakeEnv.isCaptureEnabled()).toBe(false);
  });
});
