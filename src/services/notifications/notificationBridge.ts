import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { BankNotificationSource } from '../../types/models';
import {
  BANK_PACKAGE_WHITELIST,
  MAX_EPOCH_MS,
  MAX_NOTIFICATION_DEDUPE_CACHE,
  MAX_NOTIFICATION_TEXT_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
  QASH_NOTIFICATION_EVENT,
  QASH_NOTIFICATION_MODULE_NAME,
  type IQashNotificationBridge,
  type NativeNotificationListenerModule,
  type NotificationEventEmitterLike,
  type RawBankNotificationEvent,
} from './constants';

export interface NotificationBridgeDeps {
  platformOs?: string;
  nativeModule?: NativeNotificationListenerModule | null;
  createEmitter?: (mod: NativeNotificationListenerModule) => NotificationEventEmitterLike;
}

const DEDUPE_KEY_RE = /^[a-zA-Z0-9:_-]{8,128}$/;
const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .slice(0, maxLen * 4)
    .replace(CONTROL_AND_BIDI_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function hashFallbackKey(source: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Valida y normaliza un evento crudo recibido del puente nativo Android.
 * Aplica defensa en profundidad verificando lista blanca de paquetes, concordancia
 * estricta de `sourceApp`, caracteres de control/BiDi y límites seguros de fecha y longitud.
 */
export function sanitizeRawNotificationEvent(raw: unknown): RawBankNotificationEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const candidate = raw as Record<string, unknown>;
  const packageName =
    typeof candidate.packageName === 'string' ? candidate.packageName.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(BANK_PACKAGE_WHITELIST, packageName)) {
    return null;
  }

  const mappedBank: BankNotificationSource = BANK_PACKAGE_WHITELIST[packageName];
  if (candidate.sourceApp !== mappedBank) {
    return null;
  }

  const text = sanitizeText(candidate.text, MAX_NOTIFICATION_TEXT_LENGTH);
  if (!text) {
    return null;
  }

  const title = sanitizeText(candidate.title, MAX_NOTIFICATION_TITLE_LENGTH);
  const rawTimestamp = candidate.timestamp;
  if (typeof rawTimestamp !== 'number' || !Number.isFinite(rawTimestamp)) {
    return null;
  }
  const timestamp = Math.trunc(rawTimestamp);
  if (timestamp <= 0 || timestamp > MAX_EPOCH_MS) {
    return null;
  }

  const rawKey = typeof candidate.dedupeKey === 'string' ? candidate.dedupeKey.trim() : '';
  const dedupeKey = DEDUPE_KEY_RE.test(rawKey)
    ? rawKey
    : hashFallbackKey(`${mappedBank}|${packageName}|${timestamp}|${text}`);

  return {
    sourceApp: mappedBank,
    packageName,
    title,
    text,
    timestamp,
    dedupeKey,
  };
}

function isValidNativeModule(mod: unknown): mod is NativeNotificationListenerModule {
  if (!mod || typeof mod !== 'object') {
    return false;
  }
  const candidate = mod as Record<string, unknown>;
  return (
    typeof candidate.isPermissionGranted === 'function' &&
    typeof candidate.openNotificationAccessSettings === 'function' &&
    typeof candidate.drainPendingRawNotifications === 'function' &&
    typeof candidate.addListener === 'function' &&
    typeof candidate.removeListeners === 'function'
  );
}

function getDefaultNativeModule(): NativeNotificationListenerModule | null {
  if (Platform.OS !== 'android') {
    return null;
  }
  const mod = (NativeModules as Record<string, unknown> | undefined)?.[
    QASH_NOTIFICATION_MODULE_NAME
  ];
  return isValidNativeModule(mod) ? mod : null;
}

export function createNotificationListenerBridge(
  deps: NotificationBridgeDeps = {},
): IQashNotificationBridge {
  const platformOs = deps.platformOs ?? Platform.OS;
  const rawNative =
    deps.nativeModule === undefined ? getDefaultNativeModule() : deps.nativeModule;
  const nativeModule = isValidNativeModule(rawNative) ? rawNative : null;
  const createEmitter =
    deps.createEmitter ??
    ((mod: NativeNotificationListenerModule) =>
      new NativeEventEmitter(mod as unknown as ConstructorParameters<typeof NativeEventEmitter>[0]));

  let memoizedEmitter: NotificationEventEmitterLike | null = null;
  const getEmitter = (mod: NativeNotificationListenerModule): NotificationEventEmitterLike => {
    if (!memoizedEmitter) {
      memoizedEmitter = createEmitter(mod);
    }
    return memoizedEmitter;
  };

  const seenDedupeKeys = new Set<string>();
  const undeliveredBuffered: RawBankNotificationEvent[] = [];

  const retainUndelivered = (events: RawBankNotificationEvent[]) => {
    for (const evt of events) {
      if (undeliveredBuffered.length >= MAX_NOTIFICATION_DEDUPE_CACHE) {
        undeliveredBuffered.shift();
      }
      undeliveredBuffered.push(evt);
    }
  };

  const rememberAndCheckUnique = (key: string): boolean => {
    if (seenDedupeKeys.has(key)) {
      return false;
    }
    if (seenDedupeKeys.size >= MAX_NOTIFICATION_DEDUPE_CACHE) {
      const oldest = seenDedupeKeys.values().next().value;
      if (oldest !== undefined) {
        seenDedupeKeys.delete(oldest);
      }
    }
    seenDedupeKeys.add(key);
    return true;
  };

  const isSupported = (): boolean => platformOs === 'android' && nativeModule !== null;

  const fetchAndSanitizeBuffered = async (): Promise<RawBankNotificationEvent[]> => {
    if (!isSupported() || !nativeModule) {
      return [];
    }
    const rawList = await nativeModule.drainPendingRawNotifications();
    if (!Array.isArray(rawList)) {
      return [];
    }
    const sanitized: RawBankNotificationEvent[] = [];
    for (const item of rawList) {
      const clean = sanitizeRawNotificationEvent(item);
      if (clean) {
        sanitized.push(clean);
      }
    }
    return sanitized;
  };

  const drainBufferedNotifications = async (): Promise<RawBankNotificationEvent[]> => {
    const sanitized = await fetchAndSanitizeBuffered();
    return sanitized.filter((evt) => rememberAndCheckUnique(evt.dedupeKey));
  };

  return {
    isSupported,

    getWhitelistedPackages: () => BANK_PACKAGE_WHITELIST,

    isPermissionGranted: async (): Promise<boolean> => {
      if (!isSupported() || !nativeModule) {
        return false;
      }
      return Boolean(await nativeModule.isPermissionGranted());
    },

    openAccessSettings: async (): Promise<boolean> => {
      if (!isSupported() || !nativeModule) {
        return false;
      }
      return Boolean(await nativeModule.openNotificationAccessSettings());
    },

    setCaptureEnabled: async (enabled: boolean): Promise<void> => {
      if (!isSupported() || !nativeModule) {
        return;
      }
      if (typeof nativeModule.setCaptureEnabled === 'function') {
        await nativeModule.setCaptureEnabled(Boolean(enabled));
      }
      if (!enabled) {
        seenDedupeKeys.clear();
        undeliveredBuffered.length = 0;
      }
    },

    clearBuffer: async (): Promise<void> => {
      if (!isSupported() || !nativeModule) {
        return;
      }
      if (typeof nativeModule.clearPendingBuffer === 'function') {
        await nativeModule.clearPendingBuffer();
      }
      seenDedupeKeys.clear();
      undeliveredBuffered.length = 0;
    },

    drainBufferedNotifications,

    subscribe: (onEvent, onError) => {
      if (!isSupported() || !nativeModule) {
        return () => {};
      }

      let active = true;
      const deferredBeforeDrain: RawBankNotificationEvent[] = [];
      let drainedDelivered = false;
      const emitter = getEmitter(nativeModule);

      const safeEmit = (evt: RawBankNotificationEvent) => {
        if (!active) return;
        if (!rememberAndCheckUnique(evt.dedupeKey)) return;
        try {
          onEvent(evt);
        } catch (err: unknown) {
          if (onError) {
            onError(err instanceof Error ? err : new Error(String(err)));
          }
        }
      };

      const subscription = emitter.addListener(QASH_NOTIFICATION_EVENT, (payload: unknown) => {
        if (!active) return;
        const clean = sanitizeRawNotificationEvent(payload);
        if (!clean) return;
        if (!drainedDelivered) {
          deferredBeforeDrain.push(clean);
          return;
        }
        safeEmit(clean);
      });

      void fetchAndSanitizeBuffered()
        .then((pending) => {
          drainedDelivered = true;
          if (!active) {
            retainUndelivered(pending);
            return;
          }
          const carried = undeliveredBuffered.splice(0, undeliveredBuffered.length);
          for (const evt of carried) {
            safeEmit(evt);
          }
          for (const evt of pending) {
            safeEmit(evt);
          }
          for (const evt of deferredBeforeDrain) {
            safeEmit(evt);
          }
          deferredBeforeDrain.length = 0;
        })
        .catch((err: unknown) => {
          drainedDelivered = true;
          deferredBeforeDrain.length = 0;
          if (active && onError) {
            onError(err instanceof Error ? err : new Error(String(err)));
          }
        });

      return () => {
        if (!active) return;
        active = false;
        deferredBeforeDrain.length = 0;
        subscription.remove();
      };
    },
  };
}

export const notificationListenerBridge: IQashNotificationBridge =
  createNotificationListenerBridge();
