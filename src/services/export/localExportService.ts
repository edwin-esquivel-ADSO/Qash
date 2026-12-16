import {
  DEFAULT_USER_ID,
  queryVisibleCategoriesForUser,
  SCHEMA_VERSION,
  type IQashDatabase,
} from '../../database';
import type {
  AccountingSummary,
  BankNotificationSource,
  Category,
  CurrencyCode,
  Loan,
  LoanDirection,
  LoanInterestMode,
  LoanPayment,
  LoanStatus,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  SavingsRuleMode,
  ThemeMode,
  Transaction,
  TransactionOrigin,
  TransactionType,
  UserProfile,
} from '../../types/models';

export type CsvExportScope = 'ledger' | 'transactions' | 'loans' | 'savings_goals';

export interface QashBackupMetadata {
  app: 'Qash';
  format: 'qash-local-backup';
  backupVersion: 1;
  schemaVersion: number;
  exportedAt: string;
}

export interface QashLocalJsonBackup extends QashSnapshot {
  metadata: QashBackupMetadata;
  summary: AccountingSummary;
}

export interface ExportDatabaseOptions {
  usuarioId?: string;
  exportedAt?: string;
  prettyJson?: boolean;
  csvScope?: CsvExportScope;
  includePendingNotifications?: boolean;
}

export interface ExportLedgerCsvInput {
  transactions: Transaction[];
  categories: Category[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  savingsGoals: SavingsGoal[];
}

interface UserProfileRow {
  id: string;
  nombre: string;
  email: string;
  moneda: CurrencyCode;
  tema: ThemeMode;
  porcentaje_ahorro_default: number;
  modo_ahorro_default?: SavingsRuleMode | null;
  monto_ahorro_default?: number | null;
  pin_habilitado: number;
  biometria_habilitada: number;
  notificaciones_habilitadas: number;
}

interface CategoryRow {
  id: string;
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
}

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
  monto_desde_disponible?: number | null;
  fecha_limite: string | null;
  icono: string;
  color: string;
}

interface PendingNotificationRow {
  id: string;
  app_origen: BankNotificationSource;
  tipo: TransactionType;
  monto: number;
  comercio_o_contacto: string | null;
  texto_original: string;
  fecha_detectada: string;
}

interface PragmaTableInfoRow {
  name: string;
}

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const LEADING_FORMULA_AFTER_WS_RE = /^[\s\u00A0]*[=+\-@]/;
const CSV_NEWLINE = '\r\n';
const VALID_CURRENCIES = new Set<CurrencyCode>(['COP', 'USD', 'EUR']);
const VALID_THEMES = new Set<ThemeMode>(['claro', 'oscuro']);
const VALID_TX_TYPES = new Set<TransactionType>(['ingreso', 'gasto']);
const VALID_ORIGINS = new Set<TransactionOrigin>(['manual', 'notificacion']);
const VALID_LOAN_DIRS = new Set<LoanDirection>(['por_cobrar', 'por_pagar']);
const VALID_INTEREST_MODES = new Set<LoanInterestMode>(['ninguno', 'porcentaje', 'fijo']);
const VALID_LOAN_STATUS = new Set<LoanStatus>(['pendiente', 'abonado', 'saldado']);
const VALID_NOTIF_SOURCES = new Set<BankNotificationSource>(['nequi', 'daviplata', 'bancolombia']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertNonEmptyId(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`El campo ${field} debe ser texto válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) {
    throw new Error(`El campo ${field} es inválido o excede la longitud permitida.`);
  }
  return trimmed;
}

function normalizeTextCell(raw: string): string {
  return raw.replace(CONTROL_AND_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Neutraliza vectores de CSV / Formula Injection (CWE-1236) incluso tras espacios
 * iniciales, NBSP, tabulaciones o saltos de línea incrustados.
 */
export function neutralizeCsvFormulaValue(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  const clean = normalizeTextCell(String(value));
  if (!clean) {
    return '';
  }
  if (LEADING_FORMULA_AFTER_WS_RE.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

/**
 * Serializa y entrecomilla una celda CSV según RFC 4180 con protección contra inyección de fórmulas.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const safe = neutralizeCsvFormulaValue(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

function cloneCategory(c: Category): Category {
  return {
    id: c.id,
    nombre: c.nombre,
    tipo: c.tipo,
    icono: c.icono,
    color: c.color,
  };
}

function cloneTransaction(t: Transaction): Transaction {
  return {
    id: t.id,
    usuario_id: t.usuario_id,
    categoria_id: t.categoria_id,
    monto: t.monto,
    tipo: t.tipo,
    descripcion: t.descripcion,
    ubicacion: t.ubicacion,
    fecha_registro: t.fecha_registro,
    origen: t.origen,
    ahorro_asignado: t.ahorro_asignado,
  };
}

function cloneLoan(l: Loan): Loan {
  return {
    id: l.id,
    usuario_id: l.usuario_id,
    tipo: l.tipo,
    contacto_nombre: l.contacto_nombre,
    monto_inicial: l.monto_inicial,
    modo_interes: l.modo_interes,
    tasa_o_valor_interes: l.tasa_o_valor_interes,
    total_a_pagar: l.total_a_pagar,
    saldo_pendiente: l.saldo_pendiente,
    estado: l.estado,
    fecha_creacion: l.fecha_creacion,
    fecha_pactada: l.fecha_pactada,
    observaciones: l.observaciones,
  };
}

function cloneLoanPayment(p: LoanPayment): LoanPayment {
  return {
    id: p.id,
    prestamo_id: p.prestamo_id,
    monto_abonado: p.monto_abonado,
    fecha_abono: p.fecha_abono,
    nota: p.nota,
  };
}

function cloneSavingsGoal(g: SavingsGoal): SavingsGoal {
  return {
    id: g.id,
    usuario_id: g.usuario_id,
    titulo: g.titulo,
    monto_objetivo: g.monto_objetivo,
    monto_actual: g.monto_actual,
    fecha_limite: g.fecha_limite,
    icono: g.icono,
    color: g.color,
  };
}

function clonePendingNotification(n: PendingNotificationItem): PendingNotificationItem {
  return {
    id: n.id,
    app_origen: n.app_origen,
    tipo: n.tipo,
    monto: n.monto,
    comercio_o_contacto: n.comercio_o_contacto,
    texto_original: n.texto_original,
    fecha_detectada: n.fecha_detectada,
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isNonEmptyStr(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isPosFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isNonNegFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isValidProfileRecord(v: unknown): v is UserProfile {
  if (!isPlainObject(v)) return false;
  if (Object.prototype.hasOwnProperty.call(v, 'pin_hash') || Object.prototype.hasOwnProperty.call(v, 'pin_codigo')) {
    return false;
  }
  if (!isNonEmptyStr(v.id) || typeof v.nombre !== 'string' || typeof v.email !== 'string') {
    return false;
  }
  if (typeof v.moneda !== 'string' || !VALID_CURRENCIES.has(v.moneda as CurrencyCode)) {
    return false;
  }
  if (v.tema !== undefined && (typeof v.tema !== 'string' || !VALID_THEMES.has(v.tema as ThemeMode))) {
    return false;
  }
  if (
    typeof v.porcentaje_ahorro_default !== 'number' ||
    !Number.isFinite(v.porcentaje_ahorro_default) ||
    v.porcentaje_ahorro_default < 0 ||
    v.porcentaje_ahorro_default > 100
  ) {
    return false;
  }
  if (v.modo_ahorro_default !== undefined && v.modo_ahorro_default !== 'porcentaje' && v.modo_ahorro_default !== 'fijo') {
    return false;
  }
  if (v.monto_ahorro_default !== undefined && !isNonNegFinite(v.monto_ahorro_default)) {
    return false;
  }
  return (
    typeof v.pin_habilitado === 'boolean' &&
    typeof v.biometria_habilitada === 'boolean' &&
    typeof v.notificaciones_habilitadas === 'boolean'
  );
}

function isValidSummaryRecord(v: unknown): v is AccountingSummary {
  if (!isPlainObject(v)) return false;
  return (
    typeof v.saldo_disponible === 'number' &&
    Number.isFinite(v.saldo_disponible) &&
    isNonNegFinite(v.saldo_ahorro) &&
    isNonNegFinite(v.total_ingresos) &&
    isNonNegFinite(v.total_gastos) &&
    isNonNegFinite(v.total_por_cobrar) &&
    isNonNegFinite(v.total_por_pagar)
  );
}

function isValidCategoryRecord(v: unknown): v is Category {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    typeof v.nombre === 'string' &&
    typeof v.tipo === 'string' &&
    VALID_TX_TYPES.has(v.tipo as TransactionType) &&
    typeof v.icono === 'string' &&
    typeof v.color === 'string'
  );
}

function isValidTransactionRecord(v: unknown): v is Transaction {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    isNonEmptyStr(v.usuario_id) &&
    isNonEmptyStr(v.categoria_id) &&
    isPosFinite(v.monto) &&
    typeof v.tipo === 'string' &&
    VALID_TX_TYPES.has(v.tipo as TransactionType) &&
    typeof v.descripcion === 'string' &&
    typeof v.fecha_registro === 'string' &&
    typeof v.origen === 'string' &&
    VALID_ORIGINS.has(v.origen as TransactionOrigin) &&
    (v.ahorro_asignado === undefined || isNonNegFinite(v.ahorro_asignado)) &&
    (v.ubicacion === undefined || typeof v.ubicacion === 'string')
  );
}

function isValidLoanRecord(v: unknown): v is Loan {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    isNonEmptyStr(v.usuario_id) &&
    typeof v.tipo === 'string' &&
    VALID_LOAN_DIRS.has(v.tipo as LoanDirection) &&
    typeof v.contacto_nombre === 'string' &&
    isPosFinite(v.monto_inicial) &&
    typeof v.modo_interes === 'string' &&
    VALID_INTEREST_MODES.has(v.modo_interes as LoanInterestMode) &&
    isNonNegFinite(v.tasa_o_valor_interes) &&
    isNonNegFinite(v.total_a_pagar) &&
    isNonNegFinite(v.saldo_pendiente) &&
    typeof v.estado === 'string' &&
    VALID_LOAN_STATUS.has(v.estado as LoanStatus) &&
    typeof v.fecha_creacion === 'string'
  );
}

function isValidLoanPaymentRecord(v: unknown): v is LoanPayment {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    isNonEmptyStr(v.prestamo_id) &&
    isPosFinite(v.monto_abonado) &&
    typeof v.fecha_abono === 'string'
  );
}

function isValidSavingsGoalRecord(v: unknown): v is SavingsGoal {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    isNonEmptyStr(v.usuario_id) &&
    typeof v.titulo === 'string' &&
    isPosFinite(v.monto_objetivo) &&
    isNonNegFinite(v.monto_actual) &&
    typeof v.icono === 'string' &&
    typeof v.color === 'string'
  );
}

function isValidPendingNotificationRecord(v: unknown): v is PendingNotificationItem {
  return (
    isPlainObject(v) &&
    isNonEmptyStr(v.id) &&
    typeof v.app_origen === 'string' &&
    VALID_NOTIF_SOURCES.has(v.app_origen as BankNotificationSource) &&
    typeof v.tipo === 'string' &&
    VALID_TX_TYPES.has(v.tipo as TransactionType) &&
    isPosFinite(v.monto) &&
    typeof v.texto_original === 'string' &&
    typeof v.fecha_detectada === 'string'
  );
}

/**
 * Elimina campos sensibles (`pin_codigo`, `pin_hash` o propiedades inesperadas de secreto)
 * antes de cualquier serialización local o compartida.
 */
export function sanitizeProfileForExport(profile: UserProfile): UserProfile {
  return {
    id: profile.id,
    nombre: profile.nombre,
    email: profile.email,
    moneda: profile.moneda,
    tema: profile.tema ?? 'claro',
    porcentaje_ahorro_default: profile.porcentaje_ahorro_default,
    modo_ahorro_default: profile.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje',
    monto_ahorro_default:
      typeof profile.monto_ahorro_default === 'number' && Number.isFinite(profile.monto_ahorro_default)
        ? profile.monto_ahorro_default
        : 0,
    pin_habilitado: Boolean(profile.pin_habilitado),
    biometria_habilitada: Boolean(profile.biometria_habilitada),
    notificaciones_habilitadas: Boolean(profile.notificaciones_habilitadas),
  };
}

function computeSummaryForBackup(
  transactions: Transaction[],
  loans: Loan[],
  loanPayments: LoanPayment[],
  savingsGoals: Array<SavingsGoal & { monto_desde_disponible?: number }>,
  hasV2DesdeDisponible: boolean,
): AccountingSummary {
  let total_ingresos = 0;
  let total_gastos = 0;
  let ahorro_desde_ingresos = 0;

  for (const tx of transactions) {
    const safeMonto = Number.isFinite(tx.monto) && tx.monto > 0 ? tx.monto : 0;
    if (tx.tipo === 'ingreso') {
      total_ingresos += safeMonto;
      const ahorro = Number.isFinite(tx.ahorro_asignado) ? (tx.ahorro_asignado ?? 0) : 0;
      ahorro_desde_ingresos += Math.min(safeMonto, Math.max(0, ahorro));
    } else {
      total_gastos += safeMonto;
    }
  }

  const paidByLoan = new Map<string, number>();
  for (const p of loanPayments) {
    const amt = Number.isFinite(p.monto_abonado) && p.monto_abonado > 0 ? p.monto_abonado : 0;
    paidByLoan.set(p.prestamo_id, (paidByLoan.get(p.prestamo_id) ?? 0) + amt);
  }

  let netLoansCash = 0;
  let total_por_cobrar = 0;
  let total_por_pagar = 0;

  for (const loan of loans) {
    const paid = paidByLoan.get(loan.id) ?? 0;
    const initial = Number.isFinite(loan.monto_inicial) ? loan.monto_inicial : 0;
    const pending = Number.isFinite(loan.saldo_pendiente) ? loan.saldo_pendiente : 0;
    if (loan.tipo === 'por_cobrar') {
      netLoansCash += -initial + paid;
      if (loan.estado !== 'saldado') total_por_cobrar += pending;
    } else {
      netLoansCash += initial - paid;
      if (loan.estado !== 'saldado') total_por_pagar += pending;
    }
  }

  const trasladosAdicionales = hasV2DesdeDisponible
    ? savingsGoals.reduce(
        (acc, g) =>
          acc +
          (typeof g.monto_desde_disponible === 'number' && Number.isFinite(g.monto_desde_disponible)
            ? Math.max(0, g.monto_desde_disponible)
            : 0),
        0,
      )
    : Math.max(
        0,
        savingsGoals.reduce(
          (acc, g) => acc + (Number.isFinite(g.monto_actual) ? Math.max(0, g.monto_actual) : 0),
          0,
        ) - ahorro_desde_ingresos,
      );

  const saldo_ahorro = ahorro_desde_ingresos + trasladosAdicionales;
  const saldo_disponible =
    total_ingresos - ahorro_desde_ingresos - total_gastos + netLoansCash - trasladosAdicionales;

  return {
    saldo_disponible,
    saldo_ahorro,
    total_ingresos,
    total_gastos,
    total_por_cobrar,
    total_por_pagar,
  };
}

/**
 * Serializa únicamente transacciones a formato CSV RFC-4180 neutro a fórmulas.
 */
export function exportTransactionsToCsv(
  transactions: Transaction[],
  categories: Category[] = [],
): string {
  const categoryNameById = new Map(categories.map((c) => [c.id, c.nombre]));
  const header =
    'id,fecha_registro,tipo,categoria_id,categoria_nombre,monto,descripcion,ubicacion,origen,ahorro_asignado';
  const rows = transactions.map((t) =>
    [
      escapeCsvCell(t.id),
      escapeCsvCell(t.fecha_registro),
      escapeCsvCell(t.tipo),
      escapeCsvCell(t.categoria_id),
      escapeCsvCell(categoryNameById.get(t.categoria_id) ?? 'Sin categoría'),
      escapeCsvCell(t.monto),
      escapeCsvCell(t.descripcion),
      escapeCsvCell(t.ubicacion),
      escapeCsvCell(t.origen),
      escapeCsvCell(t.ahorro_asignado ?? 0),
    ].join(','),
  );
  return [header, ...rows].join(CSV_NEWLINE);
}

/**
 * Serializa préstamos y sus abonos asociados a CSV RFC-4180 neutro a fórmulas.
 */
export function exportLoansToCsv(loans: Loan[], loanPayments: LoanPayment[] = []): string {
  const header =
    'registro,id,prestamo_id,tipo,contacto_o_nota,monto,total_a_pagar,saldo_pendiente,estado,modo_interes,tasa_o_valor_interes,fecha,fecha_pactada,observaciones';
  const loanRows = loans.map((l) =>
    [
      escapeCsvCell('prestamo'),
      escapeCsvCell(l.id),
      escapeCsvCell(l.id),
      escapeCsvCell(l.tipo),
      escapeCsvCell(l.contacto_nombre),
      escapeCsvCell(l.monto_inicial),
      escapeCsvCell(l.total_a_pagar),
      escapeCsvCell(l.saldo_pendiente),
      escapeCsvCell(l.estado),
      escapeCsvCell(l.modo_interes),
      escapeCsvCell(l.tasa_o_valor_interes),
      escapeCsvCell(l.fecha_creacion),
      escapeCsvCell(l.fecha_pactada),
      escapeCsvCell(l.observaciones),
    ].join(','),
  );

  const loanIds = new Set(loans.map((l) => l.id));
  const paymentRows = loanPayments
    .filter((p) => loanIds.has(p.prestamo_id))
    .map((p) =>
      [
        escapeCsvCell('abono'),
        escapeCsvCell(p.id),
        escapeCsvCell(p.prestamo_id),
        escapeCsvCell('abono'),
        escapeCsvCell(p.nota ?? 'Abono'),
        escapeCsvCell(p.monto_abonado),
        escapeCsvCell(''),
        escapeCsvCell(''),
        escapeCsvCell(''),
        escapeCsvCell(''),
        escapeCsvCell(''),
        escapeCsvCell(p.fecha_abono),
        escapeCsvCell(''),
        escapeCsvCell(p.nota),
      ].join(','),
    );

  return [header, ...loanRows, ...paymentRows].join(CSV_NEWLINE);
}

/**
 * Serializa metas de ahorro a CSV RFC-4180 neutro a fórmulas.
 */
export function exportSavingsGoalsToCsv(savingsGoals: SavingsGoal[]): string {
  const header = 'id,titulo,monto_objetivo,monto_actual,porcentaje_completado,fecha_limite';
  const rows = savingsGoals.map((g) => {
    const pct =
      g.monto_objetivo > 0
        ? Math.round((Math.max(0, g.monto_actual) / g.monto_objetivo) * 100)
        : 0;
    return [
      escapeCsvCell(g.id),
      escapeCsvCell(g.titulo),
      escapeCsvCell(g.monto_objetivo),
      escapeCsvCell(g.monto_actual),
      escapeCsvCell(pct),
      escapeCsvCell(g.fecha_limite),
    ].join(',');
  });
  return [header, ...rows].join(CSV_NEWLINE);
}

/**
 * Serializa de forma consolidada transacciones, préstamos, abonos y metas de ahorro
 * en un único respaldo CSV estructurado por columna `seccion`.
 */
export function exportFullLedgerToCsv(input: ExportLedgerCsvInput): string {
  const categoryNameById = new Map(input.categories.map((c) => [c.id, c.nombre]));
  const header =
    'seccion,id,fecha,tipo,categoria_o_contacto,monto,estado_o_origen,saldo_u_objetivo,descripcion_o_detalle,ubicacion_o_extra';

  const txRows = input.transactions.map((t) =>
    [
      escapeCsvCell('transaccion'),
      escapeCsvCell(t.id),
      escapeCsvCell(t.fecha_registro),
      escapeCsvCell(t.tipo),
      escapeCsvCell(categoryNameById.get(t.categoria_id) ?? t.categoria_id),
      escapeCsvCell(t.monto),
      escapeCsvCell(t.origen),
      escapeCsvCell(t.ahorro_asignado ?? 0),
      escapeCsvCell(t.descripcion),
      escapeCsvCell(t.ubicacion ?? ''),
    ].join(','),
  );

  const loanRows = input.loans.map((l) =>
    [
      escapeCsvCell('prestamo'),
      escapeCsvCell(l.id),
      escapeCsvCell(l.fecha_creacion),
      escapeCsvCell(l.tipo),
      escapeCsvCell(l.contacto_nombre),
      escapeCsvCell(l.monto_inicial),
      escapeCsvCell(l.estado),
      escapeCsvCell(l.saldo_pendiente),
      escapeCsvCell(
        `total=${l.total_a_pagar}; interes=${l.modo_interes}:${l.tasa_o_valor_interes}${l.fecha_pactada ? `; pactada=${l.fecha_pactada}` : ''}`,
      ),
      escapeCsvCell(l.observaciones ?? ''),
    ].join(','),
  );

  const allowedLoans = new Set(input.loans.map((l) => l.id));
  const paymentRows = input.loanPayments
    .filter((p) => allowedLoans.has(p.prestamo_id))
    .map((p) =>
      [
        escapeCsvCell('abono'),
        escapeCsvCell(p.id),
        escapeCsvCell(p.fecha_abono),
        escapeCsvCell('abono_prestamo'),
        escapeCsvCell(p.prestamo_id),
        escapeCsvCell(p.monto_abonado),
        escapeCsvCell('registrado'),
        escapeCsvCell(''),
        escapeCsvCell(p.nota ?? ''),
        escapeCsvCell(''),
      ].join(','),
    );

  const goalRows = input.savingsGoals.map((g) =>
    [
      escapeCsvCell('meta_ahorro'),
      escapeCsvCell(g.id),
      escapeCsvCell(g.fecha_limite ?? ''),
      escapeCsvCell('meta'),
      escapeCsvCell(g.titulo),
      escapeCsvCell(g.monto_actual),
      escapeCsvCell(g.monto_actual >= g.monto_objetivo ? 'completada' : 'en_progreso'),
      escapeCsvCell(g.monto_objetivo),
      escapeCsvCell(`icono=${g.icono}; color=${g.color}`),
      escapeCsvCell(''),
    ].join(','),
  );

  return [header, ...txRows, ...loanRows, ...paymentRows, ...goalRows].join(CSV_NEWLINE);
}

/**
 * Serializa un `QashSnapshot` en JSON local válido excluyendo secretos (`pin_codigo` / `pin_hash`)
 * y filtrando entidades por `snapshot.profile.id` con mapeo por lista blanca.
 */
export function serializeSnapshotToJson(
  snapshot: QashSnapshot,
  options: { exportedAt?: string; schemaVersion?: number; pretty?: boolean; summary?: AccountingSummary } = {},
): string {
  const safeProfile = sanitizeProfileForExport(snapshot.profile);
  const filteredTransactions = snapshot.transactions
    .filter((t) => t.usuario_id === safeProfile.id)
    .map(cloneTransaction);
  const filteredLoans = snapshot.loans
    .filter((l) => l.usuario_id === safeProfile.id)
    .map(cloneLoan);
  const allowedLoanIds = new Set(filteredLoans.map((l) => l.id));
  const filteredPayments = snapshot.loanPayments
    .filter((p) => allowedLoanIds.has(p.prestamo_id))
    .map(cloneLoanPayment);
  const filteredGoals = snapshot.savingsGoals
    .filter((g) => g.usuario_id === safeProfile.id)
    .map(cloneSavingsGoal);

  const summary =
    options.summary ??
    computeSummaryForBackup(
      filteredTransactions,
      filteredLoans,
      filteredPayments,
      filteredGoals,
      false,
    );

  const payload: QashLocalJsonBackup = {
    metadata: {
      app: 'Qash',
      format: 'qash-local-backup',
      backupVersion: 1,
      schemaVersion: options.schemaVersion ?? SCHEMA_VERSION,
      exportedAt: options.exportedAt ?? new Date().toISOString(),
    },
    profile: safeProfile,
    categories: snapshot.categories.map(cloneCategory),
    transactions: filteredTransactions,
    loans: filteredLoans,
    loanPayments: filteredPayments,
    savingsGoals: filteredGoals,
    pendingNotifications: snapshot.pendingNotifications.map(clonePendingNotification),
    summary,
  };

  return JSON.stringify(payload, null, options.pretty === false ? undefined : 2);
}

/**
 * Valida, rechaza Prototype Pollution y reconstruye por lista blanca un respaldo JSON local de Qash.
 */
export function parseAndValidateJsonBackup(rawJson: string): QashLocalJsonBackup | null {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return null;
  }
  try {
    let sawDangerousKey = false;
    const parsed: unknown = JSON.parse(rawJson, (key, value) => {
      if (DANGEROUS_KEYS.has(key)) {
        sawDangerousKey = true;
        return undefined;
      }
      return value;
    });
    if (sawDangerousKey || !isPlainObject(parsed)) {
      return null;
    }

    const meta = parsed.metadata;
    if (
      !isPlainObject(meta) ||
      meta.app !== 'Qash' ||
      meta.format !== 'qash-local-backup' ||
      meta.backupVersion !== 1 ||
      typeof meta.schemaVersion !== 'number' ||
      !Number.isInteger(meta.schemaVersion) ||
      meta.schemaVersion < 1 ||
      !isNonEmptyStr(meta.exportedAt)
    ) {
      return null;
    }

    if (!isValidProfileRecord(parsed.profile) || !isValidSummaryRecord(parsed.summary)) {
      return null;
    }

    if (
      !Array.isArray(parsed.categories) ||
      !Array.isArray(parsed.transactions) ||
      !Array.isArray(parsed.loans) ||
      !Array.isArray(parsed.loanPayments) ||
      !Array.isArray(parsed.savingsGoals) ||
      !Array.isArray(parsed.pendingNotifications)
    ) {
      return null;
    }

    if (
      !parsed.categories.every(isValidCategoryRecord) ||
      !parsed.transactions.every(isValidTransactionRecord) ||
      !parsed.loans.every(isValidLoanRecord) ||
      !parsed.loanPayments.every(isValidLoanPaymentRecord) ||
      !parsed.savingsGoals.every(isValidSavingsGoalRecord) ||
      !parsed.pendingNotifications.every(isValidPendingNotificationRecord)
    ) {
      return null;
    }

    const cleanProfile = sanitizeProfileForExport(parsed.profile);
    const ownerId = cleanProfile.id;
    const loanIds = new Set<string>();
    for (const loan of parsed.loans) {
      if (loan.usuario_id !== ownerId) {
        return null;
      }
      loanIds.add(loan.id);
    }
    if (
      !parsed.transactions.every((t) => t.usuario_id === ownerId) ||
      !parsed.savingsGoals.every((g) => g.usuario_id === ownerId) ||
      !parsed.loanPayments.every((p) => loanIds.has(p.prestamo_id))
    ) {
      return null;
    }

    return {
      metadata: {
        app: 'Qash',
        format: 'qash-local-backup',
        backupVersion: 1,
        schemaVersion: meta.schemaVersion,
        exportedAt: meta.exportedAt,
      },
      profile: cleanProfile,
      categories: parsed.categories.map(cloneCategory),
      transactions: parsed.transactions.map(cloneTransaction),
      loans: parsed.loans.map(cloneLoan),
      loanPayments: parsed.loanPayments.map(cloneLoanPayment),
      savingsGoals: parsed.savingsGoals.map(cloneSavingsGoal),
      pendingNotifications: parsed.pendingNotifications.map(clonePendingNotification),
      summary: {
        saldo_disponible: parsed.summary.saldo_disponible,
        saldo_ahorro: parsed.summary.saldo_ahorro,
        total_ingresos: parsed.summary.total_ingresos,
        total_gastos: parsed.summary.total_gastos,
        total_por_cobrar: parsed.summary.total_por_cobrar,
        total_por_pagar: parsed.summary.total_por_pagar,
      },
    };
  } catch {
    return null;
  }
}

export interface ILocalExportService {
  buildBackupPayload(options?: ExportDatabaseOptions): Promise<QashLocalJsonBackup>;
  exportDatabaseToJson(options?: ExportDatabaseOptions): Promise<string>;
  exportDatabaseToCsv(options?: ExportDatabaseOptions): Promise<string>;
}

/**
 * Servicio de exportación local 100% offline sobre SQLite (`expo-sqlite`).
 * Lee todas las tablas de manera consistente en una sola transacción, aísla por `usuario_id`
 * y garantiza cero fugas de `pin_hash` o inyecciones CSV.
 */
export class LocalExportService implements ILocalExportService {
  constructor(private readonly db: IQashDatabase) {}

  async buildBackupPayload(options: ExportDatabaseOptions = {}): Promise<QashLocalJsonBackup> {
    const usuarioId =
      options.usuarioId === undefined
        ? DEFAULT_USER_ID
        : assertNonEmptyId(options.usuarioId, 'usuario_id');
    const includePending = options.includePendingNotifications !== false;

    let backup!: QashLocalJsonBackup;

    await this.db.withTransactionAsync(async () => {
      const userCols = await this.db.getAllAsync<PragmaTableInfoRow>('PRAGMA table_info(usuarios)');
      const userColNames = new Set(userCols.map((c) => c.name));
      const hasV2Rule =
        userColNames.has('modo_ahorro_default') && userColNames.has('monto_ahorro_default');

      const goalCols = await this.db.getAllAsync<PragmaTableInfoRow>('PRAGMA table_info(metas_ahorro)');
      const hasV2DesdeDisponible = goalCols.some((c) => c.name === 'monto_desde_disponible');

      const userRow = await this.db.getFirstAsync<UserProfileRow>(
        hasV2Rule
          ? `SELECT id, nombre, email, moneda, tema, porcentaje_ahorro_default,
                    modo_ahorro_default, monto_ahorro_default,
                    pin_habilitado, biometria_habilitada, notificaciones_habilitadas
             FROM usuarios
             WHERE id = ?`
          : `SELECT id, nombre, email, moneda, tema, porcentaje_ahorro_default,
                    pin_habilitado, biometria_habilitada, notificaciones_habilitadas
             FROM usuarios
             WHERE id = ?`,
        [usuarioId],
      );
      if (!userRow) {
        throw new Error('El usuario indicado no existe para exportar respaldo.');
      }

      const categories = await queryVisibleCategoriesForUser(this.db, usuarioId);

      const txRows = await this.db.getAllAsync<TransactionRow>(
        `SELECT id, usuario_id, categoria_id, monto, tipo, descripcion,
                ubicacion, fecha_registro, origen, ahorro_asignado
         FROM transacciones
         WHERE usuario_id = ?
         ORDER BY fecha_registro DESC, rowid DESC`,
        [usuarioId],
      );

      const loanRows = await this.db.getAllAsync<LoanRow>(
        `SELECT id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes,
                tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado,
                fecha_creacion, fecha_pactada, observaciones
         FROM prestamos
         WHERE usuario_id = ?
         ORDER BY fecha_creacion DESC, rowid DESC`,
        [usuarioId],
      );

      const paymentRows = await this.db.getAllAsync<LoanPaymentRow>(
        `SELECT a.id, a.prestamo_id, a.monto_abonado, a.fecha_abono, a.nota
         FROM abonos a
         INNER JOIN prestamos p ON p.id = a.prestamo_id
         WHERE p.usuario_id = ?
         ORDER BY a.fecha_abono DESC, a.rowid DESC`,
        [usuarioId],
      );

      const goalRows = await this.db.getAllAsync<SavingsGoalRow>(
        hasV2DesdeDisponible
          ? `SELECT id, usuario_id, titulo, monto_objetivo, monto_actual,
                    monto_desde_disponible, fecha_limite, icono, color
             FROM metas_ahorro
             WHERE usuario_id = ?
             ORDER BY rowid DESC`
          : `SELECT id, usuario_id, titulo, monto_objetivo, monto_actual,
                    fecha_limite, icono, color
             FROM metas_ahorro
             WHERE usuario_id = ?
             ORDER BY rowid DESC`,
        [usuarioId],
      );

      const pendingCols = await this.db.getAllAsync<PragmaTableInfoRow>(
        'PRAGMA table_info(notificaciones_pendientes)',
      );
      const hasPendingUserId = pendingCols.some((c) => c.name === 'usuario_id');

      let pendingRows: PendingNotificationRow[] = [];
      if (includePending) {
        if (hasPendingUserId) {
          pendingRows = await this.db.getAllAsync<PendingNotificationRow>(
            `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada
             FROM notificaciones_pendientes
             WHERE usuario_id = ?
             ORDER BY fecha_detectada DESC, rowid DESC`,
            [usuarioId],
          );
        } else if (usuarioId === DEFAULT_USER_ID) {
          pendingRows = await this.db.getAllAsync<PendingNotificationRow>(
            `SELECT id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada
             FROM notificaciones_pendientes
             ORDER BY fecha_detectada DESC, rowid DESC`,
          );
        }
      }

      const migrationsTable = await this.db.getFirstAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      );
      const migrationRow = migrationsTable
        ? await this.db.getFirstAsync<{ version: number | null }>(
            'SELECT MAX(version) AS version FROM schema_migrations',
          )
        : null;

      const profile = sanitizeProfileForExport({
        id: userRow.id,
        nombre: userRow.nombre,
        email: userRow.email,
        moneda: userRow.moneda,
        tema: userRow.tema,
        porcentaje_ahorro_default: userRow.porcentaje_ahorro_default,
        modo_ahorro_default: userRow.modo_ahorro_default === 'fijo' ? 'fijo' : 'porcentaje',
        monto_ahorro_default: userRow.monto_ahorro_default ?? 0,
        pin_habilitado: Boolean(userRow.pin_habilitado),
        biometria_habilitada: Boolean(userRow.biometria_habilitada),
        notificaciones_habilitadas: Boolean(userRow.notificaciones_habilitadas),
      });

      const transactions: Transaction[] = txRows.map((t) => ({
        id: t.id,
        usuario_id: t.usuario_id,
        categoria_id: t.categoria_id,
        monto: t.monto,
        tipo: t.tipo,
        descripcion: t.descripcion,
        ubicacion: t.ubicacion ?? undefined,
        fecha_registro: t.fecha_registro,
        origen: t.origen,
        ahorro_asignado: t.ahorro_asignado ?? undefined,
      }));

      const loans: Loan[] = loanRows.map((l) => ({
        id: l.id,
        usuario_id: l.usuario_id,
        tipo: l.tipo,
        contacto_nombre: l.contacto_nombre,
        monto_inicial: l.monto_inicial,
        modo_interes: l.modo_interes,
        tasa_o_valor_interes: l.tasa_o_valor_interes,
        total_a_pagar: l.total_a_pagar,
        saldo_pendiente: l.saldo_pendiente,
        estado: l.estado,
        fecha_creacion: l.fecha_creacion,
        fecha_pactada: l.fecha_pactada ?? undefined,
        observaciones: l.observaciones ?? undefined,
      }));

      const loanPayments: LoanPayment[] = paymentRows.map((p) => ({
        id: p.id,
        prestamo_id: p.prestamo_id,
        monto_abonado: p.monto_abonado,
        fecha_abono: p.fecha_abono,
        nota: p.nota ?? undefined,
      }));

      const savingsGoalsWithInternal = goalRows.map((g) => ({
        id: g.id,
        usuario_id: g.usuario_id,
        titulo: g.titulo,
        monto_objetivo: g.monto_objetivo,
        monto_actual: g.monto_actual,
        monto_desde_disponible: g.monto_desde_disponible ?? 0,
        fecha_limite: g.fecha_limite ?? undefined,
        icono: g.icono,
        color: g.color,
      }));

      const savingsGoals: SavingsGoal[] = savingsGoalsWithInternal.map(
        ({ monto_desde_disponible: _internal, ...goal }) => goal,
      );

      const pendingNotifications: PendingNotificationItem[] = pendingRows.map((n) => ({
        id: n.id,
        app_origen: n.app_origen,
        tipo: n.tipo,
        monto: n.monto,
        comercio_o_contacto: n.comercio_o_contacto ?? undefined,
        texto_original: n.texto_original,
        fecha_detectada: n.fecha_detectada,
      }));

      const summary = computeSummaryForBackup(
        transactions,
        loans,
        loanPayments,
        savingsGoalsWithInternal,
        hasV2DesdeDisponible,
      );

      backup = {
        metadata: {
          app: 'Qash',
          format: 'qash-local-backup',
          backupVersion: 1,
          schemaVersion: migrationRow?.version ?? SCHEMA_VERSION,
          exportedAt: options.exportedAt ?? new Date().toISOString(),
        },
        profile,
        categories,
        transactions,
        loans,
        loanPayments,
        savingsGoals,
        pendingNotifications,
        summary,
      };
    });

    return backup;
  }

  async exportDatabaseToJson(options: ExportDatabaseOptions = {}): Promise<string> {
    const payload = await this.buildBackupPayload(options);
    return JSON.stringify(payload, null, options.prettyJson === false ? undefined : 2);
  }

  async exportDatabaseToCsv(options: ExportDatabaseOptions = {}): Promise<string> {
    const payload = await this.buildBackupPayload({
      ...options,
      includePendingNotifications: false,
    });
    const scope = options.csvScope ?? 'ledger';

    if (scope === 'transactions') {
      return exportTransactionsToCsv(payload.transactions, payload.categories);
    }
    if (scope === 'loans') {
      return exportLoansToCsv(payload.loans, payload.loanPayments);
    }
    if (scope === 'savings_goals') {
      return exportSavingsGoalsToCsv(payload.savingsGoals);
    }
    return exportFullLedgerToCsv({
      transactions: payload.transactions,
      categories: payload.categories,
      loans: payload.loans,
      loanPayments: payload.loanPayments,
      savingsGoals: payload.savingsGoals,
    });
  }
}

export function createLocalExportService(db: IQashDatabase): LocalExportService {
  return new LocalExportService(db);
}
