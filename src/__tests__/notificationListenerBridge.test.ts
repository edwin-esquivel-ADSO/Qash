import {
  BANK_PACKAGE_WHITELIST,
  createNotificationListenerBridge,
  MAX_EPOCH_MS,
  MAX_NOTIFICATION_DEDUPE_CACHE,
  MAX_NOTIFICATION_TEXT_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
  QASH_NOTIFICATION_EVENT,
  sanitizeRawNotificationEvent,
  type NativeNotificationListenerModule,
  type NotificationEventEmitterLike,
  type RawBankNotificationEvent,
} from '../services/notifications';

interface ManifestAttributeNode {
  $: Record<string, string>;
  action?: Array<{ $: Record<string, string> }>;
}

interface ManifestResult {
  [key: string]: unknown;
  manifest: {
    $?: Record<string, string>;
    application: Array<{
      $: Record<string, string>;
      service?: Array<
        ManifestAttributeNode & {
          'intent-filter'?: Array<{ action?: Array<{ $: Record<string, string> }> }>;
        }
      >;
    }>;
  };
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withQashNotificationListener = require('../services/notifications/withQashNotificationListener') as {
  applyNotificationServiceToManifest: (manifest: Record<string, unknown>) => ManifestResult;
  registerPackageInMainApplication: (contents: string, language: 'kt' | 'java') => string;
  applyFlagSecureInMainActivity: (contents: string, language: 'kt' | 'java') => string;
  copyNativeSourcesToAndroidProject: (srcDir: string, platformRoot: string) => void;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as {
  existsSync: (p: string) => boolean;
  mkdirSync: (p: string, opts?: { recursive?: boolean }) => void;
  mkdtempSync: (prefix: string) => string;
  readFileSync: (p: string, enc: string) => string;
  rmSync: (p: string, opts?: { recursive?: boolean; force?: boolean }) => void;
  writeFileSync: (p: string, data: string, enc: string) => void;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const os = require('os') as { tmpdir: () => string };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('path') as {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
};

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function createMockNativeModule(
  overrides: Partial<NativeNotificationListenerModule> = {},
): NativeNotificationListenerModule {
  return {
    isPermissionGranted: jest.fn(async () => true),
    openNotificationAccessSettings: jest.fn(async () => true),
    getWhitelistedPackages: jest.fn(async () => ({ ...BANK_PACKAGE_WHITELIST })),
    drainPendingRawNotifications: jest.fn(async () => []),
    setCaptureEnabled: jest.fn(async () => true),
    clearPendingBuffer: jest.fn(async () => true),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    ...overrides,
  };
}

describe('Módulo nativo Android NotificationListenerService (Tarea A4)', () => {
  test('soporta fallback seguro en iOS, Web o cuando falta el módulo nativo o algún método requerido', async () => {
    const webBridge = createNotificationListenerBridge({ platformOs: 'web', nativeModule: null });
    expect(webBridge.isSupported()).toBe(false);
    expect(await webBridge.isPermissionGranted()).toBe(false);
    expect(await webBridge.openAccessSettings()).toBe(false);
    expect(await webBridge.drainBufferedNotifications()).toEqual([]);

    const unsubWeb = webBridge.subscribe(() => {});
    expect(() => unsubWeb()).not.toThrow();

    // Incluso si se inyecta un módulo nativo mock en iOS, platformOs !== 'android' bloquea llamadas nativas
    const iosNativeMock = createMockNativeModule();
    const iosEmitterMock: NotificationEventEmitterLike = {
      addListener: jest.fn(() => ({ remove: jest.fn() })),
    };
    const iosBridge = createNotificationListenerBridge({
      platformOs: 'ios',
      nativeModule: iosNativeMock,
      createEmitter: () => iosEmitterMock,
    });
    expect(iosBridge.isSupported()).toBe(false);
    expect(await iosBridge.isPermissionGranted()).toBe(false);
    expect(await iosBridge.openAccessSettings()).toBe(false);
    expect(await iosBridge.drainBufferedNotifications()).toEqual([]);
    await iosBridge.setCaptureEnabled(false);
    await iosBridge.clearBuffer();
    const unsubIos = iosBridge.subscribe(() => {});
    unsubIos();

    expect(iosNativeMock.isPermissionGranted).not.toHaveBeenCalled();
    expect(iosNativeMock.openNotificationAccessSettings).not.toHaveBeenCalled();
    expect(iosNativeMock.drainPendingRawNotifications).not.toHaveBeenCalled();
    expect(iosNativeMock.setCaptureEnabled).not.toHaveBeenCalled();
    expect(iosNativeMock.clearPendingBuffer).not.toHaveBeenCalled();
    expect(iosEmitterMock.addListener).not.toHaveBeenCalled();

    expect(Object.keys(iosBridge.getWhitelistedPackages())).toEqual(
      expect.arrayContaining([
        'com.nequi.MobileApp',
        'com.davivienda.daviplataapp',
        'com.todo1.mobile',
        'com.bancolombia.alamano',
      ]),
    );

    // Módulo incompleto sin métodos obligatorios tampoco se habilita en Android
    const incompleteBridge = createNotificationListenerBridge({
      platformOs: 'android',
      nativeModule: { isPermissionGranted: async () => true } as unknown as NativeNotificationListenerModule,
    });
    expect(incompleteBridge.isSupported()).toBe(false);
  });

  test('filtra estrictamente lista blanca, prototype pollution, fechas límite y sanea BiDi/C1', () => {
    // Paquete no bancario rechazado
    expect(
      sanitizeRawNotificationEvent({
        sourceApp: 'nequi',
        packageName: 'com.whatsapp',
        title: 'WhatsApp',
        text: 'Enviaste $15.000',
        timestamp: 1700000000000,
        dedupeKey: 'abc123456789',
      }),
    ).toBeNull();

    // Acepta com.bancolombia.alamano con sourceApp === 'bancolombia'
    const alamano = sanitizeRawNotificationEvent({
      sourceApp: 'bancolombia',
      packageName: 'com.bancolombia.alamano',
      title: 'Bancolombia A la Mano',
      text: 'Recibiste $60.000 de Carlos',
      timestamp: 1700000000500,
      dedupeKey: 'alamano_dedupe_01',
    });
    expect(alamano).not.toBeNull();
    expect(alamano?.sourceApp).toBe('bancolombia');
    expect(alamano?.packageName).toBe('com.bancolombia.alamano');

    // Suplantación o ausencia de sourceApp respecto al packageName rechazada
    expect(
      sanitizeRawNotificationEvent({
        sourceApp: 'daviplata',
        packageName: 'com.nequi.MobileApp',
        title: 'Nequi',
        text: 'Enviaste $15.000',
        timestamp: 1700000000000,
      }),
    ).toBeNull();
    expect(
      sanitizeRawNotificationEvent({
        packageName: 'com.bancolombia.alamano',
        title: 'Alamano',
        text: 'Recibiste $10.000',
        timestamp: 1700000000000,
      }),
    ).toBeNull();

    // Arreglos, claves prototype pollution y Object.create(null) sin paquete válido rechazados
    expect(sanitizeRawNotificationEvent(['com.nequi.MobileApp'])).toBeNull();
    for (const badPkg of ['__proto__', 'constructor', 'toString']) {
      expect(
        sanitizeRawNotificationEvent({
          sourceApp: 'nequi',
          packageName: badPkg,
          text: 'test',
          timestamp: 1700000000000,
        }),
      ).toBeNull();
    }
    const nullProtoEmpty = Object.assign(Object.create(null) as Record<string, unknown>, {
      text: 'test',
      timestamp: 1700000000000,
    });
    expect(sanitizeRawNotificationEvent(nullProtoEmpty)).toBeNull();

    const nullProtoValid = Object.assign(Object.create(null) as Record<string, unknown>, {
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Pagaste $12.000',
      timestamp: 1700000000000,
      dedupeKey: 'null_proto_valid_01',
    });
    expect(sanitizeRawNotificationEvent(nullProtoValid)?.packageName).toBe('com.nequi.MobileApp');

    // Timestamps inválidos o fuera de rango ECMAScript (0.5 -> trunc(0.5) = 0, negativo, NaN, MAX_EPOCH_MS + 1)
    expect(sanitizeRawNotificationEvent(null)).toBeNull();
    expect(
      sanitizeRawNotificationEvent({
        sourceApp: 'nequi',
        packageName: 'com.nequi.MobileApp',
        text: '   ',
        timestamp: 1700000000000,
      }),
    ).toBeNull();
    for (const badTs of [0, 0.5, -1000, Number.NaN, MAX_EPOCH_MS + 1]) {
      expect(
        sanitizeRawNotificationEvent({
          sourceApp: 'nequi',
          packageName: 'com.nequi.MobileApp',
          text: 'Pagaste $10.000',
          timestamp: badTs,
        }),
      ).toBeNull();
    }
    expect(
      sanitizeRawNotificationEvent({
        sourceApp: 'nequi',
        packageName: 'com.nequi.MobileApp',
        text: 'Pagaste $10.000',
        timestamp: MAX_EPOCH_MS,
        dedupeKey: 'max_epoch_valid_01',
      })?.timestamp,
    ).toBe(MAX_EPOCH_MS);

    // Control C0/C1, zero-width, BiDi overrides y truncado seguro + dedupeKey inválido con hash fallback no plano
    const dirtyTitle = `Nequi\u0085\u202E${'A'.repeat(MAX_NOTIFICATION_TITLE_LENGTH + 40)}`;
    const dirtyText = `Nequi:\u0000\u0007\u0085\u200B\u202A\u2066\uFEFF Enviaste $25.000\n${'x'.repeat(MAX_NOTIFICATION_TEXT_LENGTH + 50)}`;
    const clean = sanitizeRawNotificationEvent({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: dirtyTitle,
      text: dirtyText,
      timestamp: 1700000000123.9,
      dedupeKey: 'bad key!',
    });

    expect(clean).not.toBeNull();
    expect(clean?.sourceApp).toBe('nequi');
    expect(clean?.title).toHaveLength(MAX_NOTIFICATION_TITLE_LENGTH);
    expect(clean?.title).not.toMatch(/[\u0085\u202E]/);
    expect(clean?.text.length).toBeLessThanOrEqual(MAX_NOTIFICATION_TEXT_LENGTH);
    expect(clean?.text).not.toMatch(
      /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/,
    );
    expect(clean?.timestamp).toBe(1700000000123);
    expect(clean?.dedupeKey).toMatch(/^fnv_[0-9a-f]{16}$/);
    expect(clean?.dedupeKey).not.toContain('Enviaste');
  });

  test('flujo E2E de suscripción, drenado, deduplicación, caché acotada y limpieza de listener en Android', async () => {
    let listenerFn: ((payload: unknown) => void) | undefined;
    let removedCount = 0;
    const emitFromNative = (payload: unknown) => {
      listenerFn?.(payload);
    };

    const nativeModule = createMockNativeModule({
      drainPendingRawNotifications: jest.fn(async () => [
        {
          sourceApp: 'nequi',
          packageName: 'com.nequi.MobileApp',
          title: 'Nequi',
          text: 'Pagaste $18.000 en Cafetería SENA',
          timestamp: 1700000001000,
          dedupeKey: 'nequi_dedupe_0001',
        },
        {
          packageName: 'com.evil.app',
          sourceApp: 'nequi',
          text: 'Texto ajeno',
          timestamp: 1700000002000,
        },
      ]),
    });

    const emitter: NotificationEventEmitterLike = {
      addListener(eventType, listener) {
        expect(eventType).toBe(QASH_NOTIFICATION_EVENT);
        listenerFn = listener;
        return {
          remove() {
            removedCount++;
            listenerFn = undefined;
          },
        };
      },
    };

    const bridge = createNotificationListenerBridge({
      platformOs: 'android',
      nativeModule,
      createEmitter: () => emitter,
    });

    expect(bridge.isSupported()).toBe(true);
    expect(await bridge.isPermissionGranted()).toBe(true);
    expect(await bridge.openAccessSettings()).toBe(true);

    const received: RawBankNotificationEvent[] = [];
    const unsubscribe = bridge.subscribe((evt) => {
      received.push(evt);
    });

    await flushMicrotasks();

    expect(received).toHaveLength(1);
    expect(received[0].sourceApp).toBe('nequi');

    // Duplicado con mismo dedupeKey -> ignorado
    emitFromNative({
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Pagaste $18.000 en Cafetería SENA',
      timestamp: 1700000001000,
      dedupeKey: 'nequi_dedupe_0001',
    });
    expect(received).toHaveLength(1);

    // Daviplata, Bancolombia y A la Mano
    emitFromNative({
      sourceApp: 'daviplata',
      packageName: 'com.davivienda.daviplataapp',
      title: 'Daviplata',
      text: 'Pasaste $30.000 a Juan',
      timestamp: 1700000005000,
      dedupeKey: 'davi_dedupe_0002',
    });
    emitFromNative({
      sourceApp: 'bancolombia',
      packageName: 'com.todo1.mobile',
      title: 'Bancolombia',
      text: 'Compra por $45.000 en Exito',
      timestamp: 1700000006000,
      dedupeKey: 'bc_dedupe_0003',
    });
    emitFromNative({
      sourceApp: 'bancolombia',
      packageName: 'com.bancolombia.alamano',
      title: 'Bancolombia A la Mano',
      text: 'Recibiste $20.000 de Maria',
      timestamp: 1700000007000,
      dedupeKey: 'alamano_dedupe_0004',
    });
    expect(received).toHaveLength(4);

    // Llenar caché más allá de MAX_NOTIFICATION_DEDUPE_CACHE
    for (let i = 0; i < MAX_NOTIFICATION_DEDUPE_CACHE + 10; i++) {
      emitFromNative({
        sourceApp: 'nequi',
        packageName: 'com.nequi.MobileApp',
        title: 'Nequi',
        text: `Movimiento ${i}`,
        timestamp: 1700000010000 + i,
        dedupeKey: `cache_key_${i}_pad`,
      });
    }
    expect(received.length).toBe(4 + MAX_NOTIFICATION_DEDUPE_CACHE + 10);

    // Desuscribir limpia de forma idempotente
    unsubscribe();
    unsubscribe();
    expect(removedCount).toBe(1);
  });

  test('ordena buffer antes de live deferredBeforeDrain, preserva buffer al desuscribir temprano y aísla errores con onError', async () => {
    let listenerFn: ((payload: unknown) => void) | undefined;
    const emitFromNative = (payload: unknown) => {
      listenerFn?.(payload);
    };

    const emitter: NotificationEventEmitterLike = {
      addListener(_eventType, listener) {
        listenerFn = listener;
        return {
          remove() {
            listenerFn = undefined;
          },
        };
      },
    };

    // 1) Desuscripción temprana antes de que resuelva el drenado no entrega ni marca dedupeKeys como vistas
    let resolveFirstDrain!: (items: unknown[]) => void;
    const bufferedB1 = {
      sourceApp: 'nequi',
      packageName: 'com.nequi.MobileApp',
      title: 'Nequi',
      text: 'Recibiste $50.000',
      timestamp: 1700000100000,
      dedupeKey: 'early_unsub_b1',
    };
    const nativeModule = createMockNativeModule({
      drainPendingRawNotifications: jest.fn().mockImplementationOnce(
        () =>
          new Promise<unknown[]>((resolve) => {
            resolveFirstDrain = resolve;
          }),
      ),
    });

    const bridge = createNotificationListenerBridge({
      platformOs: 'android',
      nativeModule,
      createEmitter: () => emitter,
    });

    const sub1Events: RawBankNotificationEvent[] = [];
    const unsub1 = bridge.subscribe((evt) => sub1Events.push(evt));

    // Evento en vivo emitido antes del drenado y antes de cancelar
    emitFromNative({
      sourceApp: 'daviplata',
      packageName: 'com.davivienda.daviplataapp',
      title: 'Daviplata',
      text: 'Pasaste $10.000',
      timestamp: 1700000100500,
      dedupeKey: 'early_unsub_live1',
    });
    unsub1();
    resolveFirstDrain([bufferedB1]);
    await flushMicrotasks();
    expect(sub1Events).toHaveLength(0);

    // 2) Re-suscribir ordena buffer [B1, B2] antes de deferredBeforeDrain [L1] y re-entrega early_unsub_b1
    let resolveSecondDrain!: (items: unknown[]) => void;
    const drainMock = nativeModule.drainPendingRawNotifications as jest.Mock;
    drainMock.mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveSecondDrain = resolve;
        }),
    );

    const orderedKeys: string[] = [];
    const errors: Error[] = [];
    const unsub2 = bridge.subscribe(
      (evt) => {
        orderedKeys.push(evt.dedupeKey);
        if (evt.dedupeKey === 'early_unsub_b1') {
          throw new Error('fallo en consumidor B1');
        }
      },
      (err) => {
        errors.push(err);
      },
    );

    // Emitir L1 (único) y duplicado de B1 mientras drenado sigue pendiente
    emitFromNative({
      sourceApp: 'daviplata',
      packageName: 'com.davivienda.daviplataapp',
      title: 'Daviplata',
      text: 'Pasaste $12.000',
      timestamp: 1700000102000,
      dedupeKey: 'live_deferred_l1',
    });
    emitFromNative(bufferedB1);
    expect(orderedKeys).toEqual([]);

    // El buffer nativo del segundo intento ya no contiene bufferedB1 (fue drenado en el intento 1),
    // pero el puente JS lo retuvo en undeliveredBuffered y lo entrega primero al re-suscribir.
    resolveSecondDrain([
      {
        sourceApp: 'bancolombia',
        packageName: 'com.todo1.mobile',
        title: 'Bancolombia',
        text: 'Transferencia por $90.000',
        timestamp: 1700000101000,
        dedupeKey: 'buffered_b2_key',
      },
    ]);
    await flushMicrotasks();

    expect(orderedKeys).toEqual(['early_unsub_b1', 'buffered_b2_key', 'live_deferred_l1']);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('fallo en consumidor B1');

    // 3) setCaptureEnabled(false) y clearBuffer() invocan al módulo nativo y limpian dedupe caché JS
    await bridge.setCaptureEnabled(false);
    expect(nativeModule.setCaptureEnabled).toHaveBeenCalledWith(false);
    emitFromNative({
      sourceApp: 'bancolombia',
      packageName: 'com.todo1.mobile',
      title: 'Bancolombia',
      text: 'Transferencia por $90.000',
      timestamp: 1700000101000,
      dedupeKey: 'buffered_b2_key',
    });
    expect(orderedKeys).toEqual([
      'early_unsub_b1',
      'buffered_b2_key',
      'live_deferred_l1',
      'buffered_b2_key',
    ]);

    await bridge.clearBuffer();
    expect(nativeModule.clearPendingBuffer).toHaveBeenCalledTimes(1);
    unsub2();

    // 4) Error en drainPendingRawNotifications se reporta vía onError sin unhandled rejection
    drainMock.mockRejectedValueOnce(new Error('fallo nativo de drenado'));
    const drainErrors: Error[] = [];
    const unsubErr = bridge.subscribe(
      () => {},
      (err) => drainErrors.push(err),
    );
    await flushMicrotasks();
    expect(drainErrors).toHaveLength(1);
    expect(drainErrors[0].message).toBe('fallo nativo de drenado');
    unsubErr();
  });

  test('Expo Config Plugin hace upsert de manifest, soporta Kotlin/Java sin falsos positivos por comentarios y verifica paridad nativa', () => {
    // Manifest preexistente con service mal configurado y tools:replace previo
    const preExistingManifest = {
      manifest: {
        application: [
          {
            $: {
              'android:name': '.MainApplication',
              'android:allowBackup': 'true',
              'tools:replace': 'android:locale',
            },
            service: [
              {
                $: {
                  'android:name': 'com.adso.qash.notifications.QashNotificationListener',
                  'android:exported': 'false',
                },
              },
            ],
          },
        ],
      },
    };

    const once = withQashNotificationListener.applyNotificationServiceToManifest(preExistingManifest);
    const twice = withQashNotificationListener.applyNotificationServiceToManifest(once);

    expect(twice.manifest.$?.['xmlns:tools']).toBe('http://schemas.android.com/tools');
    const appNode = twice.manifest.application[0];
    expect(appNode.$['android:allowBackup']).toBe('false');
    expect(appNode.$['android:fullBackupContent']).toBe('false');
    expect(appNode.$['android:usesCleartextTraffic']).toBe('false');
    expect(appNode.$['android:dataExtractionRules']).toBe('@xml/qash_data_extraction_rules');
    expect(appNode.$['tools:replace']).toBe(
      'android:locale,android:allowBackup,android:fullBackupContent,android:usesCleartextTraffic,android:dataExtractionRules',
    );

    const services = appNode.service ?? [];
    expect(services).toHaveLength(1);
    expect(services[0].$['android:name']).toBe(
      'com.adso.qash.notifications.QashNotificationListener',
    );
    expect(services[0].$['android:permission']).toBe(
      'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
    );
    expect(services[0].$['android:exported']).toBe('true');
    expect(services[0]['intent-filter']?.[0]?.action?.[0]?.$['android:name']).toBe(
      'android.service.notification.NotificationListenerService',
    );

    // Kotlin MainApplication con línea comentada NO debe bloquear la inyección activa
    const ktSampleWithComment = `package com.adso.qash

import android.app.Application
import com.facebook.react.PackageList

class MainApplication : Application() {
  override val reactNativeHost = object {
    override fun getPackages() = PackageList(this).packages.apply {
      // add(QashNotificationPackage())
    }
  }
}`;
    const ktOnce = withQashNotificationListener.registerPackageInMainApplication(
      ktSampleWithComment,
      'kt',
    );
    const ktTwice = withQashNotificationListener.registerPackageInMainApplication(ktOnce, 'kt');
    expect(ktTwice).toContain('import com.adso.qash.notifications.QashNotificationPackage');
    const activeKtCalls = ktTwice
      .split('\n')
      .filter((line) => /^\s*add\(QashNotificationPackage\(\)\)/.test(line));
    expect(activeKtCalls).toHaveLength(1);

    // MainActivity Kotlin/Java recibe FLAG_SECURE contra capturas y miniaturas recientes
    const ktActivity = `package com.adso.qash

import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;
    const secKt1 = withQashNotificationListener.applyFlagSecureInMainActivity(ktActivity, 'kt');
    const secKt2 = withQashNotificationListener.applyFlagSecureInMainActivity(secKt1, 'kt');
    expect(secKt2).toContain('import android.view.WindowManager');
    expect(secKt2.match(/FLAG_SECURE/g)).toHaveLength(2);

    const javaActivity = `package com.adso.qash;

import android.os.Bundle;
import com.facebook.react.ReactActivity;

public class MainActivity extends ReactActivity {
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(null);
  }
}`;
    const secJava = withQashNotificationListener.applyFlagSecureInMainActivity(javaActivity, 'java');
    expect(secJava).toContain('import android.view.WindowManager;');
    expect(secJava).toContain('getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE');

    // Java MainApplication idempotente y tolerante a comentario
    const javaSample = `package com.adso.qash;

import android.app.Application;
import com.facebook.react.PackageList;
import com.facebook.react.ReactPackage;
import java.util.List;

public class MainApplication extends Application {
  protected List<ReactPackage> getPackages() {
    List<ReactPackage> packages = new PackageList(this).getPackages();
    // packages.add(new QashNotificationPackage());
    return packages;
  }
}`;
    const javaOnce = withQashNotificationListener.registerPackageInMainApplication(javaSample, 'java');
    const javaTwice = withQashNotificationListener.registerPackageInMainApplication(javaOnce, 'java');
    expect(javaTwice).toContain('import com.adso.qash.notifications.QashNotificationPackage;');
    const activeJavaCalls = javaTwice
      .split('\n')
      .filter((line) => /^\s*packages\.add\(new QashNotificationPackage\(\)\);/.test(line));
    expect(activeJavaCalls).toHaveLength(1);

    // Lenguaje inválido falla explícitamente
    expect(() =>
      withQashNotificationListener.registerPackageInMainApplication(
        ktSampleWithComment,
        'swift' as 'kt',
      ),
    ).toThrow(/Lenguaje no soportado/);

    // Copia de fuentes Kotlin y XML desde fuente única de verdad + falla ante archivo faltante
    const nodeRequire = require as unknown as { resolve: (id: string) => string };
    const repoRoot = path.dirname(nodeRequire.resolve('../../package.json'));
    const canonicalNativeDir = path.join(
      repoRoot,
      'src',
      'services',
      'notifications',
      'native',
    );

    const tmpPlatformRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qash-a4-plugin-'));
    const tmpMissingSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'qash-a4-missing-'));
    try {
      withQashNotificationListener.copyNativeSourcesToAndroidProject(
        canonicalNativeDir,
        tmpPlatformRoot,
      );

      const expectedKotlinFiles = [
        'QashNotificationEventBus.kt',
        'QashNotificationListener.kt',
        'QashNotificationModule.kt',
        'QashNotificationPackage.kt',
      ];
      for (const fileName of expectedKotlinFiles) {
        const canonicalContent = fs.readFileSync(path.join(canonicalNativeDir, fileName), 'utf8');
        const copiedContent = fs.readFileSync(
          path.join(
            tmpPlatformRoot,
            'app',
            'src',
            'main',
            'java',
            'com',
            'adso',
            'qash',
            'notifications',
            fileName,
          ),
          'utf8',
        );
        const normalizeEol = (s: string) => s.replace(/\r\n/g, '\n');
        expect(normalizeEol(copiedContent)).toBe(normalizeEol(canonicalContent));
      }

      const generatedXml = fs.readFileSync(
        path.join(
          tmpPlatformRoot,
          'app',
          'src',
          'main',
          'res',
          'xml',
          'qash_data_extraction_rules.xml',
        ),
        'utf8',
      );
      expect(generatedXml).toContain('<data-extraction-rules>');
      expect(fs.existsSync(path.join(repoRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'adso', 'qash', 'notifications', 'QashNotificationListener.kt'))).toBe(
        fs.existsSync(path.join(repoRoot, 'android', 'build.gradle')),
      );

      // Fail-closed por defecto [L-03 / A8]: el bus nativo inicia deshabilitado, usa epoch atómico y apaga al invalidar módulo
      const eventBusKt = fs.readFileSync(path.join(canonicalNativeDir, 'QashNotificationEventBus.kt'), 'utf8');
      const moduleKt = fs.readFileSync(path.join(canonicalNativeDir, 'QashNotificationModule.kt'), 'utf8');
      expect(eventBusKt).toContain('AtomicBoolean(false)');
      expect(eventBusKt).toContain('sessionEpoch');
      expect(eventBusKt).toContain('sessionEpoch.get() == observedEpoch');
      expect(moduleKt).toContain('QashNotificationEventBus.setCaptureEnabled(false)');
      expect(moduleKt).toContain('QashNotificationEventBus.currentEpoch() != expectedEpoch');

      expect(() =>
        withQashNotificationListener.copyNativeSourcesToAndroidProject(
          tmpMissingSrc,
          tmpPlatformRoot,
        ),
      ).toThrow(/Archivo nativo Kotlin faltante/);
    } finally {
      fs.rmSync(tmpPlatformRoot, { recursive: true, force: true });
      fs.rmSync(tmpMissingSrc, { recursive: true, force: true });
    }
  });
});
