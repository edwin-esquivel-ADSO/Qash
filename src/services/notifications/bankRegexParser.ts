import type { BankNotificationSource, TransactionType } from '../../types/models';

/**
 * Paquetes Android oficiales de billeteras y bancos colombianos soportados on-device.
 * Construido sin prototipo para impedir colisiones de propiedades heredadas.
 */
export const SUPPORTED_BANK_PACKAGES: Readonly<Record<string, BankNotificationSource>> =
  Object.freeze(
    Object.assign(Object.create(null) as Record<string, BankNotificationSource>, {
      'com.nequi.MobileApp': 'nequi',
      'com.davivienda.daviplataapp': 'daviplata',
      'com.todo1.mobile': 'bancolombia',
      'com.bancolombia.alamano': 'bancolombia',
    }),
  );

export const MAX_PARSER_TITLE_LENGTH = 150;
export const MAX_PARSER_TEXT_LENGTH = 600;
export const MAX_COUNTERPARTY_LENGTH = 80;
export const MAX_SAFE_BANK_AMOUNT = 1_000_000_000_000;
export const MAX_EPOCH_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export interface BankNotificationParseInput {
  sourceApp?: BankNotificationSource;
  packageName?: string;
  title?: string;
  text: string;
  timestamp?: number;
  dedupeKey?: string;
}

/**
 * Resultado normalizado del parser Regex on-device alineado con `docs/regex_bancos.md`.
 */
export interface ParsedBankNotification {
  sourceApp: BankNotificationSource;
  packageName?: string;
  type: TransactionType;
  amount: number;
  counterpartyOrPlace?: string;
  rawTimestamp: number;
  detectedAtIso: string;
  originalText: string;
  dedupeKey?: string;
}

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const VALID_DEDUPE_KEY_RE = /^[a-zA-Z0-9:_-]{8,128}$/;

/**
 * Reglas Regex documentadas para exclusión de falsos positivos (OTP, rechazos, promociones).
 * Se aplican sobre texto previamente acotado en longitud (<= 600 caracteres) para evitar ReDoS.
 */
const REJECTED_OR_FAILED_TX_RE =
  /\b(?:rechazad[oa]|fallid[oa]|denegad[oa]|declinad[oa]|anulad[oa]|cancelad[oa]|reversad[oa]|no pudimos|no se pudo|transaccion no exitosa|error en la transaccion|sin fondos|fondos insuficientes|saldo insuficiente|cupo insuficiente|bloquead[oa]|pendiente de aprobacion|intento de compra)\b/i;

const SECURITY_OR_OTP_RE =
  /\b(?:codigo de seguridad|clave dinamica|clave temporal|codigo temporal|codigo de verificacion|codigo de confirmacion|codigo de autorizacion|codigo unico|clave de verificacion|otp|tu otp|codigo otp|token de seguridad|no compartas este codigo)\b/i;

const PROMOTIONAL_NOTICE_RE =
  /\b(?:solicita tu credito|te prestamos hasta|preaprobado|aprovecha esta|gran descuento|descuento del \d|promocion exclusiva)\b/i;

/**
 * Patrones de clasificación de INGRESOS (`tipo = 'ingreso'`) por billetera/banco:
 * - Nequi: "Recibiste $50.000 de Maria", "Te enviaron $120.000", "Recargaste tu Nequi por $30.000".
 * - Daviplata: "Te pasaron $40.000 de Laura", "Recibiste un abono de $95.000".
 * - Bancolombia / A la Mano: "Transferencia de CARLOS RUIZ por $250.000 a su cta", "Abono nomina por $1.800.000".
 * Se evalúan antes que los patrones de gasto para desambiguar "te enviaron" vs "enviaste".
 */
const INCOME_PATTERNS: readonly RegExp[] = [
  /\bte\s+(?:enviaron|pasaron|transfirieron|consignaron|pagaron|abonaron)\b/i,
  /\b(?:recibiste|te\s+llego|llego\s+plata|ingreso\s+de|transferencia\s+recibida)\b/i,
  /\b(?:abono\s+(?:de\s+nomina|recibido|a\s+tu\s+cuenta|a\s+su\s+cuenta|por|de)|consignacion\s+(?:recibida|exitosa|por)|reembolso\s+por|devolucion\s+por)\b/i,
  /\brecarg(?:a(?:ste)?)\s+(?:exitosa\s+)?(?:a\s+)?tu\s+(?:nequi|daviplata|cuenta)\b/i,
  /\btransferencia\s+de\s+(?!(?:tu|su|cta|cuenta)\b)[a-z0-9\s]{2,45}\s+por\b/i,
  /\b(?:en|a)\s+tu\s+(?:nequi|daviplata)\b.*\brecibiste\b/i,
];

/**
 * Patrones de clasificación de GASTOS (`tipo = 'gasto'`) por billetera/banco:
 * - Nequi: "Enviaste $15.000 a Juan", "Pagaste $22.500 en D1", "Retiraste $100.000".
 * - Daviplata: "Pasaste $30.000 a Juan", "Compra exitosa por $28.500 en Ara", "Retiro exitoso por $200.000".
 * - Bancolombia: "Compra por $45.000 en EXITO", "Pago PSE por $64.200 en ENEL", "Transferencia por $150.000 desde cta".
 */
const EXPENSE_PATTERNS: readonly RegExp[] = [
  /\b(?:enviaste|pagaste|retiraste|pasaste|transferiste|compraste|recargaste|debitaste)\b/i,
  /\b(?:compra\s+(?:exitosa\s+)?(?:por|con|en)|pago\s+(?:exitoso\s+)?(?:pse|qr|por|en|de\s+(?:factura|servicios))|retiro\s+(?:exitoso\s+)?(?:en|por)|transferencia\s+(?:exitosa\s+)?por|transferencia\s+desde\s+cta|envio\s+(?:exitoso\s+)?(?:por|de)|debito\s+(?:automatico\s+)?por|avance\s+por)\b/i,
];

/**
 * Captura el primer monto monetario con prefijo explícito ($ / COP / USD / EUR / pesos)
 * o contexto `por <monto>` / `valor <monto>`, evitando confundir horas, fechas o *1234.
 */
const CURRENCY_AMOUNT_RE =
  /(?:\$|\b(?:cop|usd|eur|pesos)\b)\s*([0-9][0-9.,]{0,20})/gi;
const CONTEXT_AMOUNT_RE =
  /\b(?:por|valor(?:\s+de)?|monto(?:\s+de)?)\s+(?:\$|\b(?:cop|usd|eur|pesos)\b)?\s*([0-9][0-9.,]{1,20})\b/gi;
const SALDO_PREFIX_RE =
  /\bsaldo(?:\s+(?:actual|disponible|total|anterior|nuevo|restante))?(?:\s+es)?(?:\s+de)?[\s:=]*$/i;

/**
 * Patrones acotados (sin cuantificadores anidados) para extraer comercio o contraparte.
 */
const EXPENSE_COUNTERPARTY_RE =
  /\b(?:en|a|para|hacia)\s+(?!\$|cop\b|usd\b|eur\b|\d+(?:[.,]\d+)?\b|(?:tu|su)\s+(?:nequi|daviplata|cuenta|cta)\b)([^.!?\n]{2,90})/i;
const INCOME_COUNTERPARTY_RE =
  /\b(?:de|desde)\s+(?!\$|cop\b|usd\b|eur\b|\d+(?:[.,]\d+)?\b|(?:tu|su)\s+(?:nequi|daviplata|cuenta|cta)\b)([^.!?\n]{2,90})/i;
const TRAILING_METADATA_RE =
  /\s+(?:por\s+\$|\$|cop\b|con\s+tarjeta|con\s+tu|desde\s+(?:cta|cuenta|tu|su)|a\s+(?:tu|su)\s+(?:cta|cuenta|nequi|daviplata)|en\s+tu\s+(?:nequi|daviplata)|el\s+\d{1,2}[/-]\d{1,2}|hora\s+\d{1,2}[:h]|ref\.?|cod\.?|apro\.?|saldo|disponible|tarjeta\b|\*\d{3,4}).*$/i;
const GENERIC_PLACEHOLDER_RE =
  /^(?:tu\s+nequi|tu\s+daviplata|tu\s+cuenta|su\s+cuenta|cta|cuenta|tarjeta|pse|qr)$/i;

function sanitizeParserText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .slice(0, maxLen * 3)
    .replace(CONTROL_AND_BIDI_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function foldForMatch(text: string): string {
  return text.normalize('NFD').replace(COMBINING_MARKS_RE, '');
}

/**
 * Normaliza montos colombianos e internacionales:
 * - "15.000", "1.800.000", "45,000", "45.000,00", "45,000.50", "125000"
 * - Rechaza mezclas inconsistentes como "1,23.4,5" o montos <= 0 / > MAX_SAFE_BANK_AMOUNT.
 */
export function normalizeColombianMonetaryAmount(rawToken: string): number | null {
  if (typeof rawToken !== 'string' || rawToken.length > 64) {
    return null;
  }
  let token = rawToken.trim();
  let end = token.length;
  while (end > 0 && (token.charCodeAt(end - 1) === 46 || token.charCodeAt(end - 1) === 44)) {
    end -= 1;
  }
  token = token.slice(0, end);
  if (!token || !/^[\d.,]+$/.test(token)) {
    return null;
  }

  const hasComma = token.includes(',');
  const hasDot = token.includes('.');
  let standardNumeric = token;

  if (hasComma && hasDot) {
    const lastComma = token.lastIndexOf(',');
    const lastDot = token.lastIndexOf('.');
    if (lastComma > lastDot) {
      // Formato colombiano con decimales: 45.000,50
      const [intPart, decPart] = [token.slice(0, lastComma), token.slice(lastComma + 1)];
      if (!/^\d{1,2}$/.test(decPart)) return null;
      if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(intPart)) return null;
      standardNumeric = `${intPart.replace(/\./g, '')}.${decPart}`;
    } else {
      // Formato internacional con decimales: 45,000.50
      const [intPart, decPart] = [token.slice(0, lastDot), token.slice(lastDot + 1)];
      if (!/^\d{1,2}$/.test(decPart)) return null;
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(intPart)) return null;
      standardNumeric = `${intPart.replace(/,/g, '')}.${decPart}`;
    }
  } else if (hasComma) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(token)) {
      standardNumeric = token.replace(/,/g, '');
    } else if (/^\d+,\d{1,2}$/.test(token)) {
      standardNumeric = token.replace(',', '.');
    } else {
      return null;
    }
  } else if (hasDot) {
    if (/^\d{1,3}(?:\.\d{3})+$/.test(token)) {
      standardNumeric = token.replace(/\./g, '');
    } else if (/^\d+\.\d{1,2}$/.test(token)) {
      standardNumeric = token;
    } else {
      return null;
    }
  }

  const parsed = Number.parseFloat(standardNumeric);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  const rounded = Math.round(parsed);
  if (!Number.isSafeInteger(rounded) || rounded <= 0 || rounded > MAX_SAFE_BANK_AMOUNT) {
    return null;
  }
  return rounded;
}

function resolveSourceApp(input: BankNotificationParseInput): BankNotificationSource | null {
  if (input.packageName !== undefined && typeof input.packageName !== 'string') {
    return null;
  }
  const pkg = typeof input.packageName === 'string' ? input.packageName.trim() : '';
  if (pkg) {
    if (!Object.prototype.hasOwnProperty.call(SUPPORTED_BANK_PACKAGES, pkg)) {
      return null;
    }
    const mapped = SUPPORTED_BANK_PACKAGES[pkg];
    if (input.sourceApp !== undefined && input.sourceApp !== mapped) {
      return null;
    }
    return mapped;
  }

  if (
    input.sourceApp === 'nequi' ||
    input.sourceApp === 'daviplata' ||
    input.sourceApp === 'bancolombia'
  ) {
    return input.sourceApp;
  }
  return null;
}

function resolveTimestampMs(rawTimestamp: unknown): number {
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
    const truncated = Math.trunc(rawTimestamp);
    if (truncated > 0 && truncated <= MAX_EPOCH_MS) {
      return truncated;
    }
  }
  return Date.now();
}

function classifyTransactionType(foldedText: string): TransactionType | null {
  for (const pattern of INCOME_PATTERNS) {
    if (pattern.test(foldedText)) {
      return 'ingreso';
    }
  }
  for (const pattern of EXPENSE_PATTERNS) {
    if (pattern.test(foldedText)) {
      return 'gasto';
    }
  }
  return null;
}

function isPrecededBySaldoOrNegative(slice: string, matchIndex: number): boolean {
  const lookbackStart = Math.max(0, matchIndex - 50);
  const before = foldForMatch(slice.slice(lookbackStart, matchIndex));
  if (/-\s*$/.test(before)) {
    return true;
  }
  return SALDO_PREFIX_RE.test(before);
}

function extractPrimaryAmount(cleanText: string): number | null {
  const currencyRegex = new RegExp(CURRENCY_AMOUNT_RE.source, 'gi');
  let currencyMatch = currencyRegex.exec(cleanText);
  while (currencyMatch !== null) {
    if (!isPrecededBySaldoOrNegative(cleanText, currencyMatch.index)) {
      const amt = normalizeColombianMonetaryAmount(currencyMatch[1]);
      if (amt !== null) return amt;
    }
    currencyMatch = currencyRegex.exec(cleanText);
  }

  const contextRegex = new RegExp(CONTEXT_AMOUNT_RE.source, 'gi');
  let contextMatch = contextRegex.exec(cleanText);
  while (contextMatch !== null) {
    const token = contextMatch[1];
    const afterIdx = contextMatch.index + contextMatch[0].length;
    const nextChar = cleanText.charAt(afterIdx);
    if (
      nextChar !== ':' &&
      nextChar !== '/' &&
      !isPrecededBySaldoOrNegative(cleanText, contextMatch.index)
    ) {
      const amt = normalizeColombianMonetaryAmount(token);
      if (amt !== null) return amt;
    }
    contextMatch = contextRegex.exec(cleanText);
  }

  return null;
}

function cleanCounterpartyFragment(rawFragment: string): string | undefined {
  let candidate = rawFragment.replace(TRAILING_METADATA_RE, '');
  candidate = candidate.replace(/^[\s:,-]+|[\s:.,;!?-]+$/g, '').trim();
  if (!candidate || candidate.length < 2) {
    return undefined;
  }
  if (/^\d+$/.test(candidate)) {
    return undefined;
  }
  if (GENERIC_PLACEHOLDER_RE.test(foldForMatch(candidate))) {
    return undefined;
  }
  return candidate.slice(0, MAX_COUNTERPARTY_LENGTH);
}

function extractCounterparty(cleanText: string, type: TransactionType): string | undefined {
  // En Bancolombia "Transferencia de CARLOS RUIZ por $250.000"
  if (type === 'ingreso') {
    const passiveBancolombia =
      /\btransferencia\s+de\s+([^.!?\n]{2,60}?)\s+por\b/i.exec(cleanText);
    if (passiveBancolombia) {
      const cleaned = cleanCounterpartyFragment(passiveBancolombia[1]);
      if (cleaned) return cleaned;
    }
    const match = INCOME_COUNTERPARTY_RE.exec(cleanText);
    if (match) {
      const cleaned = cleanCounterpartyFragment(match[1]);
      if (cleaned) return cleaned;
    }
    return undefined;
  }

  // En gastos, evitar que "a tu cuenta" tape "en Exito" o "a Juan"
  const match = EXPENSE_COUNTERPARTY_RE.exec(cleanText);
  if (match) {
    const cleaned = cleanCounterpartyFragment(match[1]);
    if (cleaned) return cleaned;
  }
  return undefined;
}

/**
 * Parsea de forma 100% local (on-device) el texto de una notificación bancaria colombiana
 * (Nequi, Daviplata o Bancolombia / A la Mano), retornando `null` ante mensajes OTP,
 * promocionales, transacciones rechazadas, paquetes fuera de lista blanca o formatos inválidos.
 */
export function parseBankNotification(
  input: BankNotificationParseInput,
): ParsedBankNotification | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }

  const sourceApp = resolveSourceApp(input);
  if (!sourceApp) {
    return null;
  }

  const cleanTitle = sanitizeParserText(input.title, MAX_PARSER_TITLE_LENGTH);
  const cleanBody = sanitizeParserText(input.text, MAX_PARSER_TEXT_LENGTH);
  if (!cleanBody) {
    return null;
  }

  const combinedText =
    cleanTitle && !cleanBody.toLowerCase().startsWith(cleanTitle.toLowerCase())
      ? `${cleanTitle}: ${cleanBody}`
      : cleanBody;
  const boundedText = combinedText.slice(0, MAX_PARSER_TEXT_LENGTH);
  const foldedBody = foldForMatch(cleanBody);
  const foldedCombined = foldForMatch(boundedText);

  if (
    REJECTED_OR_FAILED_TX_RE.test(foldedCombined) ||
    SECURITY_OR_OTP_RE.test(foldedCombined) ||
    PROMOTIONAL_NOTICE_RE.test(foldedCombined)
  ) {
    return null;
  }

  const txType = classifyTransactionType(foldedBody) ?? classifyTransactionType(foldedCombined);
  if (!txType) {
    return null;
  }

  const amount = extractPrimaryAmount(cleanBody) ?? extractPrimaryAmount(boundedText);
  if (amount === null) {
    return null;
  }

  const counterparty = extractCounterparty(cleanBody, txType);
  const rawTimestamp = resolveTimestampMs(input.timestamp);
  const dedupeKey =
    typeof input.dedupeKey === 'string' && VALID_DEDUPE_KEY_RE.test(input.dedupeKey.trim())
      ? input.dedupeKey.trim()
      : undefined;

  const trimmedPkg = typeof input.packageName === 'string' ? input.packageName.trim() : '';
  return {
    sourceApp,
    packageName: trimmedPkg || undefined,
    type: txType,
    amount,
    counterpartyOrPlace: counterparty,
    rawTimestamp,
    detectedAtIso: new Date(rawTimestamp).toISOString(),
    originalText: cleanBody,
    dedupeKey,
  };
}
