import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import { filterTransactionsList } from '../modules/shared/qashAccounting';
import {
  formatCalendarYmd,
  formatLocalYmd,
  parseHumanDateToYmd,
  parseStrictDateInput,
  validateTrustedIdentityEmail,
} from '../utils/formatters';
import { stripImageMetadata } from '../utils/avatarHelper';
import { filterSnapshotForExport, generateQashPdfReport } from '../utils/pdfExport';
import {
  createExpiringVerificationChallenge,
  evaluatePasswordStrength,
  hashPinWithSalt,
  validateNewPin,
  validateStrongPassword,
  verifyExpiringVerificationChallenge,
} from '../utils/pinSecurity';

describe('Validaciones frontend, fortaleza PBKDF2 y generación PDF por período', () => {
  test('validateTrustedIdentityEmail exige proveedores reales (@gmail.com, etc.) y rechaza ficticios', () => {
    expect(validateTrustedIdentityEmail('edwin.esquivel@gmail.com').valid).toBe(true);
    expect(validateTrustedIdentityEmail('Aprendiz@Soy.Sena.Edu.Co').normalized).toBe(
      'aprendiz@soy.sena.edu.co',
    );
    expect(validateTrustedIdentityEmail('student@mit.edu').valid).toBe(true);
    expect(validateTrustedIdentityEmail('alguien@outlook.com').valid).toBe(true);

    expect(validateTrustedIdentityEmail('prueba@correo.com').valid).toBe(false);
    expect(validateTrustedIdentityEmail('prueba@example.com').valid).toBe(false);
    expect(validateTrustedIdentityEmail('anonimo@yopmail.com').valid).toBe(false);
    expect(validateTrustedIdentityEmail('ab@gmail.com').valid).toBe(false);
    expect(validateTrustedIdentityEmail('sin-arroba').valid).toBe(false);
  });

  test('evaluatePasswordStrength y validateStrongPassword mantienen coherencia ante contraseñas obvias y permiten frases', async () => {
    expect(evaluatePasswordStrength('abc').score).toBeLessThanOrEqual(1);
    expect(evaluatePasswordStrength('Abcdef12').checks.hasUniqueSymbol).toBe(false);
    expect(validateStrongPassword('Abcdef12').valid).toBe(false);
    expect(evaluatePasswordStrength('Qash2026!').score).toBeLessThanOrEqual(1);
    expect(evaluatePasswordStrength('Qash2026!').checks.noWeakPattern).toBe(false);
    expect(validateStrongPassword('Qash2026!').valid).toBe(false);
    expect(validateStrongPassword('  Nube Verde#94!  ').clean).toBe('  Nube Verde#94!  ');

    const strong = evaluatePasswordStrength('Qash$Segura2026!');
    expect(strong.score).toBe(4);
    expect(strong.label).toBe('Muy fuerte');
    expect(strong.checks.noWeakPattern).toBe(true);
    expect(validateStrongPassword('Qash$Segura2026!').valid).toBe(true);

    expect(validateNewPin('1234').valid).toBe(false);
    expect(validateNewPin('5839').valid).toBe(true);

    const h1 = await hashPinWithSalt('Qash$Segura2026!');
    const h2 = await hashPinWithSalt('Qash$Segura2026!');
    expect(h1).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(h2).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(h1).not.toBe(h2);
  });

  test('parseHumanDateToYmd, parseStrictDateInput y PDF filename respetan hora local y DD/MM/AAAA', () => {
    expect(parseHumanDateToYmd('15/12/2026')).toBe('2026-12-15');
    expect(parseHumanDateToYmd('2026-12-15')).toBe('2026-12-15');
    expect(parseHumanDateToYmd('31/02/2026')).toBeNull();

    const parsedIso = parseStrictDateInput('15/12/2026');
    expect(parsedIso).not.toBeNull();
    const dt = new Date(parsedIso!);
    expect(dt.getFullYear()).toBe(2026);
    expect(dt.getMonth()).toBe(11);
    expect(dt.getDate()).toBe(15);

    const lateNightLocal = new Date(2026, 11, 15, 23, 30, 0, 0);
    expect(formatLocalYmd(lateNightLocal)).toBe('2026-12-15');
    const pdf = generateQashPdfReport(createInitialSeedSnapshot(lateNightLocal.toISOString()), 'hoy', lateNightLocal);
    expect(pdf.filename).toBe('qash-reporte-hoy-2026-12-15.pdf');
  });

  test('stripImageMetadata elimina segmentos EXIF APP1 en JPEG, tEXt/eXIf en PNG y EXIF/XMP en WEBP (fail-closed si truncado)', () => {
    expect(formatCalendarYmd('2027-03-15')).toBe('15/03/2027');

    const fakeJpegWithExif = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66, // APP1 EXIF len=6
      0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0xff, 0xd9, // SOS + EOI
    ]);
    const strippedJpeg = stripImageMetadata(fakeJpegWithExif, 'image/jpeg');
    expect(strippedJpeg).not.toBeNull();
    expect(Array.from(strippedJpeg!)).toEqual([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0xff, 0xd9]);

    const truncatedJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x45, 0x78]);
    expect(stripImageMetadata(truncatedJpeg, 'image/jpeg')).toBeNull();

    const fakePngWithText = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG sig
      0x00, 0x00, 0x00, 0x02, 0x74, 0x45, 0x58, 0x74, 0x41, 0x42, 0x00, 0x00, 0x00, 0x00, // tEXt chunk (2 bytes payload)
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0x00, 0x00, 0x00, 0x00, // IEND chunk
    ]);
    const strippedPng = stripImageMetadata(fakePngWithText, 'image/png');
    expect(strippedPng).not.toBeNull();
    expect(strippedPng!.length).toBe(8 + 12);

    // RIFF WEBP con chunk VP8  + EXIF (4 bytes)
    const fakeWebpWithExif = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 28, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, // RIFF..WEBP (4 + 12 + 12 = 28)
      0x56, 0x50, 0x38, 0x20, 4, 0, 0, 0, 1, 2, 3, 4, // VP8  (12 bytes)
      0x45, 0x58, 0x49, 0x46, 4, 0, 0, 0, 9, 8, 7, 6, // EXIF (12 bytes)
    ]);
    const strippedWebp = stripImageMetadata(fakeWebpWithExif, 'image/webp');
    expect(strippedWebp).not.toBeNull();
    expect(strippedWebp!.length).toBe(24);
    expect(new TextDecoder().decode(strippedWebp!)).not.toContain('EXIF');
  });

  test('generateQashPdfReport filtra por período (hoy/semana/mes/todo) e incluye Qash, creadores y libre de uso', () => {
    const refDate = new Date(2026, 11, 15, 14, 0, 0, 0); // 15 dic 2026
    const snap = createInitialSeedSnapshot(refDate.toISOString());
    snap.transactions = [
      {
        id: 'tx-hoy',
        usuario_id: 'user-1',
        categoria_id: 'cat-food',
        monto: 12000,
        tipo: 'gasto',
        descripcion: 'Almuerzo hoy',
        fecha_registro: new Date(2026, 11, 15, 11, 30, 0, 0).toISOString(),
        origen: 'manual',
      },
      {
        id: 'tx-sem',
        usuario_id: 'user-1',
        categoria_id: 'cat-transport',
        monto: 8000,
        tipo: 'gasto',
        descripcion: 'Pasaje semana',
        fecha_registro: new Date(2026, 11, 12, 9, 0, 0, 0).toISOString(),
        origen: 'manual',
      },
      {
        id: 'tx-mes',
        usuario_id: 'user-1',
        categoria_id: 'cat-services',
        monto: 95000,
        tipo: 'gasto',
        descripcion: 'Internet diciembre',
        fecha_registro: new Date(2026, 11, 2, 10, 0, 0, 0).toISOString(),
        origen: 'manual',
      },
      {
        id: 'tx-viejo',
        usuario_id: 'user-1',
        categoria_id: 'cat-salary',
        monto: 1500000,
        tipo: 'ingreso',
        descripcion: 'Salario noviembre',
        fecha_registro: new Date(2026, 10, 15, 10, 0, 0, 0).toISOString(),
        origen: 'manual',
      },
    ];

    expect(filterSnapshotForExport(snap, 'hoy', refDate).transactions.map((t) => t.id)).toEqual([
      'tx-hoy',
    ]);
    expect(filterSnapshotForExport(snap, 'semana', refDate).transactions.map((t) => t.id)).toEqual([
      'tx-hoy',
      'tx-sem',
    ]);
    expect(filterSnapshotForExport(snap, 'mes', refDate).transactions.map((t) => t.id)).toEqual([
      'tx-hoy',
      'tx-sem',
      'tx-mes',
    ]);
    expect(filterSnapshotForExport(snap, 'todo', refDate).transactions).toHaveLength(4);

    const pdf = generateQashPdfReport(snap, 'semana', refDate);
    const pdfAscii = Array.from(pdf.bytes, (b) => String.fromCharCode(b)).join('');
    expect(pdfAscii.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfAscii).toContain('%%EOF');
    expect(pdf.summaryText).toContain('QASH');
    expect(pdf.summaryText).toContain('Edwin Esquivel');
    expect(pdf.summaryText).toContain('Jose Esneider Covaleda Hort');
    expect(pdf.summaryText).toContain('Libre de uso');
    expect(pdf.summaryText).toContain('Almuerzo hoy');
    expect(pdf.summaryText).not.toContain('Salario noviembre');
  });

  test('filterTransactionsList busca por nombre de categoría y monto además de descripción y ubicación', () => {
    const snap = createInitialSeedSnapshot();
    const byCategory = filterTransactionsList(
      snap.transactions,
      { query: 'Alimentación' },
      snap.categories,
    );
    expect(byCategory.length).toBeGreaterThanOrEqual(1);
    expect(byCategory.every((tx) => tx.categoria_id === 'cat-food')).toBe(true);

    const firstTx = snap.transactions[0];
    const byAmount = filterTransactionsList(
      snap.transactions,
      { query: String(firstTx.monto) },
      snap.categories,
    );
    expect(byAmount.some((tx) => tx.id === firstTx.id)).toBe(true);
  });

  test('código temporal de verificación caduca en minutos, funciona 1 sola vez y se bloquea tras 5 intentos', async () => {
    let fakeNow = 1_700_000_000_000;
    const { code, challenge } = await createExpiringVerificationChallenge(5 * 60 * 1000, () => fakeNow);
    expect(code).toMatch(/^\d{6}$/);
    expect(challenge.codeHash).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(challenge.codeHash).not.toContain(code);

    // Uso válido único: funciona la primera vez y se invalida inmediatamente después
    const firstOk = await verifyExpiringVerificationChallenge(challenge, code, () => fakeNow);
    expect(firstOk.ok).toBe(true);
    expect(firstOk.nextChallenge.used).toBe(true);

    const replayAttempt = await verifyExpiringVerificationChallenge(
      firstOk.nextChallenge,
      code,
      () => fakeNow + 1000,
    );
    expect(replayAttempt.ok).toBe(false);
    expect(replayAttempt.error).toMatch(/ya fue utilizado/i);

    // Caducidad por tiempo (> 5 minutos)
    const expiredAttempt = await verifyExpiringVerificationChallenge(
      challenge,
      code,
      () => fakeNow + 6 * 60 * 1000,
    );
    expect(expiredAttempt.ok).toBe(false);
    expect(expiredAttempt.error).toMatch(/expiró/i);

    // Bloqueo tras 5 intentos fallidos incluso con código correcto en el 6to intento
    let state = (await createExpiringVerificationChallenge(5 * 60 * 1000, () => fakeNow)).challenge;
    for (let i = 0; i < 5; i += 1) {
      const fail = await verifyExpiringVerificationChallenge(state, '000000', () => fakeNow + i * 1000);
      expect(fail.ok).toBe(false);
      state = fail.nextChallenge;
    }
    expect(state.used).toBe(true);
    const lockedRes = await verifyExpiringVerificationChallenge(state, code, () => fakeNow + 10_000);
    expect(lockedRes.ok).toBe(false);
  });
});
