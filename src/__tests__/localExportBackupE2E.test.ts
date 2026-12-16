import {
  DEFAULT_USER_ID,
  initializeDatabase,
  type IQashDatabase,
  type SQLiteBindParams,
  type SQLiteBindValue,
} from '../database';
import {
  assertSafeExportFileName,
  buildExportFileName,
  createLocalExportService,
  deliverLocalBackupFile,
  escapeCsvCell,
  exportFullLedgerToCsv,
  exportLoansToCsv,
  exportSavingsGoalsToCsv,
  exportTransactionsToCsv,
  LocalExportService,
  neutralizeCsvFormulaValue,
  parseAndValidateJsonBackup,
  serializeSnapshotToJson,
  type LocalFileHandle,
} from '../services/export';

interface NodeSqliteRunInfo {
  lastInsertRowid: number | bigint;
  changes: number | bigint;
}

interface NodeSqliteStatement {
  run: (...args: SQLiteBindValue[]) => NodeSqliteRunInfo;
  get: (...args: SQLiteBindValue[]) => unknown;
  all: (...args: SQLiteBindValue[]) => unknown[];
}

interface NodeSqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => NodeSqliteStatement;
  close: () => void;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => NodeSqliteDatabase;
};

function bindArgs(params?: SQLiteBindParams): SQLiteBindValue[] {
  if (!params) return [];
  if (!Array.isArray(params)) {
    throw new Error('Solo se admiten parámetros posicionales.');
  }
  return params;
}

function createInMemoryDb(): IQashDatabase {
  const raw = new DatabaseSync(':memory:');
  let txQueue: Promise<void> = Promise.resolve();

  return {
    async execAsync(source) {
      raw.exec(source);
    },
    async runAsync(source, params) {
      const stmt = raw.prepare(source);
      const res = stmt.run(...bindArgs(params));
      return {
        lastInsertRowId: Number(res.lastInsertRowid),
        changes: Number(res.changes),
      };
    },
    async getFirstAsync<T>(source: string, params?: SQLiteBindParams): Promise<T | null> {
      const stmt = raw.prepare(source);
      const row = stmt.get(...bindArgs(params)) as T | undefined;
      return row ?? null;
    },
    async getAllAsync<T>(source: string, params?: SQLiteBindParams): Promise<T[]> {
      const stmt = raw.prepare(source);
      return stmt.all(...bindArgs(params)) as T[];
    },
    withTransactionAsync(task) {
      const next = txQueue.then(async () => {
        raw.exec('BEGIN IMMEDIATE');
        try {
          await task();
          raw.exec('COMMIT');
        } catch (err) {
          try {
            raw.exec('ROLLBACK');
          } catch {
            // Rollback ya aplicado.
          }
          throw err;
        }
      });
      txQueue = next.catch(() => {});
      return next;
    },
    async closeAsync() {
      raw.close();
    },
  };
}

describe('Exportación y Respaldo Local JSON / CSV E2E (Tarea A6)', () => {
  test('neutraliza CSV Injection incluyendo espacios/saltos/BiDi/ALM/soft-hyphen y sanea comillas RFC 4180', () => {
    expect(neutralizeCsvFormulaValue('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(neutralizeCsvFormulaValue('   =CMD|calc')).toBe("'=CMD|calc");
    expect(neutralizeCsvFormulaValue('\t\n+1+1')).toBe("'+1+1");
    expect(neutralizeCsvFormulaValue('\u202E\u061C\u00AD-5000')).toBe("'-5000");
    expect(neutralizeCsvFormulaValue('  @HYPERLINK("evil")')).toBe('\'@HYPERLINK("evil")');
    expect(neutralizeCsvFormulaValue('Mercado\nD1 "Norte"')).toBe('Mercado D1 "Norte"');
    expect(escapeCsvCell('  =1+1; "hola"')).toBe('"\'=1+1; ""hola"""');
    expect(escapeCsvCell(null)).toBe('""');
  });

  test('serializa base SQLite real (transacciones, préstamos/abonos, metas) a JSON y CSV sin fugas de PIN y aislando por usuario', async () => {
    const db = createInMemoryDb();
    await initializeDatabase(db);
    const exportService: LocalExportService = createLocalExportService(db);

    try {
      // Simular pin_hash almacenado en DB + pin_habilitado = 1 y segundo usuario aislado
      await db.runAsync(
        `UPDATE usuarios SET pin_habilitado = 1, pin_hash = ? WHERE id = ?`,
        ['sha256$deadbeef$secret_hash_should_never_leak', DEFAULT_USER_ID],
      );
      await db.runAsync(
        `INSERT INTO usuarios (id, nombre, email, pin_habilitado, pin_hash, created_at, updated_at)
         VALUES ('user-other', 'Otro Usuario', 'otro@qash.app', 1, 'sha256$other$secret', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      );

      // Datos de user-1 incluyendo payloads peligrosos para CSV
      await db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, ubicacion, fecha_registro, origen, ahorro_asignado)
         VALUES
           ('tx-1', ?, 'cat-salary', 1000000, 'ingreso', 'Salario Diciembre', 'Nequi', '2026-12-01T10:00:00.000Z', 'manual', 200000),
           ('tx-2', ?, 'cat-food', 45000, 'gasto', ' =CMD|calc', '\t+D1', '2026-12-02T12:00:00.000Z', 'manual', NULL)`,
        [DEFAULT_USER_ID, DEFAULT_USER_ID],
      );
      await db.runAsync(
        `INSERT INTO transacciones (id, usuario_id, categoria_id, monto, tipo, descripcion, fecha_registro, origen)
         VALUES ('tx-other', 'user-other', 'cat-food', 999999, 'gasto', 'Gasto ajeno secreto', '2026-12-02T15:00:00.000Z', 'manual')`,
      );

      await db.runAsync(
        `INSERT INTO prestamos (id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes, tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado, fecha_creacion, fecha_pactada, observaciones)
         VALUES ('loan-1', ?, 'por_cobrar', '=Juan', 100000, 'porcentaje', 10, 110000, 60000, 'abonado', '2026-12-01T08:00:00.000Z', '2026-12-30', 'Préstamo QA')`,
        [DEFAULT_USER_ID],
      );
      await db.runAsync(
        `INSERT INTO abonos (id, prestamo_id, monto_abonado, fecha_abono, nota)
         VALUES ('pay-1', 'loan-1', 50000, '2026-12-03T09:00:00.000Z', '+Abono 1')`,
      );

      await db.runAsync(
        `INSERT INTO prestamos (id, usuario_id, tipo, contacto_nombre, monto_inicial, modo_interes, tasa_o_valor_interes, total_a_pagar, saldo_pendiente, estado, fecha_creacion)
         VALUES ('loan-other', 'user-other', 'por_pagar', 'Acreedor Ajeno', 50000, 'ninguno', 0, 50000, 50000, 'pendiente', '2026-12-01T08:00:00.000Z')`,
      );
      await db.runAsync(
        `INSERT INTO abonos (id, prestamo_id, monto_abonado, fecha_abono, nota)
         VALUES ('pay-other', 'loan-other', 1000, '2026-12-03T10:00:00.000Z', 'Abono ajeno')`,
      );

      await db.runAsync(
        `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual, fecha_limite)
         VALUES ('goal-1', ?, '@Fondo Emergencia', 500000, 200000, '2027-06-01')`,
        [DEFAULT_USER_ID],
      );
      await db.runAsync(
        `INSERT INTO metas_ahorro (id, usuario_id, titulo, monto_objetivo, monto_actual)
         VALUES ('goal-other', 'user-other', 'Meta Ajena', 100000, 10000)`,
      );
      await db.runAsync(
        `INSERT INTO notificaciones_pendientes (id, usuario_id, app_origen, tipo, monto, comercio_o_contacto, texto_original, fecha_detectada, dedupe_key)
         VALUES ('notif-1', ?, 'nequi', 'gasto', 15000, 'D1', 'Pagaste $15.000 en D1', '2026-12-03T12:00:00.000Z', 'dedupe-notif-1')`,
        [DEFAULT_USER_ID],
      );

      // 1) JSON export válido y sin secretos ni fuga de otro usuario
      const jsonText = await exportService.exportDatabaseToJson({
        usuarioId: DEFAULT_USER_ID,
        exportedAt: '2026-12-08T12:00:00.000Z',
      });
      expect(jsonText).not.toContain('pin_hash');
      expect(jsonText).not.toContain('pin_codigo');
      expect(jsonText).not.toContain('deadbeef');
      expect(jsonText).not.toContain('Gasto ajeno secreto');
      expect(jsonText).not.toContain('Acreedor Ajeno');
      expect(jsonText).not.toContain('Abono ajeno');
      expect(jsonText).not.toContain('Meta Ajena');

      const parsedBackup = parseAndValidateJsonBackup(jsonText);
      expect(parsedBackup).not.toBeNull();
      expect(parsedBackup?.metadata.app).toBe('Qash');
      expect(parsedBackup?.profile.pin_habilitado).toBe(true);
      expect(parsedBackup?.transactions).toHaveLength(2);
      expect(parsedBackup?.loans).toHaveLength(1);
      expect(parsedBackup?.loanPayments).toHaveLength(1);
      expect(parsedBackup?.savingsGoals).toHaveLength(1);
      expect(parsedBackup?.pendingNotifications).toHaveLength(1);
      // Saldo real: 1M ingreso - 200k ahorro - 45k gasto - 100k prestado + 50k abono = 705.000
      expect(parsedBackup?.summary.saldo_disponible).toBe(705000);
      expect(parsedBackup?.summary.saldo_ahorro).toBe(200000);

      // Usuario secundario NO recibe notificaciones globales V1 ni datos del usuario principal (A6-02)
      const otherBackup = await exportService.buildBackupPayload({ usuarioId: 'user-other' });
      expect(otherBackup.pendingNotifications).toEqual([]);
      expect(otherBackup.transactions.map((t) => t.id)).toEqual(['tx-other']);

      // 2) CSV unificado ('ledger') RFC 4180 CRLF incluye transacciones, préstamo, abono y meta neutralizados
      const ledgerCsv = await exportService.exportDatabaseToCsv({ usuarioId: DEFAULT_USER_ID });
      expect(ledgerCsv.split('\r\n')).toHaveLength(6); // header + 2 tx + 1 loan + 1 payment + 1 goal
      expect(ledgerCsv).toContain('"\'=CMD|calc"');
      expect(ledgerCsv).toContain('"\'+D1"');
      expect(ledgerCsv).toContain('"\'=Juan"');
      expect(ledgerCsv).toContain('"\'+Abono 1"');
      expect(ledgerCsv).toContain('"\'@Fondo Emergencia"');
      expect(ledgerCsv).not.toContain('Gasto ajeno secreto');

      // 3) CSV individuales también válidos
      const txCsv = await exportService.exportDatabaseToCsv({
        usuarioId: DEFAULT_USER_ID,
        csvScope: 'transactions',
      });
      expect(txCsv.split('\r\n')).toHaveLength(3);
      expect(txCsv).toContain('"\'=CMD|calc"');

      const loansCsv = await exportService.exportDatabaseToCsv({
        usuarioId: DEFAULT_USER_ID,
        csvScope: 'loans',
      });
      expect(loansCsv.split('\r\n')).toHaveLength(3);
      expect(loansCsv).toContain('"\'=Juan"');

      const goalsCsv = await exportService.exportDatabaseToCsv({
        usuarioId: DEFAULT_USER_ID,
        csvScope: 'savings_goals',
      });
      expect(goalsCsv.split('\r\n')).toHaveLength(2);
      expect(goalsCsv).toContain('"\'@Fondo Emergencia"');

      // 4) Usuario inexistente falla explícitamente
      await expect(exportService.exportDatabaseToJson({ usuarioId: 'no-existe' })).rejects.toThrow();

      // 5) parseAndValidateJsonBackup bloquea Prototype Pollution y objetos corruptos (A6-01)
      const protoPayload = jsonText.replace('"metadata": {', '"__proto__": {"polluted": true}, "metadata": {');
      expect(parseAndValidateJsonBackup(protoPayload)).toBeNull();
      const brokenTxPayload = JSON.parse(jsonText) as Record<string, unknown>;
      brokenTxPayload.summary = null;
      expect(parseAndValidateJsonBackup(JSON.stringify(brokenTxPayload))).toBeNull();

      // 6) Snapshot serializer directo limpia legacy pin_codigo y filtra transacciones de otros usuarios (A6-04)
      const snapshotJson = serializeSnapshotToJson({
        ...parsedBackup!,
        profile: { ...parsedBackup!.profile, pin_codigo: '9999' },
        transactions: [
          ...parsedBackup!.transactions,
          {
            id: 'tx-intruder',
            usuario_id: 'user-other',
            categoria_id: 'cat-food',
            monto: 50000,
            tipo: 'gasto',
            descripcion: 'Ajeno infiltrado',
            fecha_registro: '2026-12-03T00:00:00.000Z',
            origen: 'manual',
          },
        ],
      });
      expect(snapshotJson).not.toContain('pin_codigo');
      expect(snapshotJson).not.toContain('9999');
      expect(snapshotJson).not.toContain('Ajeno infiltrado');
    } finally {
      await db.closeAsync();
    }
  });

  test('validación de nombres contra path traversal, entrega nativa (expo-file-system + Sharing) y descarga Web', async () => {
    // Path traversal y extensiones inválidas rechazadas
    for (const badName of ['../evil.json', 'dir/file.csv', 'a\\b.json', 'respaldo.exe', '', '..']) {
      expect(() => assertSafeExportFileName(badName)).toThrow();
    }
    expect(() => assertSafeExportFileName('respaldo.csv', 'json')).toThrow();
    expect(assertSafeExportFileName('qash-backup_01.json', 'json')).toBe('qash-backup_01.json');

    const generatedName = buildExportFileName('csv', 'qash-respaldo', new Date('2026-12-08T15:30:45Z'));
    expect(generatedName).toMatch(/^qash-respaldo-20261208-153045-[0-9a-f]{8}\.csv$/);

    // Entrega nativa efímera en caché -> crea, escribe, comparte y elimina archivo temporal en finally
    const calls: string[] = [];
    const fakeHandle: LocalFileHandle = {
      uri: 'file:///cache/qash-backup.json',
      create: jest.fn(() => calls.push('create')),
      write: jest.fn(() => calls.push('write')),
      delete: jest.fn(() => calls.push('delete')),
    };
    const shareMock = {
      isAvailableAsync: jest.fn(async () => true),
      shareAsync: jest.fn(async () => {
        calls.push('share');
      }),
    };

    const nativeRes = await deliverLocalBackupFile(
      { format: 'json', content: '{"ok":true}', fileName: 'qash-backup.json' },
      {
        platformOs: 'android',
        createNativeFile: () => fakeHandle,
        sharing: shareMock,
      },
    );
    expect(nativeRes.ok).toBe(true);
    expect(nativeRes.mode).toBe('native-share');
    expect(nativeRes.shared).toBe(true);
    expect(nativeRes.deletedTempFile).toBe(true);
    expect(nativeRes.uri).toBeUndefined();
    expect(calls).toEqual(['create', 'write', 'share', 'delete']);

    // Entrega nativa persistente en Documents -> conserva URI y NO elimina archivo
    const persistentHandle: LocalFileHandle = {
      uri: 'file:///docs/qash-keep.csv',
      create: jest.fn(),
      write: jest.fn(),
      delete: jest.fn(),
    };
    const persistRes = await deliverLocalBackupFile(
      {
        format: 'csv',
        content: 'seccion,id\ntransaccion,1',
        fileName: 'qash-keep.csv',
        retainInDocuments: true,
        shareOnNative: false,
      },
      {
        platformOs: 'ios',
        createNativeFile: () => persistentHandle,
        sharing: shareMock,
      },
    );
    expect(persistRes.ok).toBe(true);
    expect(persistRes.mode).toBe('native-saved');
    expect(persistRes.uri).toBe('file:///docs/qash-keep.csv');
    expect(persistRes.deletedTempFile).toBe(false);
    expect(persistentHandle.delete).not.toHaveBeenCalled();

    // Error al escribir en sistema de archivos se reporta explícitamente y limpia handle temporal
    const brokenHandle: LocalFileHandle = {
      uri: 'file:///cache/fail.json',
      create: jest.fn(),
      write: jest.fn(() => {
        throw new Error('Disk full');
      }),
      delete: jest.fn(),
    };
    const failRes = await deliverLocalBackupFile(
      { format: 'json', content: '{"test":1}', fileName: 'fail.json' },
      {
        platformOs: 'android',
        createNativeFile: () => brokenHandle,
        sharing: shareMock,
      },
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toBe('Disk full');
    expect(failRes.deletedTempFile).toBe(true);

    // Si sharing no está disponible y retainInDocuments es false, NO devuelve ok: true falso positivo (A6-03)
    const okCacheHandle: LocalFileHandle = {
      uri: 'file:///cache/unshared.json',
      create: jest.fn(),
      write: jest.fn(),
      delete: jest.fn(),
    };
    const noShareRes = await deliverLocalBackupFile(
      { format: 'json', content: '{"test":1}', fileName: 'unshared.json' },
      {
        platformOs: 'android',
        createNativeFile: () => okCacheHandle,
        sharing: { isAvailableAsync: async () => false, shareAsync: jest.fn() },
      },
    );
    expect(noShareRes.ok).toBe(false);
    expect(noShareRes.deletedTempFile).toBe(true);
    expect(noShareRes.error).toMatch(/Compartir no está disponible/);

    const noShareFlagRes = await deliverLocalBackupFile(
      { format: 'json', content: '{"test":1}', fileName: 'unshared2.json', shareOnNative: false, retainInDocuments: false },
      {
        platformOs: 'android',
        createNativeFile: () => okCacheHandle,
        sharing: shareMock,
      },
    );
    expect(noShareFlagRes.ok).toBe(false);
    expect(noShareFlagRes.deletedTempFile).toBe(false);

    // Web download
    const webDownload = jest.fn();
    const webRes = await deliverLocalBackupFile(
      { format: 'csv', content: 'a,b\n1,2', fileName: 'web-respaldo.csv' },
      {
        platformOs: 'web',
        webDownloader: { download: webDownload },
      },
    );
    expect(webRes.ok).toBe(true);
    expect(webRes.mode).toBe('web-download');
    expect(webDownload).toHaveBeenCalledWith(
      'web-respaldo.csv',
      'a,b\n1,2',
      'text/csv;charset=utf-8',
    );

    // Helpers de exportación directa sin BD
    expect(exportTransactionsToCsv([], [])).toBe(
      'id,fecha_registro,tipo,categoria_id,categoria_nombre,monto,descripcion,ubicacion,origen,ahorro_asignado',
    );
    expect(exportLoansToCsv([], [])).toContain('prestamo_id');
    expect(exportSavingsGoalsToCsv([])).toContain('porcentaje_completado');
    expect(exportFullLedgerToCsv({ transactions: [], categories: [], loans: [], loanPayments: [], savingsGoals: [] })).toContain(
      'seccion,id,fecha',
    );
  });
});
