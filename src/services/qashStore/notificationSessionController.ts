import { assertSafeUserId } from '../../database';
import type { PendingNotificationItem } from '../../types/models';
import {
  MAX_EPOCH_MS,
  type IQashNotificationBridge,
  type RawBankNotificationEvent,
} from '../notifications/constants';
import type {
  IngestRawNotificationResult,
  PendingNotificationQueueService,
} from '../notifications/pendingNotificationQueue';

export interface NotificationSessionActivationInput {
  usuarioId: string;
  unlocked: boolean;
  notificationsEnabled: boolean;
  sessionStartedAtMs?: number;
}

export interface NotificationSessionState {
  activeUsuarioId: string | null;
  isSessionUnlocked: boolean;
  notificationsEnabled: boolean;
  captureActive: boolean;
  sessionStartedAtMs: number;
}

export interface NotificationSessionControllerDeps {
  bridge: IQashNotificationBridge;
  queue: PendingNotificationQueueService;
  nowMs?: () => number;
  onItemEnqueued?: (item: PendingNotificationItem, usuarioId: string) => void;
  onError?: (err: Error) => void;
}

/**
 * Controla la frontera de sesión entre el NotificationListenerService nativo de Android
 * y la cola SQLite por usuario. Garantiza fail-closed:
 * - Captura nativa deshabilitada cuando no hay cuenta desbloqueada o las notificaciones están apagadas.
 * - Limpieza obligatoria del buffer nativo y JS al cerrar sesión, bloquear, fallar activación o cambiar de cuenta.
 * - Filtro estricto por marca temporal de inicio de sesión (`sessionStartedAtMs`) para impedir mezcla
 *   de eventos rezagados entre usuarios distintos.
 */
export class NotificationSessionController {
  private readonly bridge: IQashNotificationBridge;
  private readonly queue: PendingNotificationQueueService;
  private readonly nowMs: () => number;
  private readonly onItemEnqueued?: (item: PendingNotificationItem, usuarioId: string) => void;
  private readonly onError?: (err: Error) => void;

  private activeUsuarioId: string | null = null;
  private isSessionUnlocked = false;
  private notificationsEnabled = false;
  private captureActive = false;
  private sessionStartedAtMs = 0;
  private generation = 0;
  private unsubscribeNative: (() => void) | null = null;
  private opQueue: Promise<void> = Promise.resolve();

  constructor(deps: NotificationSessionControllerDeps) {
    this.bridge = deps.bridge;
    this.queue = deps.queue;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.onItemEnqueued = deps.onItemEnqueued;
    this.onError = deps.onError;
  }

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(task);
    this.opQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private resetToLockedStateLocked(clearActiveUser: boolean): void {
    this.generation += 1;
    if (clearActiveUser) {
      this.activeUsuarioId = null;
    }
    this.isSessionUnlocked = false;
    this.notificationsEnabled = false;
    this.captureActive = false;
    this.sessionStartedAtMs = 0;
  }

  private async stopCaptureAndPurgeNativeLocked(): Promise<void> {
    if (this.unsubscribeNative) {
      try {
        this.unsubscribeNative();
      } catch {
        // Ignoramos errores al desuscribir durante cierre de sesión.
      }
      this.unsubscribeNative = null;
    }
    this.captureActive = false;
    try {
      await this.bridge.setCaptureEnabled(false);
    } finally {
      await this.bridge.clearBuffer();
    }
  }

  private resolveValidatedCutoffMs(explicitValue: unknown): number {
    if (explicitValue === undefined) {
      const clock = Math.trunc(this.nowMs());
      if (!Number.isFinite(clock) || clock <= 0 || clock > MAX_EPOCH_MS) {
        throw new Error('Reloj de sesión fuera de rango válido.');
      }
      return clock;
    }
    if (typeof explicitValue !== 'number' || !Number.isFinite(explicitValue)) {
      throw new Error('La marca temporal de inicio de sesión debe ser numérica válida.');
    }
    const truncated = Math.trunc(explicitValue);
    if (truncated <= 0 || truncated > MAX_EPOCH_MS) {
      throw new Error('La marca temporal de inicio de sesión está fuera de rango.');
    }
    return truncated;
  }

  getState(): NotificationSessionState {
    return {
      activeUsuarioId: this.activeUsuarioId,
      isSessionUnlocked: this.isSessionUnlocked,
      notificationsEnabled: this.notificationsEnabled,
      captureActive: this.captureActive,
      sessionStartedAtMs: this.sessionStartedAtMs,
    };
  }

  async flushPendingTasks(): Promise<void> {
    await this.opQueue;
  }

  async activateSession(input: NotificationSessionActivationInput): Promise<NotificationSessionState> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('La configuración de sesión de notificaciones debe ser un objeto válido.');
    }
    const targetUserId = assertSafeUserId(input.usuarioId, 'usuario_id');
    const unlocked = Boolean(input.unlocked);
    const notifEnabled = Boolean(input.notificationsEnabled);

    return await this.runSerialized(async () => {
      const userChanged = this.activeUsuarioId !== null && this.activeUsuarioId !== targetUserId;
      const shouldCapture = unlocked && notifEnabled;

      if (!shouldCapture) {
        this.generation += 1;
        this.activeUsuarioId = targetUserId;
        this.isSessionUnlocked = unlocked;
        this.notificationsEnabled = notifEnabled;
        this.sessionStartedAtMs = 0;
        await this.stopCaptureAndPurgeNativeLocked();
        return this.getState();
      }

      const alreadyActiveSameUser =
        !userChanged &&
        this.activeUsuarioId === targetUserId &&
        this.isSessionUnlocked &&
        this.notificationsEnabled &&
        this.captureActive === this.bridge.isSupported();

      if (alreadyActiveSameUser) {
        return this.getState();
      }

      const cutoffMs = this.resolveValidatedCutoffMs(input.sessionStartedAtMs);
      this.generation += 1;
      const myGeneration = this.generation;
      await this.stopCaptureAndPurgeNativeLocked();

      try {
        const unsub = this.bridge.subscribe(
          (rawEvent) => {
            void this.handleIncomingNativeEvent(rawEvent, targetUserId, myGeneration, cutoffMs);
          },
          (err) => {
            if (this.generation === myGeneration && this.onError) {
              this.onError(err);
            }
          },
        );
        this.unsubscribeNative = unsub;
        await this.bridge.setCaptureEnabled(true);

        this.activeUsuarioId = targetUserId;
        this.isSessionUnlocked = true;
        this.notificationsEnabled = true;
        this.sessionStartedAtMs = cutoffMs;
        this.captureActive = this.bridge.isSupported();
        return this.getState();
      } catch (err) {
        this.resetToLockedStateLocked(true);
        await this.stopCaptureAndPurgeNativeLocked().catch(() => {});
        throw err;
      }
    });
  }

  /**
   * Actualiza únicamente el estado de notificaciones si `usuarioId` continúa siendo la cuenta
   * activa y desbloqueada. Nunca desbloquea ni cambia de usuario tras un await.
   */
  async refreshNotificationsIfActive(
    usuarioId: string,
    notificationsEnabled: boolean,
  ): Promise<NotificationSessionState> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    const nextEnabled = Boolean(notificationsEnabled);

    return await this.runSerialized(async () => {
      if (this.activeUsuarioId !== safeUserId || !this.isSessionUnlocked) {
        return this.getState();
      }
      if (!nextEnabled) {
        this.generation += 1;
        this.notificationsEnabled = false;
        this.sessionStartedAtMs = 0;
        await this.stopCaptureAndPurgeNativeLocked();
        return this.getState();
      }
      if (this.captureActive === this.bridge.isSupported() && this.notificationsEnabled) {
        return this.getState();
      }

      const cutoffMs = this.resolveValidatedCutoffMs(undefined);
      this.generation += 1;
      const myGeneration = this.generation;
      await this.stopCaptureAndPurgeNativeLocked();

      try {
        const unsub = this.bridge.subscribe(
          (rawEvent) => {
            void this.handleIncomingNativeEvent(rawEvent, safeUserId, myGeneration, cutoffMs);
          },
          (err) => {
            if (this.generation === myGeneration && this.onError) {
              this.onError(err);
            }
          },
        );
        this.unsubscribeNative = unsub;
        await this.bridge.setCaptureEnabled(true);
        this.notificationsEnabled = true;
        this.sessionStartedAtMs = cutoffMs;
        this.captureActive = this.bridge.isSupported();
        return this.getState();
      } catch (err) {
        this.resetToLockedStateLocked(true);
        await this.stopCaptureAndPurgeNativeLocked().catch(() => {});
        throw err;
      }
    });
  }

  async deactivateSession(): Promise<NotificationSessionState> {
    return await this.runSerialized(async () => {
      this.resetToLockedStateLocked(true);
      await this.stopCaptureAndPurgeNativeLocked();
      return this.getState();
    });
  }

  async lockSession(): Promise<NotificationSessionState> {
    return await this.runSerialized(async () => {
      this.resetToLockedStateLocked(false);
      await this.stopCaptureAndPurgeNativeLocked();
      return this.getState();
    });
  }

  private async handleIncomingNativeEvent(
    rawEvent: RawBankNotificationEvent,
    expectedUserId: string,
    expectedGeneration: number,
    cutoffMs: number,
  ): Promise<IngestRawNotificationResult | null> {
    return await this.runSerialized(async () => {
      if (
        this.generation !== expectedGeneration ||
        !this.isSessionUnlocked ||
        !this.notificationsEnabled ||
        !this.captureActive ||
        this.activeUsuarioId !== expectedUserId
      ) {
        return null;
      }

      if (rawEvent.timestamp < cutoffMs) {
        return null;
      }

      try {
        const res = await this.queue.ingestRawEvent(
          {
            packageName: rawEvent.packageName,
            title: rawEvent.title,
            text: rawEvent.text,
            timestamp: rawEvent.timestamp,
            dedupeKey: rawEvent.dedupeKey,
          },
          expectedUserId,
        );
        if (
          res.enqueued &&
          res.item &&
          this.generation === expectedGeneration &&
          this.activeUsuarioId === expectedUserId &&
          this.isSessionUnlocked &&
          this.onItemEnqueued
        ) {
          this.onItemEnqueued(res.item, expectedUserId);
        }
        return res;
      } catch (err: unknown) {
        if (this.onError) {
          this.onError(err instanceof Error ? err : new Error(String(err)));
        }
        return null;
      }
    });
  }
}

export function createNotificationSessionController(
  deps: NotificationSessionControllerDeps,
): NotificationSessionController {
  return new NotificationSessionController(deps);
}
