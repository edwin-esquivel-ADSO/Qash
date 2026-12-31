import type { IQashDatabase, SQLiteBindParams, SQLiteBindValue } from '../database';
import { createInitialSeedSnapshot, createEmptySnapshotForAccount } from '../modules/shared/seedData';
import type { IQashNotificationBridge, RawBankNotificationEvent } from '../services/notifications';
import {
  createNotificationUiSessionCoordinator,
  createQashStoreFacade,
  deleteAccountFromSqliteStore,
  loadSnapshotFromSqliteIfPresent,
  parseNotificationEventToPendingItem,
  syncUserSnapshotToSqliteStore,
} from '../services/qashStore';
import type { PendingNotificationItem } from '../types/models';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (dbPath: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      run: (...args: SQLiteBindValue[]) => { lastInsertRowid: number | bigint; changes: number | bigint };
      get: (...args: SQLiteBindValue[]) => unknown;
      all: (...args: SQLiteBindValue[]) => unknown[];
    };
    close: () => void;
  };
};

function createTestSqliteDb(): { db: IQashDatabase; close: () => void } {
  const raw = new DatabaseSync(':memory:');
  const bind = (params?: SQLiteBindParams): SQLiteBindValue[] => {
    if (!params) return [];
    if (!Array.isArray(params)) throw new Error('Solo parámetros posicionales.');
    return params;
  };

  const db: IQashDatabase = {
    async execAsync(source) {
      raw.exec(source);
    },
    async runAsync(source, params) {
      const res = raw.prepare(source).run(...bind(params));
      return {
        lastInsertRowId: Number(res.lastInsertRowid),
        changes: Number(res.changes),
      };
    },
    async getFirstAsync<T>(source: string, params?: SQLiteBindParams): Promise<T | null> {
      const row = raw.prepare(source).get(...bind(params)) as T | undefined;
      return row ?? null;
    },
    async getAllAsync<T>(source: string, params?: SQLiteBindParams): Promise<T[]> {
      return raw.prepare(source).all(...bind(params)) as T[];
    },
    async withTransactionAsync<T>(task: () => Promise<T>): Promise<T> {
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const result = await task();
        raw.exec('COMMIT;');
        return result;
      } catch (err) {
        raw.exec('ROLLBACK;');
        throw err;
      }
    },
    async closeAsync() {
      raw.close();
    },
  };
  return { db, close: () => raw.close() };
}

function createFakeAndroidBridge() {
  let captureEnabled = false;
  let clearedCount = 0;
  let buffered: RawBankNotificationEvent[] = [];
  const listeners = new Set<(event: RawBankNotificationEvent) => void>();

  const bridge: IQashNotificationBridge = {
    isSupported: () => true,
    getWhitelistedPackages: () => ({
      'com.nequi.MobileApp': 'nequi',
      'com.davivienda.daviplataapp': 'daviplata',
      'com.todo1.mobile': 'bancolombia',
      'com.bancolombia.alamano': 'bancolombia',
    }),
    isPermissionGranted: async () => true,
    openAccessSettings: async () => true,
    setCaptureEnabled: async (enabled: boolean) => {
      captureEnabled = enabled;
    },
    drainBufferedNotifications: async () => {
      const items = [...buffered];
      buffered = [];
      return items;
    },
    clearBuffer: async () => {
      buffered = [];
      clearedCount += 1;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    bridge,
    emitLive: (evt: RawBankNotificationEvent) => {
      for (const listener of listeners) {
        listener(evt);
      }
    },
    enqueueBuffered: (evt: RawBankNotificationEvent) => {
      buffered.push(evt);
    },
    isCaptureEnabled: () => captureEnabled,
    getClearedCount: () => clearedCount,
  };
}

describe('[B8] Integración SQLite, Bandeja de Notificaciones 1-Toque y Checklist APK', () => {
  test('NotificationUiSessionCoordinator filtra OTPs/rechazos, entrega alertas al usuario activo y bloquea fail-closed', async () => {
    const fakeBridge = createFakeAndroidBridge();
    const received: Array<{ item: PendingNotificationItem; usuarioId: string }> = [];
    let currentNow = 2_000_000;

    const coordinator = createNotificationUiSessionCoordinator({
      bridge: fakeBridge.bridge,
      nowMs: () => currentNow,
      onPendingNotification: (item, usuarioId) => {
        received.push({ item, usuarioId });
      },
    });

    // Evento rezagado capturado mientras estaba bloqueado: debe purgarse fail-closed al abrir nueva sesión
    fakeBridge.enqueueBuffered({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Enviaste $15.000 a AnteriorUsuario',
      timestamp: 1_500_000,
      dedupeKey: 'evt_stale_0001',
    });

    await coordinator.syncSession({
      usuarioId: 'usr-alpha',
      unlocked: true,
      notificationsEnabled: true,
    });

    expect(fakeBridge.isCaptureEnabled()).toBe(true);
    expect(fakeBridge.getClearedCount()).toBeGreaterThanOrEqual(1);
    expect(received).toHaveLength(0);

    // Ingreso válido recibido ya con sesión activa y desbloqueada
    fakeBridge.emitLive({
      sourceApp: 'daviplata',
      packageName: 'com.davivienda.daviplataapp',
      title: 'Daviplata',
      text: 'Recibiste $85.000 de Laura',
      timestamp: 2_000_500,
      dedupeKey: 'evt_valid_0002',
    });

    expect(received).toHaveLength(1);
    expect(received[0].usuarioId).toBe('usr-alpha');
    expect(received[0].item).toMatchObject({
      app_origen: 'daviplata',
      tipo: 'ingreso',
      monto: 85000,
    });

    // OTP y rechazo son filtrados silenciosamente; compra Nequi válida sí entra en vivo
    fakeBridge.emitLive({
      sourceApp: 'bancolombia',
      packageName: 'com.todo1.mobile',
      title: 'Bancolombia',
      text: 'Tu codigo OTP de seguridad es 849201 no lo compartas',
      timestamp: 2_001_000,
      dedupeKey: 'evt_otp_0003',
    });
    fakeBridge.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Compra rechazada por $40.000 en Exito sin fondos',
      timestamp: 2_001_500,
      dedupeKey: 'evt_rej_0004',
    });
    fakeBridge.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Pagaste $22.500 en D1',
      timestamp: 2_002_000,
      dedupeKey: 'evt_nequi_0005',
    });
    // Duplicado exacto ignorado
    fakeBridge.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Pagaste $22.500 en D1',
      timestamp: 2_002_000,
      dedupeKey: 'evt_nequi_0005',
    });

    expect(received).toHaveLength(2);
    expect(received[1].item).toMatchObject({
      app_origen: 'nequi',
      tipo: 'gasto',
      monto: 22500,
    });

    // Al bloquear sesión: fail-closed apaga captura y purga búfer
    await coordinator.syncSession({
      usuarioId: 'usr-alpha',
      unlocked: false,
      notificationsEnabled: true,
    });
    expect(fakeBridge.isCaptureEnabled()).toBe(false);
    expect(fakeBridge.getClearedCount()).toBeGreaterThanOrEqual(2);

    fakeBridge.emitLive({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Enviaste $12.000 a Nadie',
      timestamp: 2_005_000,
      dedupeKey: 'evt_locked_0006',
    });
    expect(received).toHaveLength(2);

    // parseNotificationEventToPendingItem unit sanity
    expect(
      parseNotificationEventToPendingItem({
        sourceApp: 'bancolombia',
        packageName: 'com.todo1.mobile',
        title: 'Bancolombia',
        text: 'Compra por $48.000 en Exito',
        timestamp: 2_006_000,
        dedupeKey: 'evt_unit_0007',
      }),
    ).toMatchObject({
      id: 'notif_bridge_evt_unit_0007',
      app_origen: 'bancolombia',
      tipo: 'gasto',
      monto: 48000,
    });
  });

  test('syncUserSnapshotToSqliteStore aísla dos cuentas en SQLite y confirma alertas 1-toque en fachada', async () => {
    const { db, close } = createTestSqliteDb();
    try {
      const store = createQashStoreFacade({ db });
      await store.initialize();

      const snapA = createInitialSeedSnapshot('2026-12-16T12:00:00.000Z');
      snapA.profile.id = 'usr-alpha';
      snapA.profile.email = 'alpha@gmail.com';
      snapA.transactions = snapA.transactions.map((t) => ({ ...t, usuario_id: 'usr-alpha' }));
      snapA.loans = snapA.loans.map((l) => ({ ...l, usuario_id: 'usr-alpha' }));
      snapA.savingsGoals = snapA.savingsGoals.map((g) => ({ ...g, usuario_id: 'usr-alpha' }));

      const snapB = createEmptySnapshotForAccount({
        id: 'usr-beta',
        nombre: 'Beta Privado',
        email: 'beta@gmail.com',
        moneda: 'USD',
        tema: 'oscuro',
      });
      snapB.transactions.push({
        id: 'tx-beta-1',
        usuario_id: 'usr-beta',
        categoria_id: 'cat-salary',
        monto: 900,
        tipo: 'ingreso',
        descripcion: 'Pago exclusivo Beta',
        fecha_registro: '2026-12-16T14:00:00.000Z',
        origen: 'manual',
        ahorro_asignado: 90,
      });

      await syncUserSnapshotToSqliteStore(store, snapA);
      await syncUserSnapshotToSqliteStore(store, snapB);

      // Al sincronizar cuentas reales, el placeholder semilla vacío ('user-1') queda eliminado de SQLite
      expect(await loadSnapshotFromSqliteIfPresent(store, 'user-1')).toBeNull();

      const loadedA = await loadSnapshotFromSqliteIfPresent(store, 'usr-alpha');
      const loadedB = await loadSnapshotFromSqliteIfPresent(store, 'usr-beta');
      expect(loadedA?.profile.email).toBe('alpha@gmail.com');
      expect(loadedA?.transactions.some((t) => t.descripcion === 'Pago exclusivo Beta')).toBe(false);
      expect(loadedB?.transactions.map((t) => t.descripcion)).toEqual(['Pago exclusivo Beta']);

      // Confirmación 1-toque real sobre fachada SQLite en cuenta Alpha
      await store.accounts.updateProfile('usr-alpha', { notificaciones_habilitadas: true });
      await store.signIn('usr-alpha');
      const ingest = await store.ingestRawNotification({
        packageName: 'com.nequi.MobileApp',
        sourceApp: 'nequi',
        text: 'Pagaste $31.000 en Carulla',
        timestamp: Date.now(),
        dedupeKey: 'b8-e2e-carulla-1',
      });
      expect(ingest.enqueued).toBe(true);
      const confirm = await store.confirmPendingNotification(
        ingest.item!.id,
        'cat-food',
        'Carulla',
      );
      expect(confirm.transaction.monto).toBe(31000);
      expect(confirm.transaction.origen).toBe('notificacion');

      // Eliminar Alpha en SQLite deja intacto a Beta
      await store.signOut();
      const deletedA = await deleteAccountFromSqliteStore(store, 'usr-alpha');
      expect(deletedA).toBe(true);
      expect(await loadSnapshotFromSqliteIfPresent(store, 'usr-alpha')).toBeNull();
      const betaAfter = await loadSnapshotFromSqliteIfPresent(store, 'usr-beta');
      expect(betaAfter?.transactions).toHaveLength(1);
    } finally {
      close();
    }
  });

  test('Checklist técnico APK: app.json, Config Plugin allowBackup=false/FLAG_SECURE y código nativo Kotlin presentes', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as {
      readFileSync: (filePath: string, encoding: string) => string;
      existsSync: (filePath: string) => boolean;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as {
      resolve: (...segments: string[]) => string;
      join: (...segments: string[]) => string;
    };
    const rootDir = path.resolve('.');
    const appJson = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'app.json'), 'utf8'),
    ) as {
      expo: {
        plugins?: unknown[];
        android?: {
          package?: string;
          allowBackup?: boolean;
          blockedPermissions?: string[];
        };
      };
    };

    expect(appJson.expo.android?.package).toBe('com.adso.qash');
    expect(appJson.expo.android?.allowBackup).toBe(false);
    expect(appJson.expo.android?.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.CAMERA',
        'android.permission.READ_PHONE_STATE',
        'android.permission.READ_CONTACTS',
        'android.permission.ACCESS_FINE_LOCATION',
      ]),
    );
    expect(appJson.expo.plugins).toContain('./src/services/notifications/withQashNotificationListener');

    const pluginSrc = fs.readFileSync(
      path.join(rootDir, 'src/services/notifications/withQashNotificationListener.js'),
      'utf8',
    );
    expect(pluginSrc).toContain('FLAG_SECURE');
    expect(pluginSrc).toContain('usesCleartextTraffic');
    expect(pluginSrc).toContain('qash_data_extraction_rules');
    expect(pluginSrc).toContain('android.enableMinifyInReleaseBuilds');
    expect(pluginSrc).toContain('android.enableShrinkResourcesInReleaseBuilds');
    expect(pluginSrc).toContain('minifyEnabled true');

    const easJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'eas.json'), 'utf8')) as {
      build?: {
        preview?: { android?: { buildType?: string }; env?: Record<string, string> };
        'preview-listener'?: { android?: { buildType?: string }; env?: Record<string, string> };
        production?: {
          android?: { buildType?: string };
          autoIncrement?: boolean;
          env?: Record<string, string>;
        };
        'production-listener'?: {
          android?: { buildType?: string };
          autoIncrement?: boolean;
          env?: Record<string, string>;
        };
      };
    };
    expect(easJson.build?.preview?.android?.buildType).toBe('apk');
    expect(easJson.build?.preview?.env?.QASH_ENABLE_NOTIFICATION_LISTENER).toBe('false');
    expect(easJson.build?.['preview-listener']?.env?.QASH_ENABLE_NOTIFICATION_LISTENER).toBe('true');
    expect(easJson.build?.production?.android?.buildType).toBe('app-bundle');
    expect(easJson.build?.production?.autoIncrement).toBe(true);
    expect(easJson.build?.production?.env?.QASH_ENABLE_NOTIFICATION_LISTENER).toBe('false');
    expect(easJson.build?.['production-listener']?.env?.QASH_ENABLE_NOTIFICATION_LISTENER).toBe(
      'true',
    );
    expect(fs.existsSync(path.join(rootDir, 'docs/PRIVACY_POLICY.md'))).toBe(true);
    expect(fs.existsSync(path.join(rootDir, 'docs/PLAY_STORE_CHECKLIST.md'))).toBe(true);

    // Verificar ambos modos del Config Plugin: seguro (sin listener) vs completo (con listener)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pluginMod = require('../services/notifications/withQashNotificationListener') as {
      applyNotificationServiceToManifest: (
        manifest: Record<string, unknown>,
        opts?: { includeListenerService?: boolean },
      ) => { manifest: { application: Array<{ $: Record<string, string>; service?: Array<{ $: Record<string, string> }> }> } };
    };
    const safeManifest = pluginMod.applyNotificationServiceToManifest(
      { manifest: { application: [{ $: {} }] } },
      { includeListenerService: false },
    );
    const safeApp = safeManifest.manifest.application[0];
    expect(safeApp.$['android:allowBackup']).toBe('false');
    expect(safeApp.$['android:usesCleartextTraffic']).toBe('false');
    expect(safeApp.service ?? []).toHaveLength(0);

    const fullManifest = pluginMod.applyNotificationServiceToManifest(
      { manifest: { application: [{ $: {} }] } },
      { includeListenerService: true },
    );
    expect(fullManifest.manifest.application[0].service?.[0]?.$['android:permission']).toBe(
      'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
    );

    const nativeFiles = [
      'QashNotificationEventBus.kt',
      'QashNotificationListener.kt',
      'QashNotificationModule.kt',
      'QashNotificationPackage.kt',
    ];
    for (const fileName of nativeFiles) {
      expect(
        fs.existsSync(path.join(rootDir, 'src/services/notifications/native', fileName)),
      ).toBe(true);
    }
  });
});
