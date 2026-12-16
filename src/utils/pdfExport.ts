import type {
  AccountingSummary,
  CurrencyCode,
  ExportPeriod,
  Loan,
  LoanPayment,
  QashSnapshot,
  SavingsGoal,
  Transaction,
} from '../types/models';
import { computeAccountingSummary } from '../modules/shared/qashAccounting';
import { formatCurrency, formatLocalYmd, formatShortDate } from './formatters';

function safeTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export interface ExportPeriodBounds {
  period: ExportPeriod;
  label: string;
  startMs: number | null;
  endMs: number | null;
}

export interface FilteredExportData {
  bounds: ExportPeriodBounds;
  transactions: Transaction[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  savingsGoals: SavingsGoal[];
  totalRecords: number;
}

export interface GeneratedPdfReport {
  bytes: Uint8Array;
  filename: string;
  summaryText: string;
  totalRecords: number;
  periodLabel: string;
}

export function getExportPeriodBounds(
  period: ExportPeriod = 'todo',
  referenceDate: Date = new Date(),
): ExportPeriodBounds {
  if (period === 'todo') {
    return { period, label: 'Historial completo', startMs: null, endMs: null };
  }

  const end = new Date(referenceDate);
  end.setHours(23, 59, 59, 999);
  const endMs = end.getTime();

  const start = new Date(referenceDate);
  start.setHours(0, 0, 0, 0);

  if (period === 'hoy') {
    return { period, label: 'Solo hoy', startMs: start.getTime(), endMs };
  }
  if (period === 'semana') {
    start.setDate(start.getDate() - 6);
    return { period, label: 'Últimos 7 días', startMs: start.getTime(), endMs };
  }

  start.setDate(1);
  return { period, label: 'Mes actual', startMs: start.getTime(), endMs };
}

function isIsoWithinBounds(isoDate: string | undefined, startMs: number | null, endMs: number | null): boolean {
  if (startMs === null || endMs === null) return true;
  if (!isoDate) return false;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return false;
  return parsed >= startMs && parsed <= endMs;
}

export function filterSnapshotForExport(
  snapshot: QashSnapshot,
  period: ExportPeriod = 'todo',
  referenceDate: Date = new Date(),
): FilteredExportData {
  const bounds = getExportPeriodBounds(period, referenceDate);
  const transactions = [...snapshot.transactions]
    .filter((tx) => isIsoWithinBounds(tx.fecha_registro, bounds.startMs, bounds.endMs))
    .sort((a, b) => safeTimestampMs(b.fecha_registro) - safeTimestampMs(a.fecha_registro));

  const loans = [...snapshot.loans]
    .filter((loan) => isIsoWithinBounds(loan.fecha_creacion, bounds.startMs, bounds.endMs))
    .sort((a, b) => safeTimestampMs(b.fecha_creacion) - safeTimestampMs(a.fecha_creacion));

  const loanPayments = [...snapshot.loanPayments].filter((pay) =>
    isIsoWithinBounds(pay.fecha_abono, bounds.startMs, bounds.endMs),
  );

  const savingsGoals = [...snapshot.savingsGoals];
  const totalRecords = transactions.length + loans.length + savingsGoals.length;

  return {
    bounds,
    transactions,
    loans,
    loanPayments,
    savingsGoals,
    totalRecords,
  };
}

/**
 * Codifica texto en Windows-1252 con escapes PDF seguros para Helvetica sin mojibake.
 */
function encodePdfText(raw: string): string {
  const normalized = raw.replace(/\r?\n/g, ' ');
  const win1252Extras: Record<number, number> = {
    0x20AC: 0x80, // €
    0x2022: 0x95, // •
    0x2013: 0x96, // –
    0x2014: 0x97, // —
  };
  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === 0x28 || code === 0x29 || code === 0x5c) {
      out += `\\${normalized[i]}`;
    } else if (code >= 0x20 && code <= 0x7e) {
      out += normalized[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    } else if (win1252Extras[code] !== undefined) {
      out += `\\${win1252Extras[code].toString(8).padStart(3, '0')}`;
    } else {
      out += '?';
    }
  }
  return out;
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [''];
  if (clean.length <= maxChars) return [clean];

  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      if (word.length <= maxChars) {
        current = word;
      } else {
        for (let idx = 0; idx < word.length; idx += maxChars) {
          lines.push(word.slice(idx, idx + maxChars));
        }
      }
      continue;
    }
    if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= maxChars) {
        current = word;
      } else {
        for (let idx = 0; idx < word.length; idx += maxChars) {
          lines.push(word.slice(idx, idx + maxChars));
        }
        current = '';
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

interface PdfPageBuilder {
  commands: string[];
  y: number;
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN_X = 44;
const BOTTOM_Y = 58;

function drawTextCmd(
  x: number,
  y: number,
  text: string,
  size: number,
  font: 'F1' | 'F2',
  rgb: [number, number, number],
): string {
  return `BT /${font} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${encodePdfText(text)}) Tj ET`;
}

function drawRectCmd(
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number],
): string {
  return `${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`;
}

function drawLineCmd(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rgb: [number, number, number],
  width: number = 0.6,
): string {
  return `${width.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`;
}

function drawBrandHeader(page: PdfPageBuilder, subtitle: string): void {
  // Franja superior oscura profesional + emblema QASH esmeralda
  page.commands.push(drawRectCmd(0, PAGE_HEIGHT - 84, PAGE_WIDTH, 84, [0.043, 0.075, 0.141]));
  page.commands.push(drawRectCmd(MARGIN_X, PAGE_HEIGHT - 64, 42, 42, [0.02, 0.588, 0.412]));
  page.commands.push(drawTextCmd(MARGIN_X + 12, PAGE_HEIGHT - 51, 'Q', 24, 'F2', [1, 1, 1]));
  page.commands.push(drawTextCmd(MARGIN_X + 26, PAGE_HEIGHT - 44, '$', 11, 'F2', [0.82, 0.98, 0.9]));

  page.commands.push(drawTextCmd(MARGIN_X + 54, PAGE_HEIGHT - 40, 'QASH · Reporte Financiero Personal', 16, 'F2', [1, 1, 1]));
  page.commands.push(drawTextCmd(MARGIN_X + 54, PAGE_HEIGHT - 56, subtitle, 9.5, 'F1', [0.74, 0.82, 0.92]));
  page.y = PAGE_HEIGHT - 106;
}

function stringToLatin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function formatPeriodTotals(
  transactions: Transaction[],
  currency: CurrencyCode,
): { ingresos: string; gastos: string; ahorro: string } {
  let ing = 0;
  let gas = 0;
  let aho = 0;
  for (const tx of transactions) {
    if (tx.tipo === 'ingreso') {
      ing += tx.monto;
      aho += tx.ahorro_asignado ?? 0;
    } else {
      gas += tx.monto;
    }
  }
  return {
    ingresos: formatCurrency(ing, currency),
    gastos: formatCurrency(gas, currency),
    ahorro: formatCurrency(aho, currency),
  };
}

export function buildQashReportSummaryText(
  snapshot: QashSnapshot,
  period: ExportPeriod = 'todo',
  referenceDate: Date = new Date(),
): string {
  const filtered = filterSnapshotForExport(snapshot, period, referenceDate);
  const fullSummary: AccountingSummary = computeAccountingSummary(snapshot);
  const periodTotals = formatPeriodTotals(filtered.transactions, snapshot.profile.moneda);
  const categoryMap = new Map(snapshot.categories.map((c) => [c.id, c.nombre]));

  const lines: string[] = [
    `QASH · REPORTE FINANCIERO (${filtered.bounds.label.toUpperCase()})`,
    `Titular: ${snapshot.profile.nombre} (${snapshot.profile.email})`,
    `Moneda base: ${snapshot.profile.moneda} · Emitido: ${formatShortDate(referenceDate.toISOString())}`,
    `Saldo Disponible Actual: ${formatCurrency(fullSummary.saldo_disponible, snapshot.profile.moneda)}`,
    `Fondo de Ahorro Actual: ${formatCurrency(fullSummary.saldo_ahorro, snapshot.profile.moneda)}`,
    `Movimientos en periodo (${filtered.transactions.length}): Ingresos ${periodTotals.ingresos} · Gastos ${periodTotals.gastos} · Ahorro asignado ${periodTotals.ahorro}`,
    '',
    '--- MOVIMIENTOS ---',
  ];

  if (filtered.transactions.length === 0) {
    lines.push('Sin movimientos registrados en el período seleccionado.');
  } else {
    for (const tx of filtered.transactions) {
      const cat = categoryMap.get(tx.categoria_id) ?? tx.categoria_id;
      const sign = tx.tipo === 'ingreso' ? '+' : '-';
      lines.push(
        `• [${formatShortDate(tx.fecha_registro)}] ${tx.tipo.toUpperCase()} · ${tx.descripcion} (${cat}) ${sign}${formatCurrency(tx.monto, snapshot.profile.moneda)}`,
      );
    }
  }

  lines.push('', `--- PRÉSTAMOS (${filtered.loans.length}) ---`);
  if (filtered.loans.length === 0) {
    lines.push('Sin préstamos registrados en el período seleccionado.');
  } else {
    for (const loan of filtered.loans) {
      const dir = loan.tipo === 'por_cobrar' ? 'Por cobrar' : 'Por pagar';
      lines.push(
        `• ${dir} a ${loan.contacto_nombre} · Estado: ${loan.estado} · Pendiente: ${formatCurrency(loan.saldo_pendiente, snapshot.profile.moneda)} / ${formatCurrency(loan.total_a_pagar, snapshot.profile.moneda)}`,
      );
    }
  }

  lines.push('', `--- METAS DE AHORRO (${filtered.savingsGoals.length}) ---`);
  if (filtered.savingsGoals.length === 0) {
    lines.push('Sin metas de ahorro registradas.');
  } else {
    for (const goal of filtered.savingsGoals) {
      const pct = goal.monto_objetivo > 0 ? Math.min(100, Math.round((goal.monto_actual / goal.monto_objetivo) * 100)) : 0;
      lines.push(
        `• ${goal.titulo}: ${formatCurrency(goal.monto_actual, snapshot.profile.moneda)} / ${formatCurrency(goal.monto_objetivo, snapshot.profile.moneda)} (${pct}%)`,
      );
    }
  }

  lines.push(
    '',
    '--- CRÉDITOS Y LICENCIA ---',
    'Creadores de Qash: Edwin Esquivel (@edwin-esquivel-ADSO) y Jose Esneider Covaleda Hortúa (@covaleda402) — ADSO SENA.',
    'Libre de uso: software gratuito de uso personal y educativo, procesamiento 100% local sin fines comerciales.',
  );

  return lines.join('\n');
}

export function generateQashPdfReport(
  snapshot: QashSnapshot,
  period: ExportPeriod = 'todo',
  referenceDate: Date = new Date(),
): GeneratedPdfReport {
  const filtered = filterSnapshotForExport(snapshot, period, referenceDate);
  const summary = computeAccountingSummary(snapshot);
  const periodTotals = formatPeriodTotals(filtered.transactions, snapshot.profile.moneda);
  const categoryMap = new Map(snapshot.categories.map((c) => [c.id, c.nombre]));
  const currency = snapshot.profile.moneda;

  const pages: PdfPageBuilder[] = [];
  const startNewPage = (): PdfPageBuilder => {
    const page: PdfPageBuilder = { commands: [], y: PAGE_HEIGHT - 60 };
    drawBrandHeader(
      page,
      `Período: ${filtered.bounds.label} · Emitido: ${formatShortDate(referenceDate.toISOString())}`,
    );
    pages.push(page);
    return page;
  };

  let page = startNewPage();

  const ensureSpace = (neededPt: number) => {
    if (page.y - neededPt < BOTTOM_Y) {
      page = startNewPage();
    }
  };

  const addSectionTitle = (title: string) => {
    ensureSpace(34);
    page.y -= 8;
    page.commands.push(drawRectCmd(MARGIN_X, page.y - 4, PAGE_WIDTH - MARGIN_X * 2, 20, [0.93, 0.96, 0.99]));
    page.commands.push(drawTextCmd(MARGIN_X + 8, page.y + 2, title, 10.5, 'F2', [0.06, 0.09, 0.16]));
    page.y -= 20;
  };

  const addLineRow = (
    leftText: string,
    rightText: string,
    isBold: boolean = false,
    leftRgb: [number, number, number] = [0.15, 0.2, 0.28],
    rightRgb: [number, number, number] = [0.06, 0.09, 0.16],
  ) => {
    const safeRight = rightText.trim().slice(0, 38);
    const rightWidthApprox = safeRight ? Math.min(220, Math.max(95, safeRight.length * 5.2 + 8)) : 0;
    const rightX = Math.max(MARGIN_X + 200, PAGE_WIDTH - MARGIN_X - rightWidthApprox);
    const maxLeftChars = safeRight && rightWidthApprox > 150 ? 48 : 64;
    const wrapped = wrapText(leftText, maxLeftChars);
    ensureSpace(wrapped.length * 13 + 8);
    wrapped.forEach((line, idx) => {
      page.commands.push(drawTextCmd(MARGIN_X + 4, page.y, line, 9.2, isBold ? 'F2' : 'F1', leftRgb));
      if (idx === 0 && safeRight) {
        page.commands.push(drawTextCmd(rightX, page.y, safeRight, 9.2, 'F2', rightRgb));
      }
      page.y -= 13;
    });
    page.commands.push(drawLineCmd(MARGIN_X, page.y + 5, PAGE_WIDTH - MARGIN_X, page.y + 5, [0.9, 0.93, 0.96], 0.5));
    page.y -= 4;
  };

  // Bloque titular y resumen
  addSectionTitle('Resumen del Titular y Balance');
  addLineRow(`Titular: ${snapshot.profile.nombre}   |   Correo: ${snapshot.profile.email}`, `Moneda: ${currency}`, true);
  addLineRow('Saldo Disponible Real actual en Qash', formatCurrency(summary.saldo_disponible, currency), true, [0.02, 0.45, 0.3], [0.02, 0.45, 0.3]);
  addLineRow('Fondo de Ahorro acumulado', formatCurrency(summary.saldo_ahorro, currency), false, [0.48, 0.23, 0.93], [0.48, 0.23, 0.93]);
  addLineRow(
    `Ingresos del período (${filtered.bounds.label}) / Ahorro reservado: ${periodTotals.ahorro}`,
    periodTotals.ingresos,
    false,
    [0.09, 0.64, 0.29],
    [0.09, 0.64, 0.29],
  );
  addLineRow(`Gastos del período (${filtered.bounds.label})`, periodTotals.gastos, false, [0.88, 0.11, 0.28], [0.88, 0.11, 0.28]);
  addLineRow(
    `Por cobrar: ${formatCurrency(summary.total_por_cobrar, currency)}   |   Por pagar: ${formatCurrency(summary.total_por_pagar, currency)}`,
    `Registros: ${filtered.totalRecords}`,
  );

  // 1. Listado de Movimientos
  addSectionTitle(`1. Movimientos (${filtered.transactions.length})`);
  if (filtered.transactions.length === 0) {
    addLineRow('No hay movimientos registrados para este período.', '');
  } else {
    for (const tx of filtered.transactions) {
      const catName = categoryMap.get(tx.categoria_id) ?? tx.categoria_id;
      const loc = tx.ubicacion ? ` · ${tx.ubicacion}` : '';
      const ahorroNote =
        tx.tipo === 'ingreso' && (tx.ahorro_asignado ?? 0) > 0
          ? ` (Ahorro: ${formatCurrency(tx.ahorro_asignado ?? 0, currency)})`
          : '';
      const sign = tx.tipo === 'ingreso' ? '+' : '-';
      const amountColor: [number, number, number] =
        tx.tipo === 'ingreso' ? [0.09, 0.64, 0.29] : [0.88, 0.11, 0.28];
      addLineRow(
        `${formatShortDate(tx.fecha_registro)} · [${tx.tipo.toUpperCase()}] ${tx.descripcion} · Cat: ${catName}${loc}${ahorroNote}`,
        `${sign}${formatCurrency(tx.monto, currency)}`,
        false,
        [0.15, 0.2, 0.28],
        amountColor,
      );
    }
  }

  // 2. Préstamos
  addSectionTitle(`2. Préstamos y Cartera (${filtered.loans.length})`);
  if (filtered.loans.length === 0) {
    addLineRow('No hay préstamos registrados para este período.', '');
  } else {
    for (const loan of filtered.loans) {
      const dir = loan.tipo === 'por_cobrar' ? 'Por cobrar' : 'Por pagar';
      const pactada = loan.fecha_pactada ? ` · Pactada: ${loan.fecha_pactada}` : '';
      addLineRow(
        `${dir} · ${loan.contacto_nombre} · Estado: ${loan.estado.toUpperCase()}${pactada} · Total: ${formatCurrency(loan.total_a_pagar, currency)}`,
        `Pend: ${formatCurrency(loan.saldo_pendiente, currency)}`,
      );
    }
  }

  // 3. Metas de Ahorro
  addSectionTitle(`3. Metas de Ahorro (${filtered.savingsGoals.length})`);
  if (filtered.savingsGoals.length === 0) {
    addLineRow('No hay metas de ahorro registradas.', '');
  } else {
    for (const goal of filtered.savingsGoals) {
      const pct =
        goal.monto_objetivo > 0
          ? Math.min(100, Math.round((goal.monto_actual / goal.monto_objetivo) * 100))
          : 0;
      const deadline = goal.fecha_limite ? ` · Meta: ${goal.fecha_limite}` : '';
      addLineRow(
        `${goal.titulo}${deadline} · Avance: ${pct}%`,
        `${formatCurrency(goal.monto_actual, currency)} / ${formatCurrency(goal.monto_objetivo, currency)}`,
      );
    }
  }

  // 4. Créditos y licencia libre de uso
  ensureSpace(90);
  page.y -= 10;
  page.commands.push(drawRectCmd(MARGIN_X, page.y - 68, PAGE_WIDTH - MARGIN_X * 2, 74, [0.95, 0.97, 0.98]));
  page.commands.push(drawTextCmd(MARGIN_X + 10, page.y - 12, 'Créditos de Desarrollo & Licencia de Libre Uso', 10, 'F2', [0.02, 0.52, 0.36]));
  page.commands.push(
    drawTextCmd(
      MARGIN_X + 10,
      page.y - 28,
      'Creadores de Qash: Edwin Esquivel (@edwin-esquivel-ADSO) y Jose Esneider Covaleda Hortúa (@covaleda402)',
      8.8,
      'F2',
      [0.12, 0.16, 0.24],
    ),
  );
  page.commands.push(
    drawTextCmd(
      MARGIN_X + 10,
      page.y - 42,
      'Programa ADSO (Análisis y Desarrollo de Software) — SENA · Colombia',
      8.5,
      'F1',
      [0.3, 0.36, 0.46],
    ),
  );
  page.commands.push(
    drawTextCmd(
      MARGIN_X + 10,
      page.y - 56,
      'Libre de uso: aplicación gratuita de uso personal y educativo. Datos 100% locales en el dispositivo, sin fines comerciales.',
      8.3,
      'F1',
      [0.25, 0.3, 0.4],
    ),
  );

  // Numeración de pie de página
  const totalPages = pages.length;
  pages.forEach((pg, index) => {
    pg.commands.push(drawLineCmd(MARGIN_X, 38, PAGE_WIDTH - MARGIN_X, 38, [0.85, 0.89, 0.93], 0.6));
    pg.commands.push(
      drawTextCmd(
        MARGIN_X,
        24,
        'Qash · Finanzas personales offline-first · Software de libre uso',
        8,
        'F1',
        [0.45, 0.52, 0.62],
      ),
    );
    pg.commands.push(
      drawTextCmd(
        PAGE_WIDTH - MARGIN_X - 68,
        24,
        `Página ${index + 1} de ${totalPages}`,
        8,
        'F2',
        [0.35, 0.42, 0.52],
      ),
    );
  });

  // Ensamblar objetos PDF 1.4 válidos con tabla xref precisa
  const objects: string[] = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');

  const firstPageObjNum = 5;
  const kidsRefs = pages.map((_, i) => `${firstPageObjNum + i * 2} 0 R`).join(' ');
  objects.push(`<< /Type /Pages /Kids [${kidsRefs}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  pages.forEach((pg, idx) => {
    const contentObjNum = firstPageObjNum + idx * 2 + 1;
    const streamData = pg.commands.join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>`,
    );
    objects.push(`<< /Length ${streamData.length} >>\nstream\n${streamData}\nendstream`);
  });

  let pdfStr = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(pdfStr.length);
    pdfStr += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = pdfStr.length;
  pdfStr += `xref\n0 ${objects.length + 1}\n`;
  pdfStr += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdfStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdfStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const stamp = formatLocalYmd(referenceDate);
  return {
    bytes: stringToLatin1Bytes(pdfStr),
    filename: `qash-reporte-${period}-${stamp}.pdf`,
    summaryText: buildQashReportSummaryText(snapshot, period, referenceDate),
    totalRecords: filtered.totalRecords,
    periodLabel: filtered.bounds.label,
  };
}
