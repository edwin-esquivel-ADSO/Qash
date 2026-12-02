import { DATABASE_MIGRATIONS, PRAGMA_STATEMENTS, SCHEMA_VERSION } from './schema';
import { seedInitialData } from './seed';
import type { DatabaseInitResult, IQashDatabase } from './types';

interface MigrationRow {
  version: number | null;
}

/**
 * Consulta la versión actual registrada en `schema_migrations` (0 si aún no existe).
 */
export async function getCurrentSchemaVersion(db: IQashDatabase): Promise<number> {
  const tableRow = await db.getFirstAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  if (!tableRow) {
    return 0;
  }

  const versionRow = await db.getFirstAsync<MigrationRow>(
    'SELECT MAX(version) AS version FROM schema_migrations',
  );
  return versionRow?.version ?? 0;
}

/**
 * Configura PRAGMAs críticos (integridad referencial, WAL y busy_timeout) y ejecuta
 * verificación de versión + migraciones pendientes + semilla de forma atómica.
 */
export async function initializeDatabase(db: IQashDatabase): Promise<DatabaseInitResult> {
  for (const pragma of PRAGMA_STATEMENTS) {
    await db.execAsync(pragma);
  }

  const sortedMigrations = [...DATABASE_MIGRATIONS].sort((a, b) => a.version - b.version);
  let migrated = false;
  let finalVersion = SCHEMA_VERSION;

  await db.withTransactionAsync(async () => {
    const currentVersion = await getCurrentSchemaVersion(db);
    const pending = sortedMigrations.filter((m) => m.version > currentVersion);

    if (pending.length > 0) {
      for (const migration of pending) {
        for (const stmt of migration.statements) {
          await db.execAsync(stmt);
        }
        await db.runAsync(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
          [migration.version, new Date().toISOString()],
        );
      }
      migrated = true;
      finalVersion = pending[pending.length - 1]?.version ?? SCHEMA_VERSION;
    } else {
      finalVersion = currentVersion || SCHEMA_VERSION;
    }

    await seedInitialData(db);
  });

  return { version: finalVersion, migrated };
}
