import * as ExpoCrypto from 'expo-crypto';
import { DEFAULT_USER_ID, type IQashDatabase, type SQLiteBindValue } from '../../database';
import type {
  AccountingSummary,
  Category,
  CategoryBreakdownItem,
  CurrencyCode,
  Loan,
  LoanDirection,
  LoanInterestMode,
  LoanPayment,
  LoanStatus,
  SavingsGoal,
  SavingsRuleMode,
  ThemeMode,
  Transaction,
  TransactionOrigin,
  TransactionType,
  UserProfile,
} from '../../types/models';
import type {
  CreateLoanInput,
  CreateSavingsGoalInput,
  RegisterLoanPaymentInput,
} from '../../types/services';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_ISO_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const MAX_SAFE_AMOUNT = 1_000_000_000_000;
const MAX_LOAN_TOTAL_AMOUNT = MAX_SAFE_AMOUNT * 2;
const MAX_INTEREST_RATE_PCT = 10_000;
const MAX_TEXT_LENGTH = 200;
const MAX_ID_LENGTH = 128;
const MAX_DATE_LENGTH = 64;

function generateEntityId(prefix: string): string {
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
  throw new Error('No hay generador criptográfico seguro (WebCrypto/expo-crypto) disponible para IDs.');
}

function assertObjectInput<T extends object>(value: unknown, name: string): asserts value is T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`El parámetro ${name} debe ser un objeto válido.`);
  }
}

function assertNonEmptyString(
  value: unknown,
  fieldName: string,
  maxLen: number = MAX_ID_LENGTH,
): string {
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

function normalizeOptionalText(
  value: unknown,
  fieldName: string,
  maxLen: number = MAX_TEXT_LENGTH,
): string | undefined {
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
  if (trimmed.length > maxLen) {
    throw new Error(`El campo ${fieldName} excede el máximo de ${maxLen} caracteres.`);
  }
  return trimmed;
}

function assertSafeSum(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`La sumatoria de ${label} excede la precisión segura de enteros.`);
  }
  return value;
}

function assertPositiveAmount(
  raw: unknown,
  fieldName: string = 'monto',
  maxAmount: number = MAX_SAFE_AMOUNT,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw new Error(`El campo ${fieldName} debe ser un entero finito válido.`);
  }
  if (raw <= 0) {
    throw new Error(`El campo ${fieldName} debe ser mayor a 0.`);
  }
  if (raw > maxAmount) {
    throw new Error(`El campo ${fieldName} supera el límite máximo permitido (${maxAmount}).`);
  }
  return raw;
}

function assertNonNegativeAmount(
  raw: unknown,
  fieldName: string,
  maxAmount: number = MAX_SAFE_AMOUNT,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw new Error(`El campo ${fieldName} debe ser un entero finito válido.`);
  }
  if (raw < 0) {
    throw new Error(`El campo ${fieldName} no puede ser negativo.`);
  }
  if (raw > maxAmount) {
    throw new Error(`El campo ${fieldName} supera el límite máximo permitido (${maxAmount}).`);
  }
  return raw === 0 ? 0 : raw;
}

function parseStrictCalendarDate(raw: string): string {
  const match = DATE_ONLY_RE.exec(raw);
  if (!match) {
    throw new Error('Fecha inválida: se esperaba formato YYYY-MM-DD.');
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (year < 1970 || year > 9999) {
    throw new Error('Año de fecha fuera del rango permitido (1970-9999).');
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error('Fecha de calendario inválida.');
  }
  return raw;
}

function parseStrictIsoTimestamp(raw: unknown, fieldName: string): string {
  const trimmed = assertNonEmptyString(raw, fieldName, MAX_DATE_LENGTH);
  if (DATE_ONLY_RE.test(trimmed)) {
    return `${parseStrictCalendarDate(trimmed)}T00:00:00.000Z`;
  }
  if (!STRICT_ISO_RE.test(trimmed)) {
    throw new Error(
      `El campo ${fieldName} debe estar en formato ISO-8601 estricto con zona horaria.`,
    );
  }
  parseStrictCalendarDate(trimmed.slice(0, 10));
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`El campo ${fieldName} contiene una fecha inválida.`);
  }
  const utcYear = parsed.getUTCFullYear();
  if (utcYear < 1970 || utcYear > 9999) {
    throw new Error(`El año UTC de ${fieldName} está fuera del rango permitido (1970-9999).`);
  }
  return parsed.toISOString();
}

function normalizeTimestampOrDateBoundary(raw: string, boundary: 'start' | 'end'): string {
  const trimmed = assertNonEmptyString(raw, 'fecha', MAX_DATE_LENGTH);
  if (DATE_ONLY_RE.test(trimmed)) {
    const valid = parseStrictCalendarDate(trimmed);
    return boundary === 'start' ? `${valid}T00:00:00.000Z` : `${valid}T23:59:59.999Z`;
  }
  return parseStrictIsoTimestamp(trimmed, 'fecha');
}

function normalizeOptionalCalendarDate(raw: unknown, fieldName: string): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new Error(`El campo ${fieldName} debe ser texto válido.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > MAX_DATE_LENGTH) {
    throw new Error(`El campo ${fieldName} excede la longitud máxima permitida.`);
  }
  return parseStrictCalendarDate(trimmed);
}

function normalizeOptionalIsoTimestamp(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return new Date().toISOString();
  }
  return parseStrictIsoTimestamp(raw, 'fecha');
}

export type IncomeSavingsRule =
  | { mode: 'default' }
  | { mode: 'porcentaje'; porcentaje: number }
  | { mode: 'monto_fijo'; monto_fijo: number };

export interface SavingsSplitCalculation {
  montoTotal: number;
  ahorroAsignado: number;
  disponibleNeto: number;
  porcentajeAplicado: number;
}

export interface RecordIncomeInput {
  categoria_id: string;
  monto: number;
  descripcion: string;
  ubicacion?: string;
  fecha_registro?: string;
  origen?: TransactionOrigin;
  regla_ahorro?: IncomeSavingsRule;
}

export interface DetailedAccountingSummary extends AccountingSummary {
  ahorro_desde_ingresos: number;
  traslados_adicionales_metas: number;
  total_en_metas: number;
  reserva_ahorro_libre: number;
  prestamos_neto_caja: number;
}

export interface PeriodMetrics {
  total_ingresos: number;
  total_gastos: number;
  ahorro_asignado: number;
  flujo_neto: number;
}

export interface LoanFilters {
  usuario_id?: string;
  tipo?: LoanDirection | 'todos';
  estado?: LoanStatus | 'todos';
}

export interface LoanPaymentResult {
  loan: Loan;
  payment: LoanPayment;
  summary: AccountingSummary;
}

export interface SavingsDefaultConfig {
  porcentaje_ahorro_default: number;
  modo_ahorro_default?: SavingsRuleMode;
  monto_ahorro_default?: number;
}

export interface UpdateDefaultSavingsRuleInput {
  modo_ahorro_default: SavingsRuleMode;
  porcentaje_ahorro_default?: number;
  monto_ahorro_default?: number;
}

export interface GoalContributionResult {
  goal: SavingsGoal;
  summary: AccountingSummary;
}

/**
 * Contrato de servicio contable listo para inyección directa en QashProvider / UI.
 */
export interface IQashAccountingService {
  getUserProfile(usuarioId?: string): Promise<UserProfile | null>;
  updateDefaultSavingsRule(
    input: UpdateDefaultSavingsRuleInput,
    usuarioId?: string,
  ): Promise<UserProfile>;
  getSummary(usuarioId?: string): Promise<AccountingSummary>;
  getDetailedSummary(usuarioId?: string): Promise<DetailedAccountingSummary>;
  getPeriodMetrics(
    usuarioId?: string,
    range?: { desde?: string; hasta?: string },
  ): Promise<PeriodMetrics>;
  recordIncomeWithSavings(
    input: RecordIncomeInput,
    usuarioId?: string,
  ): Promise<{ transaction: Transaction; split: SavingsSplitCalculation; summary: AccountingSummary }>;
  getExpenseCategoryBreakdown(
    usuarioId?: string,
    range?: { desde?: string; hasta?: string },
  ): Promise<CategoryBreakdownItem[]>;
  createLoan(input: CreateLoanInput, usuarioId?: string): Promise<Loan>;
  getLoanById(loanId: string, usuarioId?: string): Promise<Loan | null>;
  listLoans(filters?: LoanFilters): Promise<Loan[]>;
  listPaymentsForLoan(loanId: string, usuarioId?: string): Promise<LoanPayment[]>;
  registerLoanPayment(input: RegisterLoanPaymentInput, usuarioId?: string): Promise<LoanPaymentResult>;
  settleLoan(loanId: string, nota?: string, usuarioId?: string): Promise<LoanPaymentResult>;
  createSavingsGoal(input: CreateSavingsGoalInput, usuarioId?: string): Promise<SavingsGoal>;
  listSavingsGoals(usuarioId?: string): Promise<SavingsGoal[]>;
  contributeToGoal(goalId: string, amount: number, usuarioId?: string): Promise<GoalContributionResult>;
  deleteSavingsGoal(goalId: string, usuarioId?: string): Promise<boolean>;
}

interface UserProfileRow {
  id: string;
  nombre: string;
  email: string;
  moneda: CurrencyCode;
  tema: ThemeMode;
  porcentaje_ahorro_default: number;
  modo_ahorro_default: SavingsRuleMode | null;
  monto_ahorro_default: number | null;
  pin_habilitado: number;
  biometria_habilitada: number;
  notificaciones_habilitadas: number;
}

interface LoanRow {
  id: string;
  usuario_id: string;
  tipo: LoanDirection;
  contacto_nombre: string;
  monto_inicial: number;
  modo_interes: LoanInterestMode;
  tasa_o_valor_interes: number;
  total_a_pagar: number;
  saldo_pendiente: number;
  estado: LoanStatus;
  fecha_creacion: string;
  fecha_pactada: string | null;
  observaciones: string | null;
}

interface LoanPaymentRow {
  id: string;
  prestamo_id: string;
  monto_abonado: number;
  fecha_abono: string;
  nota: string | null;
}

interface SavingsGoalRow {
  id: string;
  usuario_id: string;
  titulo: string;
  monto_objetivo: number;
  monto_actual: number;
  monto_desde_disponible: number;
  fecha_limite: string | null;
  icono: string;
  color: string;
}

interface TxSummaryRow {
  total_ingresos: number | null;
  total_gastos: number | null;
  ahorro_desde_ingresos: number | null;
}

interface LoanCashRow {
  tipo: LoanDirection;
  monto_inicial: number;
  saldo_pendiente: number;
  estado: LoanStatus;
  total_abonado: number | null;
}

interface GoalsSummaryRow {
  total_metas: number | null;
  total_desde_disponible: number | null;
}

interface CategoryTotalsRow {
  id: string;
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
  total: number;
}

function mapLoanRow(row: LoanRow): Loan {
  return {
    id: row.id,
    usuario_id: row.usuario_id,
    tipo: row.tipo,
    contacto_nombre: row.contacto_nombre,
    monto_inicial: row.monto_inicial,
    modo_interes: row.modo_interes,
    tasa_o_valor_interes: row.tasa_o_valor_interes,
    total_a_pagar: row.total_a_pagar,
    saldo_pendiente: row.saldo_pendiente,
    estado: row.estado,
    fecha_creacion: row.fecha_creacion,
    fecha_pactada: row.fecha_pactada ?? undefined,
    observaciones: row.observaciones ?? undefined,
  };
}

function mapLoanPaymentRow(row: LoanPaymentRow): LoanPayment {
  return {
    id: row.id,
    prestamo_id: row.prestamo_id,
    monto_abonado: row.monto_abonado,
    fecha_abono: row.fecha_abono,
    nota: row.nota ?? undefined,
  };
}

function mapSavingsGoalRow(row: SavingsGoalRow): SavingsGoal {
  return {
    id: row.id,
    usuario_id: row.usuario_id,
    titulo: row.titulo,
    monto_objetivo: row.monto_objetivo,
    monto_actual: row.monto_actual,
    fecha_limite: row.fecha_limite ?? undefined,
    icono: row.icono,
    color: row.color,
  };
}

function mapUserProfileRow(row: UserProfileRow): UserProfile {
  return {
    id: row.id,
    nombre: row.nombre,
    email: row.email,
    moneda: row.moneda,
    tema: row.tema,
    porcentaje_ahorro_default: row.porcentaje_ahorro_default,
    modo_ahorro_default: row.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje',
    monto_ahorro_default: row.monto_ahorro_default ?? 0,
    pin_habilitado: Boolean(row.pin_habilitado),
    biometria_habilitada: Boolean(row.biometria_habilitada),
    notificaciones_habilitadas: Boolean(row.notificaciones_habilitadas),
  };
}

function distributePercentagesSumTo100(rows: CategoryTotalsRow[], grandTotal: number): number[] {
  if (rows.length === 0 || grandTotal <= 0) {
    return rows.map(() => 0);
  }
  const shares = rows.map((row, index) => {
    const exact = (row.total / grandTotal) * 100;
    const base = Math.floor(exact);
    return { index, base, remainder: exact - base, total: row.total };
  });
  let remaining = 100 - shares.reduce((acc, s) => acc + s.base, 0);
  const byPriority = [...shares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    if (b.total !== a.total) return b.total - a.total;
    return a.index - b.index;
  });
  for (let i = 0; i < byPriority.length && remaining > 0; i += 1) {
    byPriority[i].base += 1;
    remaining -= 1;
  }
  return shares.map((s) => s.base);
}

function stripInternalSummary(full: DetailedAccountingSummary): AccountingSummary {
  return {
    saldo_disponible: full.saldo_disponible,
    saldo_ahorro: full.saldo_ahorro,
    total_ingresos: full.total_ingresos,
    total_gastos: full.total_gastos,
    total_por_cobrar: full.total_por_cobrar,
    total_por_pagar: full.total_por_pagar,
  };
}

/**
 * Calcula el total acordado de un préstamo validando modo de interés y cotas seguras.
 */
export function computeLoanTotalWithInterest(
  montoInicial: number,
  modoInteres: LoanInterestMode,
  tasaOValor: number = 0,
): { montoInicial: number; tasaOValor: number; totalAPagar: number } {
  const principal = assertPositiveAmount(montoInicial, 'monto_inicial');

  if (typeof tasaOValor !== 'number' || !Number.isFinite(tasaOValor) || tasaOValor < 0) {
    throw new Error('El valor o tasa de interés debe ser un número finito mayor o igual a 0.');
  }

  if (modoInteres === 'ninguno') {
    if (tasaOValor !== 0) {
      throw new Error(
        "No se puede especificar una tasa o monto de interés mayor a 0 cuando el modo es 'ninguno'.",
      );
    }
    return { montoInicial: principal, tasaOValor: 0, totalAPagar: principal };
  }

  if (modoInteres === 'porcentaje') {
    if (tasaOValor > MAX_INTEREST_RATE_PCT) {
      throw new Error(`La tasa de interés no puede superar ${MAX_INTEREST_RATE_PCT}%.`);
    }
    const normalizedRate = tasaOValor === 0 ? 0 : tasaOValor;
    const interest = Math.round((principal * normalizedRate) / 100);
    const total = principal + interest;
    if (!Number.isSafeInteger(total) || total > MAX_LOAN_TOTAL_AMOUNT) {
      throw new Error('El total calculado del préstamo supera el límite seguro.');
    }
    return { montoInicial: principal, tasaOValor: normalizedRate, totalAPagar: total };
  }

  if (modoInteres === 'fijo') {
    const fixedInterest = assertNonNegativeAmount(tasaOValor, 'tasa_o_valor_interes');
    const total = principal + fixedInterest;
    if (!Number.isSafeInteger(total) || total > MAX_LOAN_TOTAL_AMOUNT) {
      throw new Error('El total calculado del préstamo supera el límite seguro.');
    }
    return { montoInicial: principal, tasaOValor: fixedInterest, totalAPagar: total };
  }

  throw new Error('Modo de interés inválido.');
}

/**
 * Calcula la distribución de un ingreso hacia ahorro (porcentaje o monto fijo)
 * garantizando validación estricta de modo y cotas seguras.
 */
export function calculateIncomeSavingsSplit(
  monto: number,
  rule: IncomeSavingsRule,
  defaultConfig: number | SavingsDefaultConfig = 20,
): SavingsSplitCalculation {
  const safeMonto = assertPositiveAmount(monto, 'monto');
  assertObjectInput<IncomeSavingsRule>(rule, 'regla_ahorro');

  let ahorroAsignado = 0;

  if (rule.mode === 'monto_fijo') {
    const fijo = assertNonNegativeAmount(rule.monto_fijo, 'monto_fijo');
    if (fijo > safeMonto) {
      throw new Error('El monto fijo de ahorro no puede superar el valor del ingreso.');
    }
    ahorroAsignado = fijo;
  } else if (rule.mode === 'porcentaje') {
    if (
      typeof rule.porcentaje !== 'number' ||
      !Number.isFinite(rule.porcentaje) ||
      rule.porcentaje < 0 ||
      rule.porcentaje > 100
    ) {
      throw new Error('El porcentaje de ahorro debe estar entre 0 y 100.');
    }
    ahorroAsignado = Math.min(
      safeMonto,
      Math.max(0, Math.round((safeMonto * rule.porcentaje) / 100)),
    );
  } else if (rule.mode === 'default') {
    if (typeof defaultConfig !== 'number') {
      assertObjectInput<SavingsDefaultConfig>(defaultConfig, 'defaultConfig');
    }
    const resolvedConfig: SavingsDefaultConfig =
      typeof defaultConfig === 'number'
        ? { porcentaje_ahorro_default: defaultConfig, modo_ahorro_default: 'porcentaje', monto_ahorro_default: 0 }
        : defaultConfig;

    if (resolvedConfig.modo_ahorro_default === 'fijo') {
      const defaultFixed = assertNonNegativeAmount(
        resolvedConfig.monto_ahorro_default ?? 0,
        'monto_ahorro_default',
      );
      ahorroAsignado = Math.min(safeMonto, defaultFixed);
    } else if (
      resolvedConfig.modo_ahorro_default === undefined ||
      resolvedConfig.modo_ahorro_default === 'porcentaje'
    ) {
      const defaultPercent = resolvedConfig.porcentaje_ahorro_default;
      if (
        typeof defaultPercent !== 'number' ||
        !Number.isFinite(defaultPercent) ||
        defaultPercent < 0 ||
        defaultPercent > 100
      ) {
        throw new Error('El porcentaje por defecto de ahorro debe estar entre 0 y 100.');
      }
      ahorroAsignado = Math.min(
        safeMonto,
        Math.max(0, Math.round((safeMonto * defaultPercent) / 100)),
      );
    } else {
      throw new Error('Modo por defecto de ahorro inválido.');
    }
  } else {
    throw new Error('Modo de regla de ahorro inválido.');
  }

  const disponibleNeto = safeMonto - ahorroAsignado;
  const porcentajeAplicado = Math.round((ahorroAsignado / safeMonto) * 100);

  return {
    montoTotal: safeMonto,
    ahorroAsignado,
    disponibleNeto,
    porcentajeAplicado,
  };
}

export class AccountingService implements IQashAccountingService {
  constructor(private readonly db: IQashDatabase) {}

  private async assertUserExists(usuarioId: string): Promise<UserProfile> {
    const user = await this.db.getFirstAsync<UserProfileRow>(
      `SELECT id, nombre, email, moneda, tema, porcentaje_ahorro_default,
              modo_ahorro_default, monto_ahorro_default,
              pin_habilitado, biometria_habilitada, notificaciones_habilitadas
       FROM usuarios
       WHERE id = ?`,
      [usuarioId],
    );
    if (!user) {
      throw new Error('El usuario indicado no existe.');
    }
    return mapUserProfileRow(user);
  }

  async getUserProfile(usuarioId: string = DEFAULT_USER_ID): Promise<UserProfile | null> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let profile: UserProfile | null = null;
    await this.db.withTransactionAsync(async () => {
      const row = await this.db.getFirstAsync<UserProfileRow>(
        `SELECT id, nombre, email, moneda, tema, porcentaje_ahorro_default,
                modo_ahorro_default, monto_ahorro_default,
                pin_habilitado, biometria_habilitada, notificaciones_habilitadas
         FROM usuarios
         WHERE id = ?`,
        [safeUsuarioId],
      );
      profile = row ? mapUserProfileRow(row) : null;
    });
    return profile;
  }

  async updateDefaultSavingsRule(
    input: UpdateDefaultSavingsRuleInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<UserProfile> {
    assertObjectInput<UpdateDefaultSavingsRuleInput>(input, 'input');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    if (input.modo_ahorro_default !== 'porcentaje' && input.modo_ahorro_default !== 'fijo') {
      throw new Error('El modo de regla de ahorro por defecto debe ser porcentaje o fijo.');
    }

    let nextPorcentaje: number | undefined;
    let nextMontoFijo: number | undefined;

    if (input.modo_ahorro_default === 'porcentaje') {
      if (
        typeof input.porcentaje_ahorro_default !== 'number' ||
        !Number.isFinite(input.porcentaje_ahorro_default) ||
        !Number.isInteger(input.porcentaje_ahorro_default) ||
        input.porcentaje_ahorro_default < 0 ||
        input.porcentaje_ahorro_default > 100
      ) {
        throw new Error('El porcentaje por defecto debe ser un entero entre 0 y 100.');
      }
      nextPorcentaje = input.porcentaje_ahorro_default === 0 ? 0 : input.porcentaje_ahorro_default;
    } else {
      nextMontoFijo = assertPositiveAmount(input.monto_ahorro_default, 'monto_ahorro_default');
    }

    let updated!: UserProfile;
    await this.db.withTransactionAsync(async () => {
      const existing = await this.assertUserExists(safeUsuarioId);
      const pctToStore = nextPorcentaje ?? existing.porcentaje_ahorro_default;
      const fijoToStore = nextMontoFijo ?? existing.monto_ahorro_default ?? 0;
      const nowIso = new Date().toISOString();

      await this.db.runAsync(
        `UPDATE usuarios
         SET modo_ahorro_default = ?,
             porcentaje_ahorro_default = ?,
             monto_ahorro_default = ?,
             updated_at = ?
         WHERE id = ?`,
        [input.modo_ahorro_default, pctToStore, fijoToStore, nowIso, safeUsuarioId],
      );

      updated = await this.assertUserExists(safeUsuarioId);
    });

    return updated;
  }

  private async computeSummaryInternal(usuarioId: string): Promise<DetailedAccountingSummary> {
    const txTotals = await this.db.getFirstAsync<TxSummaryRow>(
      `SELECT
         SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS total_ingresos,
         SUM(CASE WHEN tipo = 'gasto' THEN monto ELSE 0 END) AS total_gastos,
         SUM(CASE WHEN tipo = 'ingreso' THEN COALESCE(ahorro_asignado, 0) ELSE 0 END) AS ahorro_desde_ingresos
       FROM transacciones
       WHERE usuario_id = ?`,
      [usuarioId],
    );

    const loanRows = await this.db.getAllAsync<LoanCashRow>(
      `SELECT
         p.tipo,
         p.monto_inicial,
         p.saldo_pendiente,
         p.estado,
         COALESCE(SUM(a.monto_abonado), 0) AS total_abonado
       FROM prestamos p
       LEFT JOIN abonos a ON a.prestamo_id = p.id
       WHERE p.usuario_id = ?
       GROUP BY p.id`,
      [usuarioId],
    );

    const goalRow = await this.db.getFirstAsync<GoalsSummaryRow>(
      `SELECT
         SUM(monto_actual) AS total_metas,
         SUM(monto_desde_disponible) AS total_desde_disponible
       FROM metas_ahorro
       WHERE usuario_id = ?`,
      [usuarioId],
    );

    const total_ingresos = assertSafeSum(txTotals?.total_ingresos ?? 0, 'total_ingresos');
    const total_gastos = assertSafeSum(txTotals?.total_gastos ?? 0, 'total_gastos');
    const ahorro_desde_ingresos = assertSafeSum(
      txTotals?.ahorro_desde_ingresos ?? 0,
      'ahorro_desde_ingresos',
    );

    let prestamos_neto_caja = 0;
    let total_por_cobrar = 0;
    let total_por_pagar = 0;

    for (const loan of loanRows) {
      const paid = assertSafeSum(loan.total_abonado ?? 0, 'abonos_prestamo');
      if (loan.tipo === 'por_cobrar') {
        // Regla contable crítica: el dinero prestado sale de caja y solo regresa al recibir abonos.
        prestamos_neto_caja = assertSafeSum(
          prestamos_neto_caja - loan.monto_inicial + paid,
          'prestamos_neto_caja',
        );
        if (loan.estado !== 'saldado') {
          total_por_cobrar = assertSafeSum(
            total_por_cobrar + loan.saldo_pendiente,
            'total_por_cobrar',
          );
        }
      } else {
        // Deuda recibida suma al efectivo disponible y disminuye conforme se paga.
        prestamos_neto_caja = assertSafeSum(
          prestamos_neto_caja + loan.monto_inicial - paid,
          'prestamos_neto_caja',
        );
        if (loan.estado !== 'saldado') {
          total_por_pagar = assertSafeSum(
            total_por_pagar + loan.saldo_pendiente,
            'total_por_pagar',
          );
        }
      }
    }

    const total_en_metas = assertSafeSum(goalRow?.total_metas ?? 0, 'total_en_metas');
    const traslados_adicionales_metas = assertSafeSum(
      goalRow?.total_desde_disponible ?? 0,
      'traslados_adicionales_metas',
    );

    const asignadoDesdeReserva = total_en_metas - traslados_adicionales_metas;
    const reserva_ahorro_libre = Math.max(0, ahorro_desde_ingresos - asignadoDesdeReserva);

    const saldo_ahorro = assertSafeSum(
      ahorro_desde_ingresos + traslados_adicionales_metas,
      'saldo_ahorro',
    );
    const saldo_disponible = assertSafeSum(
      total_ingresos -
        ahorro_desde_ingresos -
        total_gastos +
        prestamos_neto_caja -
        traslados_adicionales_metas,
      'saldo_disponible',
    );

    return {
      saldo_disponible,
      saldo_ahorro,
      total_ingresos,
      total_gastos,
      total_por_cobrar,
      total_por_pagar,
      ahorro_desde_ingresos,
      traslados_adicionales_metas,
      total_en_metas,
      reserva_ahorro_libre,
      prestamos_neto_caja,
    };
  }

  /**
   * Calcula de forma atómica el resumen financiero en tiempo real desde SQLite.
   */
  async getSummary(usuarioId: string = DEFAULT_USER_ID): Promise<AccountingSummary> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let summary!: AccountingSummary;
    await this.db.withTransactionAsync(async () => {
      summary = stripInternalSummary(await this.computeSummaryInternal(safeUsuarioId));
    });
    return summary;
  }

  /**
   * Obtiene de forma atómica el desglose detallado de ahorro y caja de préstamos.
   */
  async getDetailedSummary(
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<DetailedAccountingSummary> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let full!: DetailedAccountingSummary;
    await this.db.withTransactionAsync(async () => {
      full = await this.computeSummaryInternal(safeUsuarioId);
    });
    return full;
  }

  /**
   * Calcula métricas de ingresos, gastos y ahorro asignado para un periodo opcional.
   */
  async getPeriodMetrics(
    usuarioId: string = DEFAULT_USER_ID,
    range?: { desde?: string; hasta?: string },
  ): Promise<PeriodMetrics> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    if (range !== undefined) {
      assertObjectInput(range, 'range');
    }

    const conditions = ['usuario_id = ?'];
    const params: SQLiteBindValue[] = [safeUsuarioId];

    if (range?.desde !== undefined) {
      conditions.push('fecha_registro >= ?');
      params.push(normalizeTimestampOrDateBoundary(range.desde, 'start'));
    }
    if (range?.hasta !== undefined) {
      conditions.push('fecha_registro <= ?');
      params.push(normalizeTimestampOrDateBoundary(range.hasta, 'end'));
    }

    let metrics!: PeriodMetrics;
    await this.db.withTransactionAsync(async () => {
      const row = await this.db.getFirstAsync<TxSummaryRow>(
        `SELECT
           SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS total_ingresos,
           SUM(CASE WHEN tipo = 'gasto' THEN monto ELSE 0 END) AS total_gastos,
           SUM(CASE WHEN tipo = 'ingreso' THEN COALESCE(ahorro_asignado, 0) ELSE 0 END) AS ahorro_desde_ingresos
         FROM transacciones
         WHERE ${conditions.join(' AND ')}`,
        params,
      );

      const total_ingresos = assertSafeSum(row?.total_ingresos ?? 0, 'total_ingresos');
      const total_gastos = assertSafeSum(row?.total_gastos ?? 0, 'total_gastos');
      const ahorro_asignado = assertSafeSum(row?.ahorro_desde_ingresos ?? 0, 'ahorro_asignado');

      metrics = {
        total_ingresos,
        total_gastos,
        ahorro_asignado,
        flujo_neto: assertSafeSum(total_ingresos - ahorro_asignado - total_gastos, 'flujo_neto'),
      };
    });

    return metrics;
  }

  /**
   * Registra un ingreso y aplica atómicamente la regla automática de ahorro en una transacción.
   */
  async recordIncomeWithSavings(
    input: RecordIncomeInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<{ transaction: Transaction; split: SavingsSplitCalculation; summary: AccountingSummary }> {
    assertObjectInput<RecordIncomeInput>(input, 'input');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const categoriaId = assertNonEmptyString(input.categoria_id, 'categoria_id');
    const monto = assertPositiveAmount(input.monto, 'monto');
    const descripcion =
      normalizeOptionalText(input.descripcion, 'descripcion', 240) ?? 'Ingreso';
    const ubicacion = normalizeOptionalText(input.ubicacion, 'ubicacion', 120);
    const fechaRegistro = normalizeOptionalIsoTimestamp(input.fecha_registro);
    const origen: TransactionOrigin = input.origen ?? 'manual';
    if (origen !== 'manual' && origen !== 'notificacion') {
      throw new Error('Origen de transacción inválido.');
    }

    const rule: IncomeSavingsRule = input.regla_ahorro ?? { mode: 'default' };
    if (rule.mode !== 'default') {
      calculateIncomeSavingsSplit(monto, rule, 0);
    }

    let result!: {
      transaction: Transaction;
      split: SavingsSplitCalculation;
      summary: AccountingSummary;
    };

    await this.db.withTransactionAsync(async () => {
      const user = await this.assertUserExists(safeUsuarioId);
      const cat = await this.db.getFirstAsync<{ id: string; tipo: TransactionType }>(
        'SELECT id, tipo FROM categorias WHERE id = ?',
        [categoriaId],
      );
      if (!cat) {
        throw new Error('La categoría indicada no existe.');
      }
      if (cat.tipo !== 'ingreso') {
        throw new Error('La categoría debe ser de tipo ingreso.');
      }

      const split = calculateIncomeSavingsSplit(monto, rule, {
        porcentaje_ahorro_default: user.porcentaje_ahorro_default,
        modo_ahorro_default: user.modo_ahorro_default,
        monto_ahorro_default: user.monto_ahorro_default,
      });
      const id = generateEntityId('tx');

      await this.db.runAsync(
        `INSERT INTO transacciones (
          id, usuario_id, categoria_id, monto, tipo, descripcion,
          ubicacion, fecha_registro, origen, ahorro_asignado
        ) VALUES (?, ?, ?, ?, 'ingreso', ?, ?, ?, ?, ?)`,
        [
          id,
          safeUsuarioId,
          categoriaId,
          split.montoTotal,
          descripcion,
          ubicacion ?? null,
          fechaRegistro,
          origen,
          split.ahorroAsignado,
        ],
      );

      const summary = stripInternalSummary(await this.computeSummaryInternal(safeUsuarioId));
      result = {
        transaction: {
          id,
          usuario_id: safeUsuarioId,
          categoria_id: categoriaId,
          monto: split.montoTotal,
          tipo: 'ingreso',
          descripcion,
          ubicacion,
          fecha_registro: fechaRegistro,
          origen,
          ahorro_asignado: split.ahorroAsignado,
        },
        split,
        summary,
      };
    });

    return result;
  }

  /**
   * Calcula el desglose porcentual de gastos por categoría desde SQLite de forma atómica.
   */
  async getExpenseCategoryBreakdown(
    usuarioId: string = DEFAULT_USER_ID,
    range?: { desde?: string; hasta?: string },
  ): Promise<CategoryBreakdownItem[]> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    if (range !== undefined) {
      assertObjectInput(range, 'range');
    }

    const conditions = ['t.usuario_id = ?', "t.tipo = 'gasto'"];
    const params: SQLiteBindValue[] = [safeUsuarioId];

    if (range?.desde !== undefined) {
      conditions.push('t.fecha_registro >= ?');
      params.push(normalizeTimestampOrDateBoundary(range.desde, 'start'));
    }
    if (range?.hasta !== undefined) {
      conditions.push('t.fecha_registro <= ?');
      params.push(normalizeTimestampOrDateBoundary(range.hasta, 'end'));
    }

    let items: CategoryBreakdownItem[] = [];
    await this.db.withTransactionAsync(async () => {
      const rows = await this.db.getAllAsync<CategoryTotalsRow>(
        `SELECT
           c.id,
           c.nombre,
           c.tipo,
           c.icono,
           c.color,
           SUM(t.monto) AS total
         FROM transacciones t
         INNER JOIN categorias c ON c.id = t.categoria_id
         WHERE ${conditions.join(' AND ')}
         GROUP BY c.id
         ORDER BY total DESC`,
        params,
      );

      const grandTotal = rows.reduce(
        (sum, r) => assertSafeSum(sum + r.total, 'total_gastos_categoria'),
        0,
      );
      if (grandTotal <= 0) {
        items = [];
        return;
      }

      const percentages = distributePercentagesSumTo100(rows, grandTotal);
      items = rows.map((row, idx) => {
        const categoria: Category = {
          id: row.id,
          nombre: row.nombre,
          tipo: row.tipo,
          icono: row.icono,
          color: row.color,
        };
        return {
          categoria,
          total: row.total,
          porcentaje: percentages[idx],
        };
      });
    });

    return items;
  }

  async createLoan(
    input: CreateLoanInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Loan> {
    assertObjectInput<CreateLoanInput>(input, 'input');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    if (input.tipo !== 'por_cobrar' && input.tipo !== 'por_pagar') {
      throw new Error('Tipo de préstamo inválido.');
    }
    const contacto = assertNonEmptyString(input.contacto_nombre, 'contacto_nombre', 120);
    const { montoInicial, tasaOValor, totalAPagar } = computeLoanTotalWithInterest(
      input.monto_inicial,
      input.modo_interes,
      input.tasa_o_valor_interes ?? 0,
    );

    const fechaCreacion = new Date().toISOString();
    const fechaPactada = normalizeOptionalCalendarDate(input.fecha_pactada, 'fecha_pactada');
    const observaciones = normalizeOptionalText(input.observaciones, 'observaciones', MAX_TEXT_LENGTH);
    const id = generateEntityId('loan');

    await this.db.withTransactionAsync(async () => {
      await this.assertUserExists(safeUsuarioId);
      await this.db.runAsync(
        `INSERT INTO prestamos (
          id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes,
          tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado,
          fecha_creacion, fecha_pactada, observaciones
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?)`,
        [
          id,
          safeUsuarioId,
          input.tipo,
          contacto,
          montoInicial,
          input.modo_interes,
          tasaOValor,
          totalAPagar,
          totalAPagar,
          fechaCreacion,
          fechaPactada ?? null,
          observaciones ?? null,
        ],
      );
    });

    return {
      id,
      usuario_id: safeUsuarioId,
      tipo: input.tipo,
      contacto_nombre: contacto,
      monto_inicial: montoInicial,
      modo_interes: input.modo_interes,
      tasa_o_valor_interes: tasaOValor,
      total_a_pagar: totalAPagar,
      saldo_pendiente: totalAPagar,
      estado: 'pendiente',
      fecha_creacion: fechaCreacion,
      fecha_pactada: fechaPactada,
      observaciones,
    };
  }

  private async getLoanByIdInternal(loanId: string, usuarioId: string): Promise<Loan | null> {
    const row = await this.db.getFirstAsync<LoanRow>(
      `SELECT id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes,
              tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado,
              fecha_creacion, fecha_pactada, observaciones
       FROM prestamos
       WHERE id = ? AND usuario_id = ?`,
      [loanId, usuarioId],
    );
    return row ? mapLoanRow(row) : null;
  }

  async getLoanById(
    loanId: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Loan | null> {
    const safeId = assertNonEmptyString(loanId, 'prestamo_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let loan: Loan | null = null;
    await this.db.withTransactionAsync(async () => {
      loan = await this.getLoanByIdInternal(safeId, safeUsuarioId);
    });
    return loan;
  }

  async listLoans(filters: LoanFilters = {}): Promise<Loan[]> {
    assertObjectInput<LoanFilters>(filters, 'filters');
    const safeUsuarioId =
      filters.usuario_id === undefined
        ? DEFAULT_USER_ID
        : assertNonEmptyString(filters.usuario_id, 'usuario_id');

    const conditions: string[] = ['usuario_id = ?'];
    const params: SQLiteBindValue[] = [safeUsuarioId];

    if (filters.tipo !== undefined && filters.tipo !== 'todos') {
      if (filters.tipo !== 'por_cobrar' && filters.tipo !== 'por_pagar') {
        throw new Error('Filtro de tipo de préstamo inválido.');
      }
      conditions.push('tipo = ?');
      params.push(filters.tipo);
    }

    if (filters.estado !== undefined && filters.estado !== 'todos') {
      if (
        filters.estado !== 'pendiente' &&
        filters.estado !== 'abonado' &&
        filters.estado !== 'saldado'
      ) {
        throw new Error('Filtro de estado de préstamo inválido.');
      }
      conditions.push('estado = ?');
      params.push(filters.estado);
    }

    let loans: Loan[] = [];
    await this.db.withTransactionAsync(async () => {
      const rows = await this.db.getAllAsync<LoanRow>(
        `SELECT id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes,
                tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado,
                fecha_creacion, fecha_pactada, observaciones
         FROM prestamos
         WHERE ${conditions.join(' AND ')}
         ORDER BY fecha_creacion DESC, rowid DESC`,
        params,
      );
      loans = rows.map(mapLoanRow);
    });

    return loans;
  }

  async listPaymentsForLoan(
    loanId: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<LoanPayment[]> {
    const safeLoanId = assertNonEmptyString(loanId, 'prestamo_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');

    let payments: LoanPayment[] = [];
    await this.db.withTransactionAsync(async () => {
      const rows = await this.db.getAllAsync<LoanPaymentRow>(
        `SELECT a.id, a.prestamo_id, a.monto_abonado, a.fecha_abono, a.nota
         FROM abonos a
         INNER JOIN prestamos p ON p.id = a.prestamo_id
         WHERE a.prestamo_id = ? AND p.usuario_id = ?
         ORDER BY a.fecha_abono DESC, a.rowid DESC`,
        [safeLoanId, safeUsuarioId],
      );
      payments = rows.map(mapLoanPaymentRow);
    });

    return payments;
  }

  async registerLoanPayment(
    input: RegisterLoanPaymentInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<LoanPaymentResult> {
    assertObjectInput<RegisterLoanPaymentInput>(input, 'input');
    const safeLoanId = assertNonEmptyString(input.prestamo_id, 'prestamo_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const amount = assertPositiveAmount(
      input.monto_abonado,
      'monto_abonado',
      MAX_LOAN_TOTAL_AMOUNT,
    );
    const fechaAbono = normalizeOptionalIsoTimestamp(input.fecha_abono);
    const nota = normalizeOptionalText(input.nota, 'nota', MAX_TEXT_LENGTH);

    let result!: LoanPaymentResult;

    await this.db.withTransactionAsync(async () => {
      const currentLoan = await this.getLoanByIdInternal(safeLoanId, safeUsuarioId);
      if (!currentLoan) {
        throw new Error('Préstamo no encontrado.');
      }
      if (currentLoan.estado === 'saldado' || currentLoan.saldo_pendiente <= 0) {
        throw new Error('Este préstamo ya está saldado.');
      }

      const paidRow = await this.db.getFirstAsync<{ total_abonado: number | null }>(
        'SELECT COALESCE(SUM(monto_abonado), 0) AS total_abonado FROM abonos WHERE prestamo_id = ?',
        [safeLoanId],
      );
      const previousPaid = assertSafeSum(paidRow?.total_abonado ?? 0, 'abonos_previos');
      const actualPending = Math.max(0, currentLoan.total_a_pagar - previousPaid);

      if (amount > actualPending) {
        throw new Error('El abono no puede superar el saldo pendiente.');
      }

      const paymentId = generateEntityId('pay');
      await this.db.runAsync(
        `INSERT INTO abonos (id, prestamo_id, monto_abonado, fecha_abono, nota)
         VALUES (?, ?, ?, ?, ?)`,
        [paymentId, safeLoanId, amount, fechaAbono, nota ?? null],
      );

      const totalPaid = assertSafeSum(previousPaid + amount, 'total_abonado');
      const nextPending = Math.max(0, currentLoan.total_a_pagar - totalPaid);
      const nextEstado: LoanStatus =
        nextPending === 0 ? 'saldado' : totalPaid > 0 ? 'abonado' : 'pendiente';

      const upd = await this.db.runAsync(
        `UPDATE prestamos
         SET saldo_pendiente = ?, estado = ?
         WHERE id = ? AND usuario_id = ?`,
        [nextPending, nextEstado, safeLoanId, safeUsuarioId],
      );

      if (upd.changes === 0) {
        throw new Error('No se pudo actualizar el estado del préstamo.');
      }

      const summary = stripInternalSummary(await this.computeSummaryInternal(safeUsuarioId));
      result = {
        loan: {
          ...currentLoan,
          saldo_pendiente: nextPending,
          estado: nextEstado,
        },
        payment: {
          id: paymentId,
          prestamo_id: safeLoanId,
          monto_abonado: amount,
          fecha_abono: fechaAbono,
          nota,
        },
        summary,
      };
    });

    return result;
  }

  async settleLoan(
    loanId: string,
    nota?: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<LoanPaymentResult> {
    const safeLoanId = assertNonEmptyString(loanId, 'prestamo_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const safeNote =
      normalizeOptionalText(nota, 'nota', MAX_TEXT_LENGTH) ??
      'Devolución total / préstamo saldado';
    const fechaAbono = new Date().toISOString();

    let result!: LoanPaymentResult;

    await this.db.withTransactionAsync(async () => {
      const currentLoan = await this.getLoanByIdInternal(safeLoanId, safeUsuarioId);
      if (!currentLoan) {
        throw new Error('Préstamo no encontrado.');
      }
      if (currentLoan.estado === 'saldado' || currentLoan.saldo_pendiente <= 0) {
        throw new Error('Este préstamo ya está saldado.');
      }

      const paidRow = await this.db.getFirstAsync<{ total_abonado: number | null }>(
        'SELECT COALESCE(SUM(monto_abonado), 0) AS total_abonado FROM abonos WHERE prestamo_id = ?',
        [safeLoanId],
      );
      const previousPaid = assertSafeSum(paidRow?.total_abonado ?? 0, 'abonos_previos');
      const pending = Math.max(0, currentLoan.total_a_pagar - previousPaid);
      if (pending <= 0) {
        throw new Error('Este préstamo ya está saldado.');
      }

      const paymentId = generateEntityId('pay');
      await this.db.runAsync(
        `INSERT INTO abonos (id, prestamo_id, monto_abonado, fecha_abono, nota)
         VALUES (?, ?, ?, ?, ?)`,
        [paymentId, safeLoanId, pending, fechaAbono, safeNote],
      );

      const upd = await this.db.runAsync(
        `UPDATE prestamos
         SET saldo_pendiente = 0, estado = 'saldado'
         WHERE id = ? AND usuario_id = ?`,
        [safeLoanId, safeUsuarioId],
      );
      if (upd.changes === 0) {
        throw new Error('No se pudo actualizar el préstamo al saldar.');
      }

      const summary = stripInternalSummary(await this.computeSummaryInternal(safeUsuarioId));
      result = {
        loan: {
          ...currentLoan,
          saldo_pendiente: 0,
          estado: 'saldado',
        },
        payment: {
          id: paymentId,
          prestamo_id: safeLoanId,
          monto_abonado: pending,
          fecha_abono: fechaAbono,
          nota: safeNote,
        },
        summary,
      };
    });

    return result;
  }

  async createSavingsGoal(
    input: CreateSavingsGoalInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<SavingsGoal> {
    assertObjectInput<CreateSavingsGoalInput>(input, 'input');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const titulo = assertNonEmptyString(input.titulo, 'titulo', 120);
    const montoObjetivo = assertPositiveAmount(input.monto_objetivo, 'monto_objetivo');
    const montoActual = assertNonNegativeAmount(input.monto_actual ?? 0, 'monto_actual');
    const fechaLimite = normalizeOptionalCalendarDate(input.fecha_limite, 'fecha_limite');
    const icono = normalizeOptionalText(input.icono, 'icono', 64) ?? 'sparkles-outline';
    const color = normalizeOptionalText(input.color, 'color', 16) ?? '#10B981';
    if (!HEX_COLOR_RE.test(color)) {
      throw new Error('El color de la meta debe ser hexadecimal (#RRGGBB).');
    }

    let createdGoal!: SavingsGoal;
    await this.db.withTransactionAsync(async () => {
      await this.assertUserExists(safeUsuarioId);

      let montoDesdeDisponible = 0;
      if (montoActual > 0) {
        const current = await this.computeSummaryInternal(safeUsuarioId);
        const desdeReserva = Math.min(montoActual, current.reserva_ahorro_libre);
        montoDesdeDisponible = montoActual - desdeReserva;
        if (montoDesdeDisponible > 0 && montoDesdeDisponible > current.saldo_disponible) {
          throw new Error('El aporte inicial supera tu saldo disponible actual.');
        }
      }

      const id = generateEntityId('goal');
      await this.db.runAsync(
        `INSERT INTO metas_ahorro (
          id, usuario_id, titulo, monto_objetivo, monto_actual, monto_desde_disponible, fecha_limite, icono, color
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          safeUsuarioId,
          titulo,
          montoObjetivo,
          montoActual,
          montoDesdeDisponible,
          fechaLimite ?? null,
          icono,
          color,
        ],
      );

      createdGoal = {
        id,
        usuario_id: safeUsuarioId,
        titulo,
        monto_objetivo: montoObjetivo,
        monto_actual: montoActual,
        fecha_limite: fechaLimite,
        icono,
        color,
      };
    });

    return createdGoal;
  }

  async listSavingsGoals(usuarioId: string = DEFAULT_USER_ID): Promise<SavingsGoal[]> {
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let goals: SavingsGoal[] = [];
    await this.db.withTransactionAsync(async () => {
      const rows = await this.db.getAllAsync<SavingsGoalRow>(
        `SELECT id, usuario_id, titulo, monto_objetivo, monto_actual, monto_desde_disponible, fecha_limite, icono, color
         FROM metas_ahorro
         WHERE usuario_id = ?
         ORDER BY rowid DESC`,
        [safeUsuarioId],
      );
      goals = rows.map(mapSavingsGoalRow);
    });
    return goals;
  }

  async contributeToGoal(
    goalId: string,
    amount: number,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<GoalContributionResult> {
    const safeGoalId = assertNonEmptyString(goalId, 'meta_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    const safeAmount = assertPositiveAmount(amount, 'monto_aporte');

    let result!: GoalContributionResult;

    await this.db.withTransactionAsync(async () => {
      const existing = await this.db.getFirstAsync<SavingsGoalRow>(
        `SELECT id, usuario_id, titulo, monto_objetivo, monto_actual, monto_desde_disponible, fecha_limite, icono, color
         FROM metas_ahorro
         WHERE id = ? AND usuario_id = ?`,
        [safeGoalId, safeUsuarioId],
      );
      if (!existing) {
        throw new Error('Meta de ahorro no encontrada.');
      }

      const currentSummary = await this.computeSummaryInternal(safeUsuarioId);
      const desdeReserva = Math.min(safeAmount, currentSummary.reserva_ahorro_libre);
      const extraDesdeDisponible = safeAmount - desdeReserva;

      if (extraDesdeDisponible > 0 && extraDesdeDisponible > currentSummary.saldo_disponible) {
        throw new Error('El aporte supera tu saldo disponible actual.');
      }

      const nextActual = existing.monto_actual + safeAmount;
      const nextDesdeDisponible = existing.monto_desde_disponible + extraDesdeDisponible;
      if (
        !Number.isSafeInteger(nextActual) ||
        nextActual > MAX_LOAN_TOTAL_AMOUNT ||
        !Number.isSafeInteger(nextDesdeDisponible)
      ) {
        throw new Error('El monto acumulado de la meta supera el límite seguro.');
      }

      const upd = await this.db.runAsync(
        `UPDATE metas_ahorro
         SET monto_actual = ?, monto_desde_disponible = ?
         WHERE id = ? AND usuario_id = ?`,
        [nextActual, nextDesdeDisponible, safeGoalId, safeUsuarioId],
      );
      if (upd.changes === 0) {
        throw new Error('No se pudo registrar el aporte a la meta.');
      }

      const summary = stripInternalSummary(await this.computeSummaryInternal(safeUsuarioId));
      result = {
        goal: mapSavingsGoalRow({
          ...existing,
          monto_actual: nextActual,
          monto_desde_disponible: nextDesdeDisponible,
        }),
        summary,
      };
    });

    return result;
  }

  async deleteSavingsGoal(
    goalId: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<boolean> {
    const safeGoalId = assertNonEmptyString(goalId, 'meta_id');
    const safeUsuarioId = assertNonEmptyString(usuarioId, 'usuario_id');
    let deleted = false;
    await this.db.withTransactionAsync(async () => {
      const res = await this.db.runAsync(
        'DELETE FROM metas_ahorro WHERE id = ? AND usuario_id = ?',
        [safeGoalId, safeUsuarioId],
      );
      deleted = res.changes > 0;
    });
    return deleted;
  }
}

export function createAccountingService(db: IQashDatabase): AccountingService {
  return new AccountingService(db);
}
