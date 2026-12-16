import type { BankNotificationSource } from '../../types/models';

export const QASH_NOTIFICATION_MODULE_NAME = 'QashNotificationListener';
export const QASH_NOTIFICATION_EVENT = 'onBankNotificationReceived';

export const MAX_NOTIFICATION_TITLE_LENGTH = 150;
export const MAX_NOTIFICATION_TEXT_LENGTH = 500;
export const MAX_NOTIFICATION_DEDUPE_CACHE = 200;
export const MAX_EPOCH_MS = 8_640_000_000_000_000;

/**
 * Lista blanca estricta de paquetes Android autorizados para captura on-device.
 * Construida con prototipo nulo para evitar colisiones con propiedades heredadas.
 */
export const BANK_PACKAGE_WHITELIST: Readonly<Record<string, BankNotificationSource>> =
  Object.freeze(
    Object.assign(Object.create(null) as Record<string, BankNotificationSource>, {
      'com.nequi.MobileApp': 'nequi',
      'com.davivienda.daviplataapp': 'daviplata',
      'com.todo1.mobile': 'bancolombia',
      'com.bancolombia.alamano': 'bancolombia',
    }),
  );

export interface RawBankNotificationEvent {
  sourceApp: BankNotificationSource;
  packageName: string;
  title: string;
  text: string;
  timestamp: number;
  dedupeKey: string;
}

export interface NativeNotificationListenerModule {
  isPermissionGranted(): Promise<boolean>;
  openNotificationAccessSettings(): Promise<boolean>;
  getWhitelistedPackages(): Promise<Record<string, string>>;
  drainPendingRawNotifications(): Promise<unknown[]>;
  setCaptureEnabled?(enabled: boolean): Promise<boolean>;
  clearPendingBuffer?(): Promise<boolean>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export interface NotificationEmitterSubscription {
  remove(): void;
}

export interface NotificationEventEmitterLike {
  addListener(
    eventType: string,
    listener: (payload: unknown) => void,
  ): NotificationEmitterSubscription;
}

export interface IQashNotificationBridge {
  isSupported(): boolean;
  getWhitelistedPackages(): Readonly<Record<string, BankNotificationSource>>;
  isPermissionGranted(): Promise<boolean>;
  openAccessSettings(): Promise<boolean>;
  setCaptureEnabled(enabled: boolean): Promise<void>;
  clearBuffer(): Promise<void>;
  drainBufferedNotifications(): Promise<RawBankNotificationEvent[]>;
  subscribe(
    onEvent: (event: RawBankNotificationEvent) => void,
    onError?: (err: Error) => void,
  ): () => void;
}
