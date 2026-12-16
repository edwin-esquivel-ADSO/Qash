import * as ExpoCrypto from 'expo-crypto';
import {
  assertSafeUserId,
  DEFAULT_USER_ID,
  hasTableColumn,
  type IQashDatabase,
  type SQLiteBindValue,
} from '../../database';
import type {
  CurrencyCode,
  SavingsRuleMode,
  ThemeMode,
  UserProfile,
} from '../../types/models';
import {
  hashPinWithSalt,
  validateAccessSecret,
  verifyPinAgainstHash,
} from '../../utils/pinSecurity';

export interface LocalAccountRecord extends UserProfile {
  created_at: string;
  updated_at: string;
}

export interface CreateSqliteAccountInput {
  id?: string;
  nombre: string;
  email: string;
  moneda?: CurrencyCode;
  tema?: ThemeMode;
  porcentaje_ahorro_default?: number;
  modo_ahorro_default?: SavingsRuleMode;
  monto_ahorro_default?: number;
  pin_habilitado?: boolean;
  pin_codigo?: string;
  biometria_habilitada?: boolean;
}

export type UpdateAccountProfilePatch = Partial<
  Omit<UserProfile, 'id' | 'pin_codigo' | 'pin_habilitado' | 'biometria_habilitada'>
>;

interface UserAccountRow {
  id: string;
  nombre: string;
  email: string;
  moneda: CurrencyCode;
  tema: ThemeMode;
  porcentaje_ahorro_default: number;
  modo_ahorro_default?: SavingsRuleMode | null;
  monto_ahorro_default?: number | null;
  pin_habilitado: number;
  pin_hash?: string | null;
  biometria_habilitada: number;
  notificaciones_habilitadas: number;
  created_at: string;
  updated_at: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_CURRENCIES = new Set<CurrencyCode>(['COP', 'USD', 'EUR']);
const VALID_THEMES = new Set<ThemeMode>(['claro', 'oscuro']);
const MAX_SAFE_MONEY = 1_000_000_000_000;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyBoundAccountSecret(
  usuarioId: string,
  secret: string,
  storedHash: string | null | undefined,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (typeof secret !== 'string' || !storedHash || typeof storedHash !== 'string') {
    return { valid: false, needsRehash: false };
  }
  if (!secret.trim()) {
    return { valid: false, needsRehash: false };
  }
  if (storedHash.startsWith('pbkdf2_sha256$')) {
    return {
      valid: await verifyPinAgainstHash(secret, storedHash),
      needsRehash: false,
    };
  }
  if (storedHash.startsWith('sha256u$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return { valid: false, needsRehash: false };
    }
    const digest = await ExpoCrypto.digestStringAsync(
      ExpoCrypto.CryptoDigestAlgorithm.SHA256,
      `${parts[1]}:${usuarioId}:${secret.trim()}`,
    );
    const ok = constantTimeEqual(`sha256u$${parts[1]}$${digest}`, storedHash);
    return { valid: ok, needsRehash: ok };
  }
  if (storedHash.startsWith('sha256$')) {
    const ok = await verifyPinAgainstHash(secret, storedHash);
    return { valid: ok, needsRehash: ok };
  }
  return { valid: false, needsRehash: false };
}

function generateSecureUserId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) {
    return `usr-${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `usr-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (typeof ExpoCrypto.randomUUID === 'function') {
    return `usr-${ExpoCrypto.randomUUID()}`;
  }
  throw new Error('No hay generador criptográfico disponible para crear cuentas.');
}

function sanitizeAccountName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('El nombre de la cuenta es obligatorio.');
  }
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new Error('El nombre contiene caracteres de control no permitidos.');
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    throw new Error('El nombre de la cuenta es obligatorio.');
  }
  if (normalized.length > 80) {
    throw new Error('El nombre de la cuenta excede el máximo de 80 caracteres.');
  }
  return normalized;
}

function sanitizeAccountEmail(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Ingresa un correo electrónico válido.');
  }
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new Error('El correo contiene caracteres de control no permitidos.');
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length > 120) {
    throw new Error('El correo electrónico excede el máximo de 120 caracteres.');
  }
  if (!EMAIL_RE.test(normalized)) {
    throw new Error('Ingresa un correo electrónico válido.');
  }
  return normalized;
}

function mapUserRow(row: UserAccountRow): LocalAccountRecord {
  const modo = row.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje';
  const monto =
    typeof row.monto_ahorro_default === 'number' && Number.isFinite(row.monto_ahorro_default)
      ? Math.max(0, Math.round(row.monto_ahorro_default))
      : 0;

  return {
    id: row.id,
    nombre: row.nombre,
    email: row.email,
    moneda: row.moneda,
    tema: row.tema,
    porcentaje_ahorro_default: row.porcentaje_ahorro_default,
    modo_ahorro_default: modo,
    monto_ahorro_default: monto,
    pin_habilitado: Boolean(row.pin_habilitado),
    biometria_habilitada: Boolean(row.pin_habilitado && row.biometria_habilitada),
    notificaciones_habilitadas: Boolean(row.notificaciones_habilitadas),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class AccountService {
  constructor(private readonly db: IQashDatabase) {}

  private async buildUserSelectColumns(includePinHash: boolean = false): Promise<string> {
    const hasV2 =
      (await hasTableColumn(this.db, 'usuarios', 'modo_ahorro_default')) &&
      (await hasTableColumn(this.db, 'usuarios', 'monto_ahorro_default'));
    const pinHashCol = includePinHash ? ', pin_hash' : '';
    return hasV2
      ? `id, nombre, email, moneda, tema, porcentaje_ahorro_default,
         modo_ahorro_default, monto_ahorro_default,
         pin_habilitado${pinHashCol}, biometria_habilitada, notificaciones_habilitadas,
         created_at, updated_at`
      : `id, nombre, email, moneda, tema, porcentaje_ahorro_default,
         pin_habilitado${pinHashCol}, biometria_habilitada, notificaciones_habilitadas,
         created_at, updated_at`;
  }

  async listAccounts(): Promise<LocalAccountRecord[]> {
    let accounts: LocalAccountRecord[] = [];
    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(false);
      const rows = await this.db.getAllAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios ORDER BY created_at ASC, rowid ASC`,
      );
      accounts = rows.map(mapUserRow);
    });
    return accounts;
  }

  async getAccountById(usuarioId: string): Promise<LocalAccountRecord | null> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    let account: LocalAccountRecord | null = null;
    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(false);
      const row = await this.db.getFirstAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios WHERE id = ?`,
        [safeUserId],
      );
      account = row ? mapUserRow(row) : null;
    });
    return account;
  }

  async createAccount(input: CreateSqliteAccountInput): Promise<LocalAccountRecord> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Los datos de la nueva cuenta deben ser un objeto válido.');
    }

    const cleanName = sanitizeAccountName(input.nombre);
    const cleanEmail = sanitizeAccountEmail(input.email);

    const moneda: CurrencyCode = input.moneda ?? 'COP';
    if (!VALID_CURRENCIES.has(moneda)) {
      throw new Error('Moneda inválida.');
    }
    const tema: ThemeMode = input.tema ?? 'claro';
    if (!VALID_THEMES.has(tema)) {
      throw new Error('Tema inválido.');
    }
    const pct =
      typeof input.porcentaje_ahorro_default === 'number' &&
      Number.isFinite(input.porcentaje_ahorro_default)
        ? Math.min(100, Math.max(0, Math.round(input.porcentaje_ahorro_default)))
        : 20;
    const modo: SavingsRuleMode = input.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje';
    const montoFijo =
      typeof input.monto_ahorro_default === 'number' && Number.isFinite(input.monto_ahorro_default)
        ? Math.min(MAX_SAFE_MONEY, Math.max(0, Math.round(input.monto_ahorro_default)))
        : 0;

    let id: string;
    if (input.id !== undefined) {
      id = assertSafeUserId(input.id, 'id');
      if (id === DEFAULT_USER_ID) {
        throw new Error('El identificador reservado del sistema no puede reutilizarse.');
      }
    } else {
      id = generateSecureUserId();
    }

    let pinEnabled = false;
    let pinHash: string | null = null;
    if (input.pin_codigo !== undefined) {
      if (input.pin_habilitado === false) {
        throw new Error('No puedes definir una clave y desactivar el bloqueo al mismo tiempo.');
      }
      if (typeof input.pin_codigo !== 'string') {
        throw new Error('El PIN o contraseña inicial debe ser texto válido.');
      }
      const secretValidation = validateAccessSecret(input.pin_codigo);
      if (!secretValidation.valid || !secretValidation.clean) {
        throw new Error(secretValidation.error ?? 'PIN o contraseña inicial inválida.');
      }
      pinEnabled = true;
      pinHash = await hashPinWithSalt(secretValidation.clean);
    } else if (input.pin_habilitado === true) {
      throw new Error('Debes proporcionar un PIN o contraseña válida para activar el bloqueo.');
    }

    const biometriaEnabled = pinEnabled ? Boolean(input.biometria_habilitada) : false;
    const nowIso = new Date().toISOString();

    let created!: LocalAccountRecord;
    await this.db.withTransactionAsync(async () => {
      const existingById = await this.db.getFirstAsync<{ id: string }>(
        'SELECT id FROM usuarios WHERE id = ?',
        [id],
      );
      if (existingById) {
        throw new Error('Ya existe una cuenta registrada con ese identificador.');
      }

      const duplicateEmail = await this.db.getFirstAsync<{ id: string }>(
        "SELECT id FROM usuarios WHERE LOWER(TRIM(email)) = ? AND LOWER(TRIM(email)) <> ''",
        [cleanEmail],
      );
      if (duplicateEmail) {
        throw new Error('Ya existe una cuenta local registrada con ese correo electrónico.');
      }

      const hasV2 =
        (await hasTableColumn(this.db, 'usuarios', 'modo_ahorro_default')) &&
        (await hasTableColumn(this.db, 'usuarios', 'monto_ahorro_default'));

      if (hasV2) {
        await this.db.runAsync(
          `INSERT INTO usuarios (
            id, nombre, email, moneda, tema, porcentaje_ahorro_default,
            modo_ahorro_default, monto_ahorro_default,
            pin_habilitado, pin_hash, biometria_habilitada, notificaciones_habilitadas,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            id,
            cleanName,
            cleanEmail,
            moneda,
            tema,
            pct,
            modo,
            montoFijo,
            pinEnabled ? 1 : 0,
            pinHash,
            biometriaEnabled ? 1 : 0,
            nowIso,
            nowIso,
          ],
        );
      } else {
        await this.db.runAsync(
          `INSERT INTO usuarios (
            id, nombre, email, moneda, tema, porcentaje_ahorro_default,
            pin_habilitado, pin_hash, biometria_habilitada, notificaciones_habilitadas,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            id,
            cleanName,
            cleanEmail,
            moneda,
            tema,
            pct,
            pinEnabled ? 1 : 0,
            pinHash,
            biometriaEnabled ? 1 : 0,
            nowIso,
            nowIso,
          ],
        );
      }

      created = {
        id,
        nombre: cleanName,
        email: cleanEmail,
        moneda,
        tema,
        porcentaje_ahorro_default: pct,
        modo_ahorro_default: modo,
        monto_ahorro_default: montoFijo,
        pin_habilitado: pinEnabled,
        biometria_habilitada: biometriaEnabled,
        notificaciones_habilitadas: true,
        created_at: nowIso,
        updated_at: nowIso,
      };
    });

    return created;
  }

  async updateProfile(
    usuarioId: string,
    patch: UpdateAccountProfilePatch,
  ): Promise<LocalAccountRecord> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Los cambios de perfil deben ser un objeto válido.');
    }
    const rawRecord = patch as Record<string, unknown>;
    if (
      'pin_habilitado' in rawRecord ||
      'biometria_habilitada' in rawRecord ||
      'pin_codigo' in rawRecord ||
      'pin_hash' in rawRecord
    ) {
      throw new Error(
        'Usa los métodos autenticados de seguridad para modificar el PIN o la biometría de la cuenta.',
      );
    }

    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    let updated!: LocalAccountRecord;

    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(false);
      const existingRow = await this.db.getFirstAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios WHERE id = ?`,
        [safeUserId],
      );
      if (!existingRow) {
        throw new Error('La cuenta de usuario indicada no existe.');
      }

      const existing = mapUserRow(existingRow);
      let nextEmail = existing.email;
      if (patch.email !== undefined) {
        const cleanEmail = sanitizeAccountEmail(patch.email);
        const dup = await this.db.getFirstAsync<{ id: string }>(
          "SELECT id FROM usuarios WHERE LOWER(TRIM(email)) = ? AND id <> '' AND id <> ?",
          [cleanEmail, safeUserId],
        );
        if (dup) {
          throw new Error('Ese correo ya está en uso por otra cuenta local.');
        }
        nextEmail = cleanEmail;
      }

      const nextName =
        patch.nombre !== undefined ? sanitizeAccountName(patch.nombre) : existing.nombre;

      const nextMoneda = patch.moneda ?? existing.moneda;
      if (!VALID_CURRENCIES.has(nextMoneda)) {
        throw new Error('Moneda inválida.');
      }
      const nextTema: ThemeMode = patch.tema ?? existing.tema ?? 'claro';
      if (!VALID_THEMES.has(nextTema)) {
        throw new Error('Tema inválido.');
      }

      const nextPct =
        typeof patch.porcentaje_ahorro_default === 'number' &&
        Number.isFinite(patch.porcentaje_ahorro_default)
          ? Math.min(100, Math.max(0, Math.round(patch.porcentaje_ahorro_default)))
          : existing.porcentaje_ahorro_default;

      const nextModo: SavingsRuleMode =
        patch.modo_ahorro_default === 'fijo' || patch.modo_ahorro_default === 'porcentaje'
          ? patch.modo_ahorro_default
          : existing.modo_ahorro_default ?? 'porcentaje';

      const nextMonto =
        typeof patch.monto_ahorro_default === 'number' &&
        Number.isFinite(patch.monto_ahorro_default)
          ? Math.min(MAX_SAFE_MONEY, Math.max(0, Math.round(patch.monto_ahorro_default)))
          : existing.monto_ahorro_default ?? 0;

      const nextNotif =
        typeof patch.notificaciones_habilitadas === 'boolean'
          ? patch.notificaciones_habilitadas
          : existing.notificaciones_habilitadas;
      const nowIso = new Date().toISOString();

      const hasV2 =
        (await hasTableColumn(this.db, 'usuarios', 'modo_ahorro_default')) &&
        (await hasTableColumn(this.db, 'usuarios', 'monto_ahorro_default'));

      const setSql = hasV2
        ? `UPDATE usuarios
           SET nombre = ?, email = ?, moneda = ?, tema = ?, porcentaje_ahorro_default = ?,
               modo_ahorro_default = ?, monto_ahorro_default = ?,
               notificaciones_habilitadas = ?, updated_at = ?
           WHERE id = ?`
        : `UPDATE usuarios
           SET nombre = ?, email = ?, moneda = ?, tema = ?, porcentaje_ahorro_default = ?,
               notificaciones_habilitadas = ?, updated_at = ?
           WHERE id = ?`;

      const params: SQLiteBindValue[] = hasV2
        ? [
            nextName,
            nextEmail,
            nextMoneda,
            nextTema,
            nextPct,
            nextModo,
            nextMonto,
            nextNotif ? 1 : 0,
            nowIso,
            safeUserId,
          ]
        : [
            nextName,
            nextEmail,
            nextMoneda,
            nextTema,
            nextPct,
            nextNotif ? 1 : 0,
            nowIso,
            safeUserId,
          ];

      await this.db.runAsync(setSql, params);
      updated = {
        ...existing,
        nombre: nextName,
        email: nextEmail,
        moneda: nextMoneda,
        tema: nextTema,
        porcentaje_ahorro_default: nextPct,
        modo_ahorro_default: nextModo,
        monto_ahorro_default: nextMonto,
        notificaciones_habilitadas: nextNotif,
        updated_at: nowIso,
      };
    });

    return updated;
  }

  async verifyAccountPin(usuarioId: string, pin: string): Promise<boolean> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    if (typeof pin !== 'string') {
      return false;
    }
    let valid = false;
    await this.db.withTransactionAsync(async () => {
      const row = await this.db.getFirstAsync<{ pin_habilitado: number; pin_hash: string | null }>(
        'SELECT pin_habilitado, pin_hash FROM usuarios WHERE id = ?',
        [safeUserId],
      );
      if (!row) {
        throw new Error('La cuenta de usuario indicada no existe.');
      }
      if (!row.pin_habilitado || !row.pin_hash) {
        valid = false;
        return;
      }
      const verification = await verifyBoundAccountSecret(safeUserId, pin, row.pin_hash);
      valid = verification.valid;
      if (verification.valid && verification.needsRehash) {
        const upgradedHash = await hashPinWithSalt(pin);
        await this.db.runAsync('UPDATE usuarios SET pin_hash = ?, updated_at = ? WHERE id = ?', [
          upgradedHash,
          new Date().toISOString(),
          safeUserId,
        ]);
      }
    });
    return valid;
  }

  async enableAccountPin(
    usuarioId: string,
    newPin: string,
    currentPin?: string,
  ): Promise<LocalAccountRecord> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    if (typeof newPin !== 'string') {
      throw new Error('El PIN o contraseña debe ser texto válido.');
    }
    const validation = validateAccessSecret(newPin);
    if (!validation.valid || !validation.clean) {
      throw new Error(validation.error ?? 'PIN o contraseña inválida.');
    }

    const nextHash = await hashPinWithSalt(validation.clean);
    let updated!: LocalAccountRecord;

    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(true);
      const row = await this.db.getFirstAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios WHERE id = ?`,
        [safeUserId],
      );
      if (!row) {
        throw new Error('La cuenta de usuario indicada no existe.');
      }
      if (row.pin_habilitado) {
        const currentCheck = await verifyBoundAccountSecret(
          safeUserId,
          currentPin ?? '',
          row.pin_hash,
        );
        if (!currentCheck.valid) {
          throw new Error('Debes confirmar tu PIN o contraseña actual válido para actualizar el bloqueo.');
        }
      }

      const nowIso = new Date().toISOString();
      await this.db.runAsync(
        'UPDATE usuarios SET pin_habilitado = 1, pin_hash = ?, updated_at = ? WHERE id = ?',
        [nextHash, nowIso, safeUserId],
      );
      updated = mapUserRow({ ...row, pin_habilitado: 1, pin_hash: nextHash, updated_at: nowIso });
    });

    return updated;
  }

  async disableAccountPin(usuarioId: string, currentPin: string): Promise<LocalAccountRecord> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    let updated!: LocalAccountRecord;

    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(true);
      const row = await this.db.getFirstAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios WHERE id = ?`,
        [safeUserId],
      );
      if (!row) {
        throw new Error('La cuenta de usuario indicada no existe.');
      }

      if (row.pin_habilitado) {
        const currentCheck = await verifyBoundAccountSecret(
          safeUserId,
          typeof currentPin === 'string' ? currentPin : '',
          row.pin_hash,
        );
        if (!currentCheck.valid) {
          throw new Error('PIN o contraseña actual incorrecta. No se desactivó la protección de la cuenta.');
        }
      }

      const nowIso = new Date().toISOString();
      await this.db.runAsync(
        'UPDATE usuarios SET pin_habilitado = 0, pin_hash = NULL, biometria_habilitada = 0, updated_at = ? WHERE id = ?',
        [nowIso, safeUserId],
      );
      updated = mapUserRow({
        ...row,
        pin_habilitado: 0,
        pin_hash: null,
        biometria_habilitada: 0,
        updated_at: nowIso,
      });
    });

    return updated;
  }

  async setAccountBiometrics(
    usuarioId: string,
    enabled: boolean,
    currentPin: string,
  ): Promise<LocalAccountRecord> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    if (typeof enabled !== 'boolean') {
      throw new Error('El estado de biometría debe ser booleano.');
    }
    let updated!: LocalAccountRecord;

    await this.db.withTransactionAsync(async () => {
      const cols = await this.buildUserSelectColumns(true);
      const row = await this.db.getFirstAsync<UserAccountRow>(
        `SELECT ${cols} FROM usuarios WHERE id = ?`,
        [safeUserId],
      );
      if (!row) {
        throw new Error('La cuenta de usuario indicada no existe.');
      }
      if (!row.pin_habilitado) {
        throw new Error('Debes activar un PIN en esta cuenta antes de habilitar la biometría.');
      }
      const currentCheck = await verifyBoundAccountSecret(
        safeUserId,
        typeof currentPin === 'string' ? currentPin : '',
        row.pin_hash,
      );
      if (!currentCheck.valid) {
        throw new Error('PIN o contraseña actual incorrecta. No se modificó la biometría de la cuenta.');
      }

      const nowIso = new Date().toISOString();
      const nextBio = enabled ? 1 : 0;
      await this.db.runAsync(
        'UPDATE usuarios SET biometria_habilitada = ?, updated_at = ? WHERE id = ?',
        [nextBio, nowIso, safeUserId],
      );
      updated = mapUserRow({ ...row, biometria_habilitada: nextBio, updated_at: nowIso });
    });

    return updated;
  }

  async deleteAccount(usuarioId: string, currentPin?: string): Promise<boolean> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    let deleted = false;

    await this.db.withTransactionAsync(async () => {
      const target = await this.db.getFirstAsync<{
        id: string;
        pin_habilitado: number;
        pin_hash: string | null;
      }>('SELECT id, pin_habilitado, pin_hash FROM usuarios WHERE id = ?', [safeUserId]);
      if (!target) {
        deleted = false;
        return;
      }

      if (target.pin_habilitado) {
        const currentCheck = await verifyBoundAccountSecret(
          safeUserId,
          typeof currentPin === 'string' ? currentPin : '',
          target.pin_hash,
        );
        if (!currentCheck.valid) {
          throw new Error('Debes verificar el PIN o contraseña actual para eliminar una cuenta protegida.');
        }
      }

      const countRow = await this.db.getFirstAsync<{ total: number }>(
        'SELECT COUNT(*) AS total FROM usuarios',
      );
      if ((countRow?.total ?? 0) <= 1) {
        throw new Error('Debe permanecer al menos una cuenta registrada en el dispositivo.');
      }

      // Borrado explícito respetando FK RESTRICT sobre categorias personalizadas del usuario
      await this.db.runAsync(
        'DELETE FROM abonos WHERE prestamo_id IN (SELECT id FROM prestamos WHERE usuario_id = ?)',
        [safeUserId],
      );
      await this.db.runAsync('DELETE FROM prestamos WHERE usuario_id = ?', [safeUserId]);
      await this.db.runAsync('DELETE FROM transacciones WHERE usuario_id = ?', [safeUserId]);
      await this.db.runAsync('DELETE FROM metas_ahorro WHERE usuario_id = ?', [safeUserId]);

      if (await hasTableColumn(this.db, 'notificaciones_pendientes', 'usuario_id')) {
        await this.db.runAsync('DELETE FROM notificaciones_pendientes WHERE usuario_id = ?', [
          safeUserId,
        ]);
      }
      if (await hasTableColumn(this.db, 'categorias_ocultas_usuario', 'usuario_id')) {
        await this.db.runAsync('DELETE FROM categorias_ocultas_usuario WHERE usuario_id = ?', [
          safeUserId,
        ]);
      }
      if (await hasTableColumn(this.db, 'categorias', 'usuario_id')) {
        await this.db.runAsync('DELETE FROM categorias WHERE usuario_id = ?', [safeUserId]);
      }

      const res = await this.db.runAsync('DELETE FROM usuarios WHERE id = ?', [safeUserId]);
      deleted = res.changes > 0;
    });

    return deleted;
  }
}

export function createAccountService(db: IQashDatabase): AccountService {
  return new AccountService(db);
}
