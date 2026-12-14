import * as ExpoCrypto from 'expo-crypto';
import { DEFAULT_USER_ID, type IQashDatabase } from '../../database';
import type {
  BankNotificationSource,
  PendingNotificationItem,
  SavingsRuleMode,
  Transaction,
  TransactionType,
} from '../../types/models';
import {
  MAX_EPOCH_MS,
  MAX_SAFE_BANK_AMOUNT,
  parseBankNotification,
  type BankNotificationParseInput,
  type ParsedBankNotification,
} from './bankRegexParser';

export const DEDUPE_TIME_WINDOW_MS = 60_000;
export const MAX_PENDING_QUEUE_SIZE = 100;
const VALID_SOURCES = new Set<BankNotificationSource>(['nequi', 'daviplata', 'bancolombia']);
const VALID_TX_TYPES = new Set<TransactionType>(['ingreso', 'gasto']);
const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const MAX_CUSTOM_DEDUPE_KEY_RE = /^[a-zA-Z0-9:_-]{8,128}$/;

interface PendingNotificationRow {
  id: string;
  app_origen: BankNotificationSource;
  tipo: TransactionType;
  monto: number;
  comercio_o_contacto: string | null;
  texto_original: string;
  fecha_detectada: string;
  dedupe_key: string | null;
}

interface UserSavingsConfigRow {
  id: string;
  porcentaje_ahorro_default: number;
  modo_ahorro_default?: SavingsRuleMode | null;
  monto_ahorro_default?: number | null;
}

interface PragmaTableInfoRow {
  name: string;
}

export interface ConfirmPendingNotificationInput {
  notificationId: string;
  categoria_id: string;
  usuario_id?: string;
  ubicacion?: string;
  descripcion?: string;
}

export interface EnqueueNotificationResult {
  enqueued: boolean;
  reason?: 'duplicate' | 'invalid';
  item: PendingNotificationItem | null;
}

export interface IngestRawNotificationResult {
  parsed: ParsedBankNotification | null;
  enqueued: boolean;
  reason?: 'unrecognized' | 'duplicate' | 'invalid';
  item: PendingNotificationItem | null;
}

export interface ConfirmNotificationResult {
  transaction: Transaction;
  removedNotificationId: string;
}

export interface IPendingNotificationQueueService {
  enqueueParsed(parsed: ParsedBankNotification): Promise<EnqueueNotificationResult>;
  ingestRawEvent(rawEvent: BankNotificationParseInput): Promise<IngestRawNotificationResult>;
  listPending(limit?: number): Promise<PendingNotificationItem[]>;
  getById(notificationId: string): Promise<PendingNotificationItem | null>;
  confirmNotification(input: ConfirmPendingNotificationInput): Promise<ConfirmNotificationResult>;
  dismissNotification(notificationId: string): Promise<boolean>;
  clearAll(): Promise<number>;
}

function generateSecureId(prefix: string): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) {
    return `${prefix}-${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${prefix}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (typeof ExpoCrypto.randomUUID === 'function') {
    return `${prefix}-${ExpoCrypto.randomUUID()}`;
  }
  throw new Error('No hay generador criptográfico seguro disponible para notificaciones.');
}

function assertRequiredString(value: unknown, field: string, maxLen: number = 128): string {
  if (typeof value !== 'string') {
    throw new Error(`El campo ${field} debe ser texto válido.`);
  }
  const trimmed = value.replace(CONTROL_AND_BIDI_RE, ' ').trim();
  if (!trimmed) {
    throw new Error(`El campo ${field} es obligatorio.`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`El campo ${field} excede el máximo de ${maxLen} caracteres.`);
  }
  return trimmed;
}

function sanitizeOptionalText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(CONTROL_AND_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Construye una llave determinista de deduplicación acotada por ventana temporal
 * `(sourceApp, type, amount, counterparty, windowBucket)` cuando el puente nativo no envía `dedupeKey`.
 */
export function buildNotificationDedupeKey(parsed: ParsedBankNotification): string {
  if (parsed.dedupeKey && MAX_CUSTOM_DEDUPE_KEY_RE.test(parsed.dedupeKey.trim())) {
    return parsed.dedupeKey.trim();
  }
  const windowBucket = Math.floor(parsed.rawTimestamp / DEDUPE_TIME_WINDOW_MS);
  const counterparty = (parsed.counterpartyOrPlace ?? '').trim().toLowerCase();
  const payload = `${parsed.sourceApp}|${parsed.type}|${parsed.amount}|${counterparty}|${windowBucket}`;

  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `q_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function mapPendingRow(row: PendingNotificationRow): PendingNotificationItem {
  return {
    id: row.id,
    app_origen: row.app_origen,
    tipo: row.tipo,
    monto: row.monto,
    comercio_o_contacto: row.comercio_o_contacto ?? undefined,
    texto_original: row.texto_original,
    fecha_detectada: row.fecha_detectada,
  };
}

export class PendingNotificationQueueService implements IPendingNotificationQueueService {
  constructor(private readonly db: IQashDatabase) {}

  private async trimOverflowLocked(): Promise<void> {
    await this.db.runAsync(
      `DELETE FROM notificaciones_pendientes
       WHERE id NOT IN (
         SELECT id FROM notificaciones_pendientes
         ORDER BY fecha_detectada DESC, rowid DESC
         LIMIT ?
       )`,
      [MAX_PENDING_QUEUE_SIZE],
    );
  }

  private async readUserSavingsConfigLocked(usuarioId: string): Promise<UserSavingsConfigRow> {
    const columns = await this.db.getAllAsync<PragmaTableInfoRow>('PRAGMA table_info(usuarios)');
    const colNames = new Set(columns.map((c) => c.name));
    const hasV2Rule =
      colNames.has('modo_ahorro_default') && colNames.has('monto_ahorro_default');

    const user = await this.db.getFirstAsync<UserSavingsConfigRow>(
      hasV2Rule
        ? `SELECT id, porcentaje_ahorro_default, modo_ahorro_default, monto_ahorro_default
           FROM usuarios WHERE id = ?`
        : `SELECT id, porcentaje_ahorro_default FROM usuarios WHERE id = ?`,
      [usuarioId],
    );
    if (!user) {
      throw new Error('El usuario indicado no existe.');
    }
    return user;
  }

  async enqueueParsed(parsed: ParsedBankNotification): Promise<EnqueueNotificationResult> {
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !VALID_SOURCES.has(parsed.sourceApp) ||
      !VALID_TX_TYPES.has(parsed.type) ||
      typeof parsed.amount !== 'number' ||
      !Number.isSafeInteger(parsed.amount) ||
      parsed.amount <= 0 ||
      parsed.amount > MAX_SAFE_BANK_AMOUNT
    ) {
      return { enqueued: false, reason: 'invalid', item: null };
    }

    const validTs =
      typeof parsed.rawTimestamp === 'number' &&
      Number.isFinite(parsed.rawTimestamp) &&
      parsed.rawTimestamp > 0 &&
      parsed.rawTimestamp <= MAX_EPOCH_MS
        ? Math.trunc(parsed.rawTimestamp)
        : Date.now();
    const dedupeKey = buildNotificationDedupeKey({ ...parsed, rawTimestamp: validTs });
    const id = generateSecureId('notif');
    const counterparty = sanitizeOptionalText(parsed.counterpartyOrPlace, 80);
    const originalText = sanitizeOptionalText(parsed.originalText, 600) ?? `${parsed.sourceApp} ${parsed.amount}`;
    const fechaDetectada = new Date(validTs).toISOString();

    let result: EnqueueNotificationResult = { enqueued: false, reason: 'duplicate', item: null };

    await this.db.withTransactionAsync(async () => {
      const existing = await this.db.getFirstAsync<PendingNotificationRow>(
        `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
         FROM notificaciones_pendientes
         WHERE dedupe_key = ?`,
        [dedupeKey],
      );
      if (existing) {
        result = { enqueued: false, reason: 'duplicate', item: mapPendingRow(existing) };
        return;
      }

      await this.db.runAsync(
        `INSERT INTO notificaciones_pendientes (
          id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          parsed.sourceApp,
          parsed.type,
          parsed.amount,
          counterparty ?? null,
          originalText,
          fechaDetectada,
          dedupeKey,
        ],
      );
      await this.trimOverflowLocked();

      const retained = await this.db.getFirstAsync<{ id: string }>(
        'SELECT id FROM notificaciones_pendientes WHERE id = ?',
        [id],
      );
      if (!retained) {
        result = { enqueued: false, reason: 'invalid', item: null };
        return;
      }

      result = {
        enqueued: true,
        item: {
          id,
          app_origen: parsed.sourceApp,
          tipo: parsed.type,
          monto: parsed.amount,
          comercio_o_contacto: counterparty,
          texto_original: originalText,
          fecha_detectada: fechaDetectada,
        },
      };
    });

    return result;
  }

  async ingestRawEvent(rawEvent: BankNotificationParseInput): Promise<IngestRawNotificationResult> {
    const parsed = parseBankNotification(rawEvent);
    if (!parsed) {
      return { parsed: null, enqueued: false, reason: 'unrecognized', item: null };
    }
    const enq = await this.enqueueParsed(parsed);
    return {
      parsed,
      enqueued: enq.enqueued,
      reason: enq.reason,
      item: enq.item,
    };
  }

  async listPending(limit: number = 50): Promise<PendingNotificationItem[]> {
    const safeLimit =
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_PENDING_QUEUE_SIZE) : 50;
    let items: PendingNotificationItem[] = [];
    await this.db.withTransactionAsync(async () => {
      const rows = await this.db.getAllAsync<PendingNotificationRow>(
        `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
         FROM notificaciones_pendientes
         ORDER BY fecha_detectada DESC, rowid DESC
         LIMIT ?`,
        [safeLimit],
      );
      items = rows.map(mapPendingRow);
    });
    return items;
  }

  async getById(notificationId: string): Promise<PendingNotificationItem | null> {
    const safeId = assertRequiredString(notificationId, 'notificationId');
    let item: PendingNotificationItem | null = null;
    await this.db.withTransactionAsync(async () => {
      const row = await this.db.getFirstAsync<PendingNotificationRow>(
        `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
         FROM notificaciones_pendientes
         WHERE id = ?`,
        [safeId],
      );
      item = row ? mapPendingRow(row) : null;
    });
    return item;
  }

  /**
   * Confirmación en 1 toque: mueve atómicamente una notificación pendiente a `transacciones`
   * (aplicando la regla de ahorro automática si es `ingreso`) y la elimina de la cola.
   */
  async confirmNotification(
    input: ConfirmPendingNotificationInput,
  ): Promise<ConfirmNotificationResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Los datos de confirmación deben ser un objeto válido.');
    }
    const notificationId = assertRequiredString(input.notificationId, 'notificationId');
    const categoriaId = assertRequiredString(input.categoria_id, 'categoria_id');
    const usuarioId =
      input.usuario_id === undefined
        ? DEFAULT_USER_ID
        : assertRequiredString(input.usuario_id, 'usuario_id');
    const customUbicacion = sanitizeOptionalText(input.ubicacion, 120);
    const customDescripcion = sanitizeOptionalText(input.descripcion, 240);

    let output!: ConfirmNotificationResult;

    await this.db.withTransactionAsync(async () => {
      const pending = await this.db.getFirstAsync<PendingNotificationRow>(
        `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key
         FROM notificaciones_pendientes
         WHERE id = ?`,
        [notificationId],
      );
      if (!pending) {
        throw new Error('La notificación pendiente no existe o ya fue procesada.');
      }

      const user = await this.readUserSavingsConfigLocked(usuarioId);
      const cat = await this.db.getFirstAsync<{ id: string; tipo: TransactionType }>(
        'SELECT id, tipo FROM categorias WHERE id = ?',
        [categoriaId],
      );
      if (!cat) {
        throw new Error('La categoría indicada no existe.');
      }
      if (cat.tipo !== pending.tipo) {
        throw new Error(
          `La categoría seleccionada (${cat.tipo}) no coincide con el tipo de notificación (${pending.tipo}).`,
        );
      }

      let ahorroAsignado: number | undefined;
      if (pending.tipo === 'ingreso') {
        if (user.modo_ahorro_default === 'fijo') {
          const safeFixed =
            typeof user.monto_ahorro_default === 'number' && Number.isFinite(user.monto_ahorro_default)
              ? Math.max(0, Math.round(user.monto_ahorro_default))
              : 0;
          ahorroAsignado = Math.min(pending.monto, safeFixed);
        } else {
          const safePct =
            typeof user.porcentaje_ahorro_default === 'number' &&
            Number.isFinite(user.porcentaje_ahorro_default)
              ? Math.min(100, Math.max(0, user.porcentaje_ahorro_default))
              : 0;
          ahorroAsignado = Math.min(pending.monto, Math.round((pending.monto * safePct) / 100));
        }
      }

      const descripcion =
        customDescripcion ??
        `${pending.app_origen.toUpperCase()}: ${pending.comercio_o_contacto ?? 'Movimiento detectado'}`;
      const ubicacion = customUbicacion ?? (pending.comercio_o_contacto || undefined);
      const txId = generateSecureId('tx');

      await this.db.runAsync(
        `INSERT INTO transacciones (
          id, usuario_id, categoria_id, monto, tipo, descripcion,
          ubicacion, fecha_registro, origen, ahorro_asignado
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'notificacion', ?)`,
        [
          txId,
          usuarioId,
          categoriaId,
          pending.monto,
          pending.tipo,
          descripcion,
          ubicacion ?? null,
          pending.fecha_detectada,
          ahorroAsignado ?? null,
        ],
      );

      const delRes = await this.db.runAsync(
        'DELETE FROM notificaciones_pendientes WHERE id = ?',
        [notificationId],
      );
      if (delRes.changes !== 1) {
        throw new Error('No se pudo retirar la notificación confirmada de la cola.');
      }

      output = {
        transaction: {
          id: txId,
          usuario_id: usuarioId,
          categoria_id: categoriaId,
          monto: pending.monto,
          tipo: pending.tipo,
          descripcion,
          ubicacion,
          fecha_registro: pending.fecha_detectada,
          origen: 'notificacion',
          ahorro_asignado: ahorroAsignado,
        },
        removedNotificationId: notificationId,
      };
    });

    return output;
  }

  async dismissNotification(notificationId: string): Promise<boolean> {
    const safeId = assertRequiredString(notificationId, 'notificationId');
    let deleted = false;
    await this.db.withTransactionAsync(async () => {
      const res = await this.db.runAsync(
        'DELETE FROM notificaciones_pendientes WHERE id = ?',
        [safeId],
      );
      deleted = res.changes > 0;
    });
    return deleted;
  }

  async clearAll(): Promise<number> {
    let changes = 0;
    await this.db.withTransactionAsync(async () => {
      const res = await this.db.runAsync('DELETE FROM notificaciones_pendientes');
      changes = res.changes;
    });
    return changes;
  }
}

export function createPendingNotificationQueueService(
  db: IQashDatabase,
): PendingNotificationQueueService {
  return new PendingNotificationQueueService(db);
}
