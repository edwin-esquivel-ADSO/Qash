import {
  assertVisibleCategoryForUser,
  DEFAULT_USER_ID,
  type IQashDatabase,
  type SQLiteBindValue,
} from '../../database';
import type {
  Transaction,
  TransactionOrigin,
  TransactionType,
} from '../../types/models';
import type {
  CreateTransactionInput,
  ITransactionService,
  TransactionQueryOptions,
  TransactionTotals,
  UpdateTransactionInput,
} from '../../types/services';

interface TransactionRow {
  id: string;
  usuario_id: string;
  categoria_id: string;
  monto: number;
  tipo: TransactionType;
  descripcion: string;
  ubicacion: string | null;
  fecha_registro: string;
  origen: TransactionOrigin;
  ahorro_asignado: number | null;
}

interface TotalsRow {
  total_ingresos: number | null;
  total_gastos: number | null;
  total_ahorro: number | null;
  total_count: number | null;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;
const MAX_LIMIT = 500;
const MAX_SAFE_AMOUNT = 1_000_000_000_000;
const MAX_DESC_LENGTH = 240;
const MAX_LOCATION_LENGTH = 120;
const MAX_QUERY_LENGTH = 120;
const MAX_ID_LENGTH = 128;

let fallbackIdCounter = 0;

function generateTransactionId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) {
    return `tx-${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `tx-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  fallbackIdCounter = (fallbackIdCounter + 1) % 1_000_000;
  return `tx-${Date.now()}-${fallbackIdCounter.toString(36)}`;
}

function assertNonEmptyString(value: unknown, fieldName: string, maxLen: number = MAX_ID_LENGTH): string {
  if (typeof value !== 'string') {
    throw new Error(`El campo ${fieldName} debe ser texto válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`El campo ${fieldName} es obligatorio.`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`El campo ${fieldName} excede el máximo de ${maxLen} caracteres.`);
  }
  return trimmed;
}

function normalizeOptionalText(value: unknown, fieldName: string, maxLen: number): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`El campo ${fieldName} debe ser texto válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.slice(0, maxLen);
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizePositiveAmount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error('El monto debe ser un número finito válido.');
  }
  const rounded = Math.round(raw);
  if (rounded <= 0) {
    throw new Error('El monto debe ser mayor a 0.');
  }
  if (rounded > MAX_SAFE_AMOUNT) {
    throw new Error(`El monto supera el límite máximo permitido (${MAX_SAFE_AMOUNT}).`);
  }
  return rounded;
}

function parseStrictCalendarDate(raw: string): { year: number; month: number; day: number } | null {
  const match = DATE_ONLY_RE.exec(raw);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (year < 1970 || year > 9999) {
    throw new Error('El año de la fecha está fuera del rango permitido (1970-9999).');
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error('Fecha de calendario inválida.');
  }
  return { year, month, day };
}

function normalizeIsoTimestamp(raw: unknown, fallbackNow: boolean): string {
  if (raw === undefined) {
    if (fallbackNow) {
      return new Date().toISOString();
    }
    throw new Error('La fecha de registro es obligatoria.');
  }
  if (typeof raw !== 'string') {
    throw new Error('La fecha de registro debe ser texto ISO válido.');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    if (fallbackNow) {
      return new Date().toISOString();
    }
    throw new Error('La fecha de registro no puede estar vacía.');
  }

  const cal = parseStrictCalendarDate(trimmed);
  if (cal) {
    return `${trimmed}T00:00:00.000Z`;
  }

  if (!ISO_PREFIX_RE.test(trimmed)) {
    throw new Error('Formato de fecha de registro inválido (usa ISO-8601).');
  }
  const prefixCal = parseStrictCalendarDate(trimmed.slice(0, 10));
  if (!prefixCal) {
    throw new Error('Fecha de registro inválida.');
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Fecha de registro inválida.');
  }
  const year = parsed.getUTCFullYear();
  if (year < 1970 || year > 9999) {
    throw new Error('Año de fecha de registro fuera del rango permitido.');
  }
  return parsed.toISOString();
}

function normalizeRangeBoundary(raw: unknown, boundary: 'start' | 'end'): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('La fecha de filtro debe ser texto ISO válido.');
  }
  const trimmed = raw.trim();
  const cal = parseStrictCalendarDate(trimmed);
  if (cal) {
    return boundary === 'start'
      ? `${trimmed}T00:00:00.000Z`
      : `${trimmed}T23:59:59.999Z`;
  }
  return normalizeIsoTimestamp(trimmed, false);
}

function normalizeSavingsAllocation(
  tipo: TransactionType,
  monto: number,
  rawAhorro: unknown,
  rejectExplicitOnExpense: boolean,
): number | undefined {
  if (rawAhorro === undefined || rawAhorro === null) {
    return undefined;
  }
  if (typeof rawAhorro !== 'number' || !Number.isFinite(rawAhorro)) {
    throw new Error('El ahorro asignado debe ser un número finito válido.');
  }
  const rounded = Math.round(rawAhorro);
  if (tipo !== 'ingreso') {
    if (rejectExplicitOnExpense && rounded !== 0) {
      throw new Error('Solo los ingresos pueden tener ahorro asignado.');
    }
    return undefined;
  }
  if (rounded < 0 || rounded > monto) {
    throw new Error('El ahorro asignado debe estar entre 0 y el monto del ingreso.');
  }
  return rounded;
}

function mapRowToTransaction(row: TransactionRow): Transaction {
  return {
    id: row.id,
    usuario_id: row.usuario_id,
    categoria_id: row.categoria_id,
    monto: row.monto,
    tipo: row.tipo,
    descripcion: row.descripcion,
    ubicacion: row.ubicacion ?? undefined,
    fecha_registro: row.fecha_registro,
    origen: row.origen,
    ahorro_asignado: row.ahorro_asignado ?? undefined,
  };
}

function assertPlainObject(value: unknown, label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`El campo ${label} debe ser un objeto válido.`);
  }
}

function buildWhereClause(options: TransactionQueryOptions): {
  whereSql: string;
  params: SQLiteBindValue[];
} {
  assertPlainObject(options, 'options');
  const usuarioId =
    options.usuario_id === undefined
      ? DEFAULT_USER_ID
      : assertNonEmptyString(options.usuario_id, 'usuario_id');

  const conditions: string[] = ['usuario_id = ?'];
  const params: SQLiteBindValue[] = [usuarioId];

  if (options.tipo !== undefined && options.tipo !== 'todos') {
    if (options.tipo !== 'ingreso' && options.tipo !== 'gasto') {
      throw new Error('Filtro de tipo inválido.');
    }
    conditions.push('tipo = ?');
    params.push(options.tipo);
  }

  if (options.origen !== undefined && options.origen !== 'todos') {
    if (options.origen !== 'manual' && options.origen !== 'notificacion') {
      throw new Error('Filtro de origen inválido.');
    }
    conditions.push('origen = ?');
    params.push(options.origen);
  }

  if (options.categoria_id !== undefined) {
    conditions.push('categoria_id = ?');
    params.push(assertNonEmptyString(options.categoria_id, 'categoria_id'));
  }

  if (options.desde !== undefined) {
    conditions.push('fecha_registro >= ?');
    params.push(normalizeRangeBoundary(options.desde, 'start'));
  }

  if (options.hasta !== undefined) {
    conditions.push('fecha_registro <= ?');
    params.push(normalizeRangeBoundary(options.hasta, 'end'));
  }

  const query = normalizeOptionalText(options.query, 'query', MAX_QUERY_LENGTH);
  if (query) {
    const pattern = `%${escapeLikePattern(query.toLowerCase())}%`;
    conditions.push(
      "(LOWER(descripcion) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(ubicacion, '')) LIKE ? ESCAPE '\\')",
    );
    params.push(pattern, pattern);
  }

  return {
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
  };
}

export class TransactionService implements ITransactionService {
  constructor(private readonly db: IQashDatabase) {}

  private async assertValidCategory(
    categoriaId: string,
    expectedType: TransactionType,
    usuarioId: string,
  ): Promise<void> {
    await assertVisibleCategoryForUser(this.db, categoriaId, expectedType, usuarioId);
  }

  async create(
    input: CreateTransactionInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Transaction> {
    assertPlainObject(input, 'input');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const monto = normalizePositiveAmount(input.monto);
    const tipo = input.tipo;
    if (tipo !== 'ingreso' && tipo !== 'gasto') {
      throw new Error('Tipo de transacción inválido.');
    }

    const origen: TransactionOrigin = input.origen ?? 'manual';
    if (origen !== 'manual' && origen !== 'notificacion') {
      throw new Error('Origen de transacción inválido.');
    }

    const categoriaId = assertNonEmptyString(input.categoria_id, 'categoria_id');
    const fechaRegistro = normalizeIsoTimestamp(input.fecha_registro, true);
    const descripcion =
      normalizeOptionalText(input.descripcion, 'descripcion', MAX_DESC_LENGTH) ??
      (tipo === 'ingreso' ? 'Ingreso' : 'Gasto');
    const ubicacion = normalizeOptionalText(input.ubicacion, 'ubicacion', MAX_LOCATION_LENGTH);
    const ahorroAsignado = normalizeSavingsAllocation(tipo, monto, input.ahorro_asignado, true);
    const id = generateTransactionId();

    await this.db.withTransactionAsync(async () => {
      await this.assertValidCategory(categoriaId, tipo, safeUsuarioId);
      await this.db.runAsync(
        `INSERT INTO transacciones (
          id, usuario_id, categoria_id, monto, tipo, descripcion,
          ubicacion, fecha_registro, origen, ahorro_asignado
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          safeUsuarioId,
          categoriaId,
          monto,
          tipo,
          descripcion,
          ubicacion ?? null,
          fechaRegistro,
          origen,
          ahorroAsignado ?? null,
        ],
      );
    });

    return {
      id,
      usuario_id: safeUsuarioId,
      categoria_id: categoriaId,
      monto,
      tipo,
      descripcion,
      ubicacion,
      fecha_registro: fechaRegistro,
      origen,
      ahorro_asignado: ahorroAsignado,
    };
  }

  async getById(
    id: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Transaction | null> {
    const safeId = assertNonEmptyString(id, 'id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const row = await this.db.getFirstAsync<TransactionRow>(
      `SELECT id, usuario_id, categoria_id, monto, tipo, descripcion,
              ubicacion, fecha_registro, origen, ahorro_asignado
       FROM transacciones
       WHERE id = ? AND usuario_id = ?`,
      [safeId, safeUsuarioId],
    );
    return row ? mapRowToTransaction(row) : null;
  }

  async list(options: TransactionQueryOptions = {}): Promise<Transaction[]> {
    const { whereSql, params } = buildWhereClause(options);
    const queryParams = [...params];

    let limitSql = '';
    if (options.limit !== undefined || options.offset !== undefined) {
      const limitRaw = options.limit ?? MAX_LIMIT;
      if (typeof limitRaw !== 'number' || !Number.isFinite(limitRaw)) {
        throw new Error('El parámetro limit debe ser un número finito.');
      }
      const offsetRaw = options.offset ?? 0;
      if (typeof offsetRaw !== 'number' || !Number.isFinite(offsetRaw)) {
        throw new Error('El parámetro offset debe ser un número finito.');
      }
      const safeLimit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limitRaw)));
      const safeOffset = Math.max(0, Math.trunc(offsetRaw));
      limitSql = ' LIMIT ? OFFSET ?';
      queryParams.push(safeLimit, safeOffset);
    }

    const rows = await this.db.getAllAsync<TransactionRow>(
      `SELECT id, usuario_id, categoria_id, monto, tipo, descripcion,
              ubicacion, fecha_registro, origen, ahorro_asignado
       FROM transacciones
       ${whereSql}
       ORDER BY fecha_registro DESC, rowid DESC${limitSql}`,
      queryParams,
    );

    return rows.map(mapRowToTransaction);
  }

  async update(
    id: string,
    patch: UpdateTransactionInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Transaction | null> {
    assertPlainObject(patch, 'patch');
    const safeId = assertNonEmptyString(id, 'id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let updated: Transaction | null = null;

    await this.db.withTransactionAsync(async () => {
      const existing = await this.getById(safeId, safeUsuarioId);
      if (!existing) {
        return;
      }

      const nextTipo = patch.tipo ?? existing.tipo;
      if (nextTipo !== 'ingreso' && nextTipo !== 'gasto') {
        throw new Error('Tipo de transacción inválido.');
      }

      const nextMonto =
        patch.monto !== undefined ? normalizePositiveAmount(patch.monto) : existing.monto;
      const nextCategoriaId =
        patch.categoria_id !== undefined
          ? assertNonEmptyString(patch.categoria_id, 'categoria_id')
          : existing.categoria_id;
      await this.assertValidCategory(nextCategoriaId, nextTipo, safeUsuarioId);

      const nextOrigen = patch.origen ?? existing.origen;
      if (nextOrigen !== 'manual' && nextOrigen !== 'notificacion') {
        throw new Error('Origen de transacción inválido.');
      }

      const nextFecha =
        patch.fecha_registro !== undefined
          ? normalizeIsoTimestamp(patch.fecha_registro, false)
          : existing.fecha_registro;

      const nextDescripcion =
        patch.descripcion !== undefined
          ? normalizeOptionalText(patch.descripcion, 'descripcion', MAX_DESC_LENGTH) ??
            (nextTipo === 'ingreso' ? 'Ingreso' : 'Gasto')
          : existing.descripcion;

      const nextUbicacion =
        patch.ubicacion === undefined
          ? existing.ubicacion
          : normalizeOptionalText(patch.ubicacion, 'ubicacion', MAX_LOCATION_LENGTH);

      const hasExplicitAhorro = patch.ahorro_asignado !== undefined;
      const rawNextAhorro = hasExplicitAhorro ? patch.ahorro_asignado : existing.ahorro_asignado;
      const nextAhorro = normalizeSavingsAllocation(
        nextTipo,
        nextMonto,
        rawNextAhorro,
        hasExplicitAhorro,
      );

      const res = await this.db.runAsync(
        `UPDATE transacciones
         SET categoria_id = ?,
             monto = ?,
             tipo = ?,
             descripcion = ?,
             ubicacion = ?,
             fecha_registro = ?,
             origen = ?,
             ahorro_asignado = ?
         WHERE id = ? AND usuario_id = ?`,
        [
          nextCategoriaId,
          nextMonto,
          nextTipo,
          nextDescripcion,
          nextUbicacion ?? null,
          nextFecha,
          nextOrigen,
          nextAhorro ?? null,
          safeId,
          safeUsuarioId,
        ],
      );

      if (res.changes > 0) {
        updated = {
          id: safeId,
          usuario_id: safeUsuarioId,
          categoria_id: nextCategoriaId,
          monto: nextMonto,
          tipo: nextTipo,
          descripcion: nextDescripcion,
          ubicacion: nextUbicacion,
          fecha_registro: nextFecha,
          origen: nextOrigen,
          ahorro_asignado: nextAhorro,
        };
      }
    });

    return updated;
  }

  async remove(
    id: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<boolean> {
    const safeId = assertNonEmptyString(id, 'id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const result = await this.db.runAsync(
      'DELETE FROM transacciones WHERE id = ? AND usuario_id = ?',
      [safeId, safeUsuarioId],
    );
    return result.changes > 0;
  }

  async getTotals(options: TransactionQueryOptions = {}): Promise<TransactionTotals> {
    const { whereSql, params } = buildWhereClause(options);
    const row = await this.db.getFirstAsync<TotalsRow>(
      `SELECT
         COUNT(*) AS total_count,
         SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS total_ingresos,
         SUM(CASE WHEN tipo = 'gasto' THEN monto ELSE 0 END) AS total_gastos,
         SUM(CASE WHEN tipo = 'ingreso' THEN COALESCE(ahorro_asignado, 0) ELSE 0 END) AS total_ahorro
       FROM transacciones
       ${whereSql}`,
      params,
    );

    const totalIngresos = row?.total_ingresos ?? 0;
    const totalGastos = row?.total_gastos ?? 0;

    return {
      totalIngresos,
      totalGastos,
      balanceNeto: totalIngresos - totalGastos,
      totalAhorroAsignado: row?.total_ahorro ?? 0,
      count: row?.total_count ?? 0,
    };
  }
}

export function createTransactionService(db: IQashDatabase): ITransactionService {
  return new TransactionService(db);
}
