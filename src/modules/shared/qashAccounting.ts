import type {
  AccountingSummary,
  Category,
  Loan,
  LoanPayment,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  Transaction,
  UserProfile,
} from '../../types/models';
import type { TransactionFilters } from '../../types/services';
import { isValidAvatarDataUri, isValidAvatarIcon } from '../../utils/avatarHelper';
import { MAX_SAFE_MONETARY_AMOUNT, parseHumanDateToYmd } from '../../utils/formatters';

const VALID_CURRENCIES = new Set(['COP', 'USD', 'EUR']);
const VALID_THEMES = new Set(['claro', 'oscuro']);
const VALID_TX_TYPES = new Set(['ingreso', 'gasto']);
const VALID_ORIGINS = new Set(['manual', 'notificacion']);
const VALID_LOAN_DIRS = new Set(['por_cobrar', 'por_pagar']);
const VALID_INTEREST_MODES = new Set(['ninguno', 'porcentaje', 'fijo']);
const VALID_LOAN_STATUS = new Set(['pendiente', 'abonado', 'saldado']);
const VALID_NOTIF_SOURCES = new Set(['nequi', 'daviplata', 'bancolombia']);

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isNonNegativeFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isValidProfile(candidate: unknown): candidate is UserProfile {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const p = candidate as Partial<UserProfile>;
  if (
    !isNonEmptyString(p.id) ||
    p.id.length > 80 ||
    typeof p.nombre !== 'string' ||
    p.nombre.length > 120 ||
    typeof p.email !== 'string' ||
    p.email.length > 160
  ) {
    return false;
  }
  if (!p.moneda || !VALID_CURRENCIES.has(p.moneda)) return false;
  if (p.tema !== undefined && !VALID_THEMES.has(p.tema)) return false;
  if (p.pin_codigo !== undefined && typeof p.pin_codigo !== 'string') return false;
  if (p.avatar_icono !== undefined && p.avatar_icono !== '' && !isValidAvatarIcon(p.avatar_icono)) {
    return false;
  }
  if (
    p.avatar_imagen_uri !== undefined &&
    p.avatar_imagen_uri !== '' &&
    !isValidAvatarDataUri(p.avatar_imagen_uri)
  ) {
    return false;
  }
  if (
    p.modo_ahorro_default !== undefined &&
    p.modo_ahorro_default !== 'porcentaje' &&
    p.modo_ahorro_default !== 'fijo'
  ) {
    return false;
  }
  if (
    p.monto_ahorro_default !== undefined &&
    (!isNonNegativeFinite(p.monto_ahorro_default) || p.monto_ahorro_default > MAX_SAFE_MONETARY_AMOUNT)
  ) {
    return false;
  }
  if (
    typeof p.porcentaje_ahorro_default !== 'number' ||
    !Number.isFinite(p.porcentaje_ahorro_default) ||
    p.porcentaje_ahorro_default < 0 ||
    p.porcentaje_ahorro_default > 100
  ) {
    return false;
  }
  if (
    typeof p.pin_habilitado !== 'boolean' ||
    typeof p.biometria_habilitada !== 'boolean' ||
    typeof p.notificaciones_habilitadas !== 'boolean'
  ) {
    return false;
  }
  return true;
}

function isValidCategory(c: unknown): c is Category {
  if (!c || typeof c !== 'object') return false;
  const item = c as Partial<Category>;
  return (
    isNonEmptyString(item.id) &&
    typeof item.nombre === 'string' &&
    Boolean(item.tipo && VALID_TX_TYPES.has(item.tipo)) &&
    typeof item.icono === 'string' &&
    typeof item.color === 'string'
  );
}

function isValidTransaction(t: unknown): t is Transaction {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
  const item = t as Partial<Transaction>;
  if (
    !isNonEmptyString(item.id) ||
    !isNonEmptyString(item.usuario_id) ||
    !isNonEmptyString(item.categoria_id) ||
    !isPositiveFinite(item.monto) ||
    !item.tipo ||
    !VALID_TX_TYPES.has(item.tipo) ||
    typeof item.descripcion !== 'string' ||
    typeof item.fecha_registro !== 'string' ||
    !item.origen ||
    !VALID_ORIGINS.has(item.origen)
  ) {
    return false;
  }
  if (typeof item.ahorro_asignado === 'number') {
    if (!Number.isFinite(item.ahorro_asignado) || item.ahorro_asignado < 0 || item.ahorro_asignado > item.monto) {
      return false;
    }
    if (item.tipo === 'gasto' && item.ahorro_asignado > 0) {
      return false;
    }
  }
  return true;
}

function isValidLoan(l: unknown): l is Loan {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
  const item = l as Partial<Loan>;
  if (
    !isNonEmptyString(item.id) ||
    !isNonEmptyString(item.usuario_id) ||
    !item.tipo ||
    !VALID_LOAN_DIRS.has(item.tipo) ||
    typeof item.contacto_nombre !== 'string' ||
    !isPositiveFinite(item.monto_inicial) ||
    !item.modo_interes ||
    !VALID_INTEREST_MODES.has(item.modo_interes) ||
    !isNonNegativeFinite(item.tasa_o_valor_interes) ||
    !isPositiveFinite(item.total_a_pagar) ||
    !isNonNegativeFinite(item.saldo_pendiente) ||
    !item.estado ||
    !VALID_LOAN_STATUS.has(item.estado) ||
    typeof item.fecha_creacion !== 'string'
  ) {
    return false;
  }
  if (item.total_a_pagar < item.monto_inicial || item.saldo_pendiente > item.total_a_pagar) {
    return false;
  }
  if (item.estado === 'saldado' && item.saldo_pendiente !== 0) {
    return false;
  }
  if (item.estado !== 'saldado' && item.saldo_pendiente <= 0) {
    return false;
  }
  return true;
}

function isValidLoanPayment(p: unknown): p is LoanPayment {
  if (!p || typeof p !== 'object') return false;
  const item = p as Partial<LoanPayment>;
  return (
    isNonEmptyString(item.id) &&
    isNonEmptyString(item.prestamo_id) &&
    isPositiveFinite(item.monto_abonado) &&
    typeof item.fecha_abono === 'string'
  );
}

function isValidSavingsGoal(g: unknown): g is SavingsGoal {
  if (!g || typeof g !== 'object') return false;
  const item = g as Partial<SavingsGoal>;
  return (
    isNonEmptyString(item.id) &&
    isNonEmptyString(item.usuario_id) &&
    typeof item.titulo === 'string' &&
    isPositiveFinite(item.monto_objetivo) &&
    isNonNegativeFinite(item.monto_actual) &&
    typeof item.icono === 'string' &&
    typeof item.color === 'string'
  );
}

function isValidPendingNotification(n: unknown): n is PendingNotificationItem {
  if (!n || typeof n !== 'object') return false;
  const item = n as Partial<PendingNotificationItem>;
  return (
    isNonEmptyString(item.id) &&
    Boolean(item.app_origen && VALID_NOTIF_SOURCES.has(item.app_origen)) &&
    Boolean(item.tipo && VALID_TX_TYPES.has(item.tipo)) &&
    isPositiveFinite(item.monto) &&
    typeof item.texto_original === 'string' &&
    typeof item.fecha_detectada === 'string'
  );
}

/**
 * Adaptador temporal de cálculos para Módulo B.
 * Valida estrictamente tipos, booleanos, enums y números finitos antes de hidratar.
 */
export function isValidSnapshot(value: unknown): value is QashSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<QashSnapshot>;
  if (!isValidProfile(candidate.profile)) return false;
  if (
    !Array.isArray(candidate.categories) ||
    !Array.isArray(candidate.transactions) ||
    !Array.isArray(candidate.loans) ||
    !Array.isArray(candidate.loanPayments) ||
    !Array.isArray(candidate.savingsGoals) ||
    !Array.isArray(candidate.pendingNotifications)
  ) {
    return false;
  }

  const profileId = candidate.profile.id;
  return (
    candidate.categories.every(isValidCategory) &&
    candidate.transactions.every(
      (tx) =>
        isValidTransaction(tx) &&
        tx.usuario_id === profileId &&
        tx.monto <= MAX_SAFE_MONETARY_AMOUNT,
    ) &&
    candidate.loans.every(
      (loan) =>
        isValidLoan(loan) &&
        loan.usuario_id === profileId &&
        loan.monto_inicial <= MAX_SAFE_MONETARY_AMOUNT &&
        loan.total_a_pagar <= MAX_SAFE_MONETARY_AMOUNT * 2,
    ) &&
    candidate.loanPayments.every(
      (pay) => isValidLoanPayment(pay) && pay.monto_abonado <= MAX_SAFE_MONETARY_AMOUNT * 2,
    ) &&
    candidate.savingsGoals.every(
      (goal) =>
        isValidSavingsGoal(goal) &&
        goal.usuario_id === profileId &&
        goal.monto_objetivo <= MAX_SAFE_MONETARY_AMOUNT &&
        goal.monto_actual <= MAX_SAFE_MONETARY_AMOUNT,
    ) &&
    candidate.pendingNotifications.every(
      (notif) => isValidPendingNotification(notif) && notif.monto <= MAX_SAFE_MONETARY_AMOUNT,
    )
  );
}

/**
 * Calcula el resumen financiero garantizando que los préstamos por cobrar
 * pendientes NO inflen el saldo disponible hasta registrar abonos o saldarlos.
 */
export function computeAccountingSummary(snapshot: QashSnapshot): AccountingSummary {
  let total_ingresos = 0;
  let total_gastos = 0;
  let ahorro_desde_ingresos = 0;

  for (const tx of snapshot.transactions) {
    const safeMonto = Number.isFinite(tx.monto) && tx.monto > 0 ? tx.monto : 0;
    if (tx.tipo === 'ingreso') {
      total_ingresos += safeMonto;
      const safeAhorro = Number.isFinite(tx.ahorro_asignado) ? (tx.ahorro_asignado ?? 0) : 0;
      ahorro_desde_ingresos += Math.min(safeMonto, Math.max(0, safeAhorro));
    } else {
      total_gastos += safeMonto;
    }
  }

  const paymentsByLoan = new Map<string, number>();
  for (const payment of snapshot.loanPayments) {
    const safeAbono =
      Number.isFinite(payment.monto_abonado) && payment.monto_abonado > 0
        ? payment.monto_abonado
        : 0;
    paymentsByLoan.set(
      payment.prestamo_id,
      (paymentsByLoan.get(payment.prestamo_id) ?? 0) + safeAbono,
    );
  }

  let netLoansCash = 0;
  let total_por_cobrar = 0;
  let total_por_pagar = 0;

  for (const loan of snapshot.loans) {
    const paid = paymentsByLoan.get(loan.id) ?? 0;
    const initial = Number.isFinite(loan.monto_inicial) ? loan.monto_inicial : 0;
    const pending = Number.isFinite(loan.saldo_pendiente) ? loan.saldo_pendiente : 0;
    if (loan.tipo === 'por_cobrar') {
      netLoansCash += -initial + paid;
      if (loan.estado !== 'saldado') {
        total_por_cobrar += pending;
      }
    } else {
      netLoansCash += initial - paid;
      if (loan.estado !== 'saldado') {
        total_por_pagar += pending;
      }
    }
  }

  const totalEnMetas = snapshot.savingsGoals.reduce(
    (acc, g) => acc + (Number.isFinite(g.monto_actual) ? Math.max(0, g.monto_actual) : 0),
    0,
  );
  const trasladosAdicionales = Math.max(0, totalEnMetas - ahorro_desde_ingresos);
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
 * Calcula si una meta nueva o aporte adicional cabe dentro de la reserva de ahorro libre
 * más el saldo disponible actual (consistente con el motor SQLite A3).
 */
export function computeGoalFundingCapacity(
  snapshot: QashSnapshot,
  requestedAmount: number,
): {
  ok: boolean;
  fromReserve: number;
  fromAvailable: number;
  freeReserve: number;
  availableBalance: number;
} {
  let ahorroDesdeIngresos = 0;
  for (const tx of snapshot.transactions) {
    if (tx.tipo === 'ingreso') {
      const safeMonto = Number.isFinite(tx.monto) && tx.monto > 0 ? tx.monto : 0;
      const safeAhorro = Number.isFinite(tx.ahorro_asignado) ? (tx.ahorro_asignado ?? 0) : 0;
      ahorroDesdeIngresos += Math.min(safeMonto, Math.max(0, safeAhorro));
    }
  }
  const totalEnMetas = snapshot.savingsGoals.reduce(
    (acc, g) => acc + (Number.isFinite(g.monto_actual) ? Math.max(0, g.monto_actual) : 0),
    0,
  );
  const freeReserve = Math.max(0, ahorroDesdeIngresos - totalEnMetas);
  const summary = computeAccountingSummary(snapshot);
  const safeRequested = Number.isFinite(requestedAmount) && requestedAmount > 0 ? requestedAmount : 0;
  const fromReserve = Math.min(safeRequested, freeReserve);
  const fromAvailable = safeRequested - fromReserve;

  return {
    ok: fromAvailable <= summary.saldo_disponible,
    fromReserve,
    fromAvailable,
    freeReserve,
    availableBalance: summary.saldo_disponible,
  };
}

export function applyLoanPayment(
  loan: Loan,
  existingPayments: LoanPayment[],
  newPayment: LoanPayment,
): Loan {
  const totalPaid =
    existingPayments
      .filter((p) => p.prestamo_id === loan.id)
      .reduce((sum, p) => sum + p.monto_abonado, 0) + newPayment.monto_abonado;

  const saldo_pendiente = Math.max(0, Math.round(loan.total_a_pagar - totalPaid));
  const estado: Loan['estado'] =
    saldo_pendiente === 0 ? 'saldado' : totalPaid > 0 ? 'abonado' : 'pendiente';

  return {
    ...loan,
    saldo_pendiente,
    estado,
  };
}

function parseFilterBoundaryMs(raw: string, endOfDay: boolean): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalizedYmd = parseHumanDateToYmd(trimmed);
  if (normalizedYmd) {
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedYmd);
    if (ymd) {
      const year = Number(ymd[1]);
      const month = Number(ymd[2]);
      const day = Number(ymd[3]);
      const dt = endOfDay
        ? new Date(year, month - 1, day, 23, 59, 59, 999)
        : new Date(year, month - 1, day, 0, 0, 0, 0);
      return Number.isNaN(dt.getTime()) ? null : dt.getTime();
    }
  }
  const dt = new Date(trimmed);
  return Number.isNaN(dt.getTime()) ? null : dt.getTime();
}

export function filterTransactionsList(
  transactions: Transaction[],
  filters: TransactionFilters,
  categories: Category[] = [],
): Transaction[] {
  const query = filters.query?.trim().toLowerCase() ?? '';
  const digitsQuery = query.replace(/[^\d]/g, '');
  const isNumericQuery = digitsQuery.length > 0 && /^[\d.,$\s-]+$/.test(query);
  const categoryNameMap = new Map(categories.map((c) => [c.id, c.nombre.toLowerCase()]));
  const desdeMs = filters.desde ? parseFilterBoundaryMs(filters.desde, false) : null;
  const hastaMs = filters.hasta ? parseFilterBoundaryMs(filters.hasta, true) : null;

  return transactions
    .filter((tx) => {
      if (filters.tipo && filters.tipo !== 'todos' && tx.tipo !== filters.tipo) {
        return false;
      }
      if (filters.categoria_id && tx.categoria_id !== filters.categoria_id) {
        return false;
      }
      const txMs = new Date(tx.fecha_registro).getTime();
      if (desdeMs !== null && (!Number.isFinite(txMs) || txMs < desdeMs)) {
        return false;
      }
      if (hastaMs !== null && (!Number.isFinite(txMs) || txMs > hastaMs)) {
        return false;
      }
      if (query) {
        const desc = tx.descripcion.toLowerCase();
        const loc = (tx.ubicacion ?? '').toLowerCase();
        const catName = categoryNameMap.get(tx.categoria_id) ?? '';
        const amountStr = String(tx.monto);
        const matchesAmount = isNumericQuery && amountStr.includes(digitsQuery);
        return (
          desc.includes(query) ||
          loc.includes(query) ||
          catName.includes(query) ||
          matchesAmount
        );
      }
      return true;
    })
    .sort((a, b) => new Date(b.fecha_registro).getTime() - new Date(a.fecha_registro).getTime());
}
