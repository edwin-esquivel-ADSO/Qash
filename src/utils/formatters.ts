import type {
  Category,
  CategoryBreakdownItem,
  CurrencyCode,
  LoanInterestMode,
  Transaction,
} from '../types/models';

const CURRENCY_CONFIG: Record<CurrencyCode, { symbol: string; locale: string }> = {
  COP: { symbol: '$', locale: 'es-CO' },
  USD: { symbol: 'US$', locale: 'en-US' },
  EUR: { symbol: '€', locale: 'es-ES' },
};

export function formatCurrency(amount: number, currency: CurrencyCode = 'COP'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const { symbol } = CURRENCY_CONFIG[currency] ?? CURRENCY_CONFIG.COP;
  const absFormatted = Math.round(Math.abs(safe))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return safe < 0 ? `-${symbol}${absFormatted}` : `${symbol}${absFormatted}`;
}

export function parseAmountInput(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('-')) {
    return 0;
  }
  let normalized = trimmed.replace(/[^\d.,]/g, '');
  if (!normalized) {
    return 0;
  }

  const hasComma = normalized.includes(',');
  const hasDot = normalized.includes('.');

  if (hasComma && hasDot) {
    if (normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = normalized.split(',');
    if (parts.length > 2) {
      if (parts[0].length > 0 && parts.slice(1).every((p) => p.length === 3)) {
        normalized = normalized.replace(/,/g, '');
      } else {
        return 0;
      }
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length > 0) {
      normalized = normalized.replace(',', '');
    } else {
      normalized = normalized.replace(',', '.');
    }
  } else if (hasDot) {
    const parts = normalized.split('.');
    if (parts.length > 2) {
      if (parts[0].length > 0 && parts.slice(1).every((p) => p.length === 3)) {
        normalized = normalized.replace(/\./g, '');
      } else {
        return 0;
      }
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length > 0) {
      normalized = normalized.replace(/\./g, '');
    }
  }

  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.round(parsed);
}

/**
 * Valida una fecha calendario estricta en formato YYYY-MM-DD (sin desbordamiento de días/meses).
 */
export function isValidYmdDate(raw: string): boolean {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Valida una fecha manual ingresada (YYYY-MM-DD o ISO-8601) y retorna su ISO normalizado, o null si es inválida.
 */
export function parseStrictDateInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (!isValidYmdDate(trimmed)) return null;
    const [y, m, d] = trimmed.split('-').map(Number);
    return new Date(y, m - 1, d, 12, 0, 0, 0).toISOString();
  }

  const isoPrefix = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(
    trimmed,
  );
  if (!isoPrefix) return null;
  if (!isValidYmdDate(isoPrefix[1])) return null;

  const hour = Number(isoPrefix[2]);
  const minute = Number(isoPrefix[3]);
  const second = isoPrefix[4] !== undefined ? Number(isoPrefix[4]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const parsed = new Date(trimmed.includes(' ') ? trimmed.replace(' ', 'T') : trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function isValidEmail(raw: string): boolean {
  const trimmed = raw.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function formatShortDate(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} · ${hours}:${minutes}`;
}

export function calculateLoanTotal(
  principal: number,
  mode: LoanInterestMode,
  rateOrFixed: number = 0,
): number {
  const base = Math.max(0, Number.isFinite(principal) ? principal : 0);
  const val = Math.max(0, Number.isFinite(rateOrFixed) ? rateOrFixed : 0);
  if (mode === 'porcentaje') {
    return Math.round(base + (base * val) / 100);
  }
  if (mode === 'fijo') {
    return Math.round(base + val);
  }
  return Math.round(base);
}

export function buildExpenseBreakdown(
  transactions: Transaction[],
  categories: Category[],
): CategoryBreakdownItem[] {
  const expenses = transactions.filter((t) => t.tipo === 'gasto');
  const grandTotal = expenses.reduce((sum, t) => sum + t.monto, 0);
  if (grandTotal <= 0) {
    return [];
  }

  const byCategory = new Map<string, number>();
  for (const tx of expenses) {
    byCategory.set(tx.categoria_id, (byCategory.get(tx.categoria_id) ?? 0) + tx.monto);
  }

  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const items: CategoryBreakdownItem[] = [];

  for (const [catId, total] of byCategory.entries()) {
    const categoria = categoryMap.get(catId) ?? {
      id: catId,
      nombre: 'Otros',
      tipo: 'gasto' as const,
      icono: 'pricetag-outline',
      color: '#64748B',
    };
    items.push({
      categoria,
      total,
      porcentaje: Math.round((total / grandTotal) * 100),
    });
  }

  return items.sort((a, b) => b.total - a.total);
}
