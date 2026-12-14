import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {
  applyLoanPayment,
  computeAccountingSummary,
  filterTransactionsList,
  isValidSnapshot,
} from '../modules/shared/qashAccounting';
import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import {
  buildExpenseBreakdown,
  calculateLoanTotal,
  formatCurrency,
  isValidEmail,
  isValidYmdDate,
  parseAmountInput,
  parseStrictDateInput,
} from '../utils/formatters';
import {
  clearPinLockoutState,
  getLockoutDurationMs,
  getStoredPinHash,
  hashPinWithSalt,
  PBKDF2_ITERATIONS,
  recordPinFailureAttempt,
  validateNewPin,
  verifyPinAgainstHash,
  verifyStoredPin,
} from '../utils/pinSecurity';
import { neutralizeCsvFormula } from '../context/QashProvider';

describe('Formatters y cálculos financieros de Qash', () => {
  test('formatea monedas COP, USD, EUR, cero, NaN y negativos correctamente', () => {
    expect(formatCurrency(150000, 'COP')).toBe('$150.000');
    expect(formatCurrency(-25000, 'COP')).toBe('-$25.000');
    expect(formatCurrency(1200, 'USD')).toBe('US$1.200');
    expect(formatCurrency(850, 'EUR')).toBe('€850');
    expect(formatCurrency(Number.NaN, 'COP')).toBe('$0');
    const huge = formatCurrency(1e21, 'COP');
    expect(huge).not.toMatch(/e\+/i);
    expect(huge).toBe('$1.000.000.000.000.000.000.000');
  });

  test('parseAmountInput normaliza formatos colombianos, internacionales, millones y rechaza negativos/inválidos', () => {
    expect(parseAmountInput('25.000')).toBe(25000);
    expect(parseAmountInput('$ 120.500')).toBe(120500);
    expect(parseAmountInput('1,234,567')).toBe(1234567);
    expect(parseAmountInput('1.234.567')).toBe(1234567);
    expect(parseAmountInput('1.234,56')).toBe(1235);
    expect(parseAmountInput('1,234.56')).toBe(1235);
    expect(parseAmountInput('US$ 49.99')).toBe(50);
    expect(parseAmountInput('US$ 1,250.40')).toBe(1250);
    expect(parseAmountInput('€ 89,40')).toBe(89);
    expect(parseAmountInput('€ 1.234,75')).toBe(1235);
    expect(parseAmountInput('')).toBe(0);
    expect(parseAmountInput('-5000')).toBe(0);
    expect(parseAmountInput('$ -5000')).toBe(0);
    expect(parseAmountInput('-$ 15.000')).toBe(0);
    expect(parseAmountInput('US$ -100')).toBe(0);
    expect(parseAmountInput('abc')).toBe(0);
    expect(parseAmountInput('1,23.4,5')).toBe(0);
    expect(parseAmountInput('12a34')).toBe(0);
    expect(parseAmountInput('9999999999999')).toBe(0);
  });

  test('validadores estrictos de fecha calendario y correo electrónico', () => {
    expect(isValidYmdDate('2026-12-30')).toBe(true);
    expect(isValidYmdDate('2026-02-29')).toBe(false);
    expect(isValidYmdDate('2024-02-29')).toBe(true);
    expect(isValidYmdDate('2026-13-01')).toBe(false);
    expect(isValidYmdDate('30/12/2026')).toBe(false);
    expect(isValidYmdDate('1800-01-01')).toBe(false);

    expect(parseStrictDateInput('2026-12-04')).not.toBeNull();
    expect(parseStrictDateInput('2026-02-30T10:00:00Z')).toBeNull();
    expect(parseStrictDateInput('fecha-invalida')).toBeNull();

    expect(isValidEmail('edwin@qash.app')).toBe(true);
    expect(isValidEmail('sin-arroba.com')).toBe(false);
    expect(isValidEmail('mal@dominio')).toBe(false);
  });

  test('calculateLoanTotal soporta sin interés, porcentaje, valor fijo y detecta desbordamiento', () => {
    expect(calculateLoanTotal(100000, 'ninguno', 15)).toBe(100000);
    expect(calculateLoanTotal(100000, 'porcentaje', 10)).toBe(110000);
    expect(calculateLoanTotal(100000, 'fijo', 18000)).toBe(118000);
    expect(calculateLoanTotal(-5000, 'porcentaje', 10)).toBe(0);
    expect(Number.isSafeInteger(calculateLoanTotal(1_000_000_000_000, 'porcentaje', 1e10))).toBe(
      false,
    );
  });
});

describe('Motor contable, filtros de fechas y seguridad PIN', () => {
  test('préstamos por cobrar pendientes NO inflan el saldo disponible hasta recibir abonos', () => {
    const snap = createInitialSeedSnapshot('2026-12-01T12:00:00.000Z');
    const summary = computeAccountingSummary(snap);

    expect(summary.total_ingresos).toBe(1800000);
    expect(summary.total_gastos).toBe(131500);
    expect(summary.saldo_ahorro).toBe(360000);
    expect(summary.total_por_cobrar).toBe(60000);
    expect(summary.total_por_pagar).toBe(40000);
    expect(summary.saldo_disponible).toBe(1298500);
  });

  test('applyLoanPayment actualiza estado de pendiente a abonado y saldado', () => {
    const snap = createInitialSeedSnapshot();
    const loan = snap.loans[0];

    const partial = applyLoanPayment(loan, snap.loanPayments, {
      id: 'p-2',
      prestamo_id: loan.id,
      monto_abonado: 20000,
      fecha_abono: new Date().toISOString(),
    });
    expect(partial.estado).toBe('abonado');
    expect(partial.saldo_pendiente).toBe(40000);

    const settled = applyLoanPayment(loan, snap.loanPayments, {
      id: 'p-3',
      prestamo_id: loan.id,
      monto_abonado: 60000,
      fecha_abono: new Date().toISOString(),
    });
    expect(settled.estado).toBe('saldado');
    expect(settled.saldo_pendiente).toBe(0);
  });

  test('computeAccountingSummary refleja traslados adicionales a metas y préstamos por_pagar con interés', () => {
    const snap = createInitialSeedSnapshot();
    snap.savingsGoals[0].monto_actual += 100000;
    snap.loans.push({
      id: 'loan-pay-interest',
      usuario_id: 'user-1',
      tipo: 'por_pagar',
      contacto_nombre: 'Banco Amigo',
      monto_inicial: 50000,
      modo_interes: 'fijo',
      tasa_o_valor_interes: 5000,
      total_a_pagar: 55000,
      saldo_pendiente: 55000,
      estado: 'pendiente',
      fecha_creacion: new Date().toISOString(),
    });

    const summary = computeAccountingSummary(snap);
    expect(summary.saldo_ahorro).toBe(460000);
    expect(summary.total_por_pagar).toBe(95000);
    expect(summary.saldo_disponible).toBe(1248500);
  });

  test('filterTransactionsList filtra por descripción, ubicación y rango inclusivo desde/hasta', () => {
    const snap = createInitialSeedSnapshot('2026-12-04T15:00:00.000Z');
    const byLocation = filterTransactionsList(snap.transactions, { query: 'D1' });
    expect(byLocation).toHaveLength(1);
    expect(byLocation[0].ubicacion).toBe('D1');

    const onlyIncome = filterTransactionsList(snap.transactions, { tipo: 'ingreso' });
    expect(onlyIncome).toHaveLength(1);

    // tx-seed-4 es 8h antes de 15:00Z = 2026-12-04T07:00Z (dia 2026-12-04)
    const todayRange = filterTransactionsList(snap.transactions, {
      desde: '2026-12-04',
      hasta: '2026-12-04',
    });
    expect(todayRange.some((t) => t.id === 'tx-seed-4')).toBe(true);
    expect(todayRange.some((t) => t.id === 'tx-seed-1')).toBe(false);
  });

  test('buildExpenseBreakdown calcula porcentajes ordenados de mayor a menor y maneja lista vacía', () => {
    const snap = createInitialSeedSnapshot();
    const breakdown = buildExpenseBreakdown(snap.transactions, snap.categories);
    expect(breakdown[0].categoria.nombre).toBe('Servicios');
    const sumPct = breakdown.reduce((acc, item) => acc + item.porcentaje, 0);
    expect(sumPct).toBeGreaterThanOrEqual(99);
    expect(sumPct).toBeLessThanOrEqual(101);

    expect(buildExpenseBreakdown([], snap.categories)).toEqual([]);
  });

  test('isValidSnapshot valida estructura, booleanos, enums y rechaza montos NaN/corruptos', () => {
    const valid = createInitialSeedSnapshot();
    expect(isValidSnapshot(valid)).toBe(true);
    expect(isValidSnapshot({ profile: { id: 'x' } })).toBe(false);
    expect(isValidSnapshot(null)).toBe(false);

    const invalidCurrency = createInitialSeedSnapshot();
    (invalidCurrency.profile as unknown as { moneda: string }).moneda = 'BTC';
    expect(isValidSnapshot(invalidCurrency)).toBe(false);

    const invalidBool = createInitialSeedSnapshot();
    (invalidBool.profile as unknown as { pin_habilitado: string }).pin_habilitado = 'true';
    expect(isValidSnapshot(invalidBool)).toBe(false);

    const nanTx = createInitialSeedSnapshot();
    nanTx.transactions[0].monto = Number.NaN;
    expect(isValidSnapshot(nanTx)).toBe(false);
  });

  test('seguridad PIN: rechaza PINs débiles/secuencias, usa PBKDF2-HMAC-SHA256 RFC 2898 y migración segura', async () => {
    expect(validateNewPin('0000').valid).toBe(false);
    expect(validateNewPin('1234').valid).toBe(false);
    expect(validateNewPin('2345').valid).toBe(false);
    expect(validateNewPin('9876').valid).toBe(false);
    expect(validateNewPin('6543').valid).toBe(false);
    expect(validateNewPin('9999').valid).toBe(false);
    expect(validateNewPin('5839').valid).toBe(true);

    const hash1 = await hashPinWithSalt('5839');
    const hash2 = await hashPinWithSalt('5839');
    expect(hash1).toMatch(
      new RegExp(`^pbkdf2_sha256\\$${PBKDF2_ITERATIONS}\\$[0-9a-f]{32}\\$[0-9a-f]{64}$`),
    );
    expect(hash1).not.toBe(hash2); // sal única por hash
    expect(await verifyPinAgainstHash('5839', hash1)).toBe(true);
    expect(await verifyPinAgainstHash('1234', hash1)).toBe(false);

    // Paridad exacta con Node crypto.pbkdf2Sync (RFC 2898) sin depender de @types/node
    const parts = hash1.split('$');
    const saltBytes = new Uint8Array(
      (parts[2].match(/.{2}/g) ?? []).map((byteHex) => Number.parseInt(byteHex, 16)),
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodeCrypto = require('crypto') as {
      pbkdf2Sync: (
        password: string,
        salt: Uint8Array,
        iterations: number,
        keylen: number,
        digest: string,
      ) => Uint8Array;
    };
    const nodeDerivedBytes = nodeCrypto.pbkdf2Sync(
      '5839',
      saltBytes,
      PBKDF2_ITERATIONS,
      32,
      'sha256',
    );
    const nodeDerived = Array.from(nodeDerivedBytes, (b) => b.toString(16).padStart(2, '0')).join(
      '',
    );
    expect(parts[3]).toBe(nodeDerived);

    // Compatibilidad controlada de hashes heredados sha256$ + migración automática a PBKDF2
    const legacySalt = '00112233445566778899aabbccddeeff';
    const legacyDigest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${legacySalt}:5839`,
    );
    const legacyHash = `sha256$${legacySalt}$${legacyDigest}`;
    await SecureStore.setItemAsync('qash_pin_hash_v1', legacyHash);
    expect(await verifyStoredPin('5839')).toBe(true);
    const upgraded = await getStoredPinHash();
    expect(upgraded).toMatch(/^pbkdf2_sha256\$10000\$/);

    // Lockout exponencial sin reiniciar failedAttempts
    await clearPinLockoutState();
    expect(getLockoutDurationMs(4)).toBe(0);
    expect(getLockoutDurationMs(5)).toBe(30_000);
    expect(getLockoutDurationMs(6)).toBe(60_000);
    expect(getLockoutDurationMs(7)).toBe(120_000);
    expect(getLockoutDurationMs(8)).toBe(300_000);
    expect(getLockoutDurationMs(9)).toBe(300_000);

    for (let i = 1; i <= 4; i += 1) {
      const f = await recordPinFailureAttempt();
      expect(f.failedAttempts).toBe(i);
      expect(f.lockedUntil).toBe(0);
    }
    const f5 = await recordPinFailureAttempt();
    expect(f5.failedAttempts).toBe(5);
    expect(f5.lockDurationSeconds).toBe(30);
    const f6 = await recordPinFailureAttempt();
    expect(f6.failedAttempts).toBe(6);
    expect(f6.lockDurationSeconds).toBe(60);
    await clearPinLockoutState();
  });

  test('neutralizeCsvFormula mitiga fórmulas precedidas por espacios, tabs y caracteres zero-width', () => {
    expect(neutralizeCsvFormula('=CMD("calc")')).toBe("'=CMD(\"calc\")");
    expect(neutralizeCsvFormula(' =CMD("calc")')).toBe("' =CMD(\"calc\")");
    expect(neutralizeCsvFormula('\u200B+1+1')).toBe("'\u200B+1+1");
    expect(neutralizeCsvFormula('\t@SUM(1,2)')).toBe("'\t@SUM(1,2)");
    expect(neutralizeCsvFormula('-500')).toBe("'-500");
    expect(neutralizeCsvFormula('Compra mercado D1')).toBe('Compra mercado D1');
  });
});
