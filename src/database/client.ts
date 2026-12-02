import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { initializeDatabase } from './migrations';
import type { IQashDatabase } from './types';

export const QASH_DB_NAME = 'qash.db';

const SAFE_DB_NAME_RE = /^[a-zA-Z0-9_-]+(\.db)?$/;

const dbPromises = new Map<string, Promise<IQashDatabase>>();
const closingPromises = new Map<string, Promise<void>>();

/**
 * Valida que el nombre de la base de datos no contenga rutas ni caracteres inseguros.
 */
export function assertValidDatabaseName(dbName: string): void {
  if (!SAFE_DB_NAME_RE.test(dbName)) {
    throw new Error(`Nombre de base de datos inválido: "${dbName}"`);
  }
}

/**
 * Envuelve una instancia nativa de `expo-sqlite` en la interfaz `IQashDatabase`,
 * serializando transacciones mediante mutex local para evitar colisiones concurrentes.
 */
export function adaptExpoSQLiteDatabase(nativeDb: SQLiteDatabase): IQashDatabase {
  let txQueue: Promise<void> = Promise.resolve();

  return {
    execAsync: (source) => nativeDb.execAsync(source),
    runAsync: (source, params) =>
      params === undefined ? nativeDb.runAsync(source) : nativeDb.runAsync(source, params),
    getFirstAsync: (source, params) =>
      params === undefined
        ? nativeDb.getFirstAsync(source)
        : nativeDb.getFirstAsync(source, params),
    getAllAsync: (source, params) =>
      params === undefined
        ? nativeDb.getAllAsync(source)
        : nativeDb.getAllAsync(source, params),
    withTransactionAsync: (task) => {
      const next = txQueue.then(() => nativeDb.withTransactionAsync(task));
      txQueue = next.catch(() => {});
      return next;
    },
    closeAsync: () => nativeDb.closeAsync(),
  };
}

/**
 * Abre la base SQLite local de forma segura ante concurrencia, ejecuta migraciones
 * pendientes y garantiza el cierre del descriptor si la inicialización falla.
 */
export function openQashDatabase(dbName: string = QASH_DB_NAME): Promise<IQashDatabase> {
  assertValidDatabaseName(dbName);

  const existing = dbPromises.get(dbName);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    const pendingClose = closingPromises.get(dbName);
    if (pendingClose) {
      await pendingClose;
    }

    const nativeDb = await openDatabaseAsync(dbName);
    const db = adaptExpoSQLiteDatabase(nativeDb);
    try {
      await initializeDatabase(db);
      return db;
    } catch (err) {
      await db.closeAsync().catch(() => {});
      throw err;
    }
  })().catch((err) => {
    if (dbPromises.get(dbName) === initPromise) {
      dbPromises.delete(dbName);
    }
    throw err;
  });

  dbPromises.set(dbName, initPromise);
  return initPromise;
}

/**
 * Cierra y limpia la instancia cacheada esperando cualquier operación previa en curso.
 */
export async function closeQashDatabase(dbName: string = QASH_DB_NAME): Promise<void> {
  assertValidDatabaseName(dbName);

  const pending = dbPromises.get(dbName);
  if (!pending) {
    const inFlightClose = closingPromises.get(dbName);
    if (inFlightClose) {
      await inFlightClose;
    }
    return;
  }

  dbPromises.delete(dbName);

  const previousClose = closingPromises.get(dbName);
  let closeOp: Promise<void> | undefined;
  closeOp = (async () => {
    try {
      if (previousClose) {
        await previousClose;
      }
      const db = await pending;
      await db.closeAsync();
    } catch {
      // Si falló la apertura, no queda conexión abierta que cerrar.
    } finally {
      if (closeOp && closingPromises.get(dbName) === closeOp) {
        closingPromises.delete(dbName);
      }
    }
  })();

  closingPromises.set(dbName, closeOp);
  await closeOp;
}
