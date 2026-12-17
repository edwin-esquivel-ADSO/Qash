import {
  isSqliteStorageAvailable,
  openQashStoreFacade,
  type OpenQashStoreOptions,
  type QashStoreFacade,
} from './qashStoreFacade';

/**
 * Abre la fachada SQLite nativa en Android/iOS; devuelve `null` si el entorno
 * no soporta SQLite o no tiene binario nativo enlazado.
 */
export async function tryOpenNativeQashStore(
  options: OpenQashStoreOptions = {},
): Promise<QashStoreFacade | null> {
  if (!isSqliteStorageAvailable()) {
    return null;
  }
  try {
    return await openQashStoreFacade(options);
  } catch {
    return null;
  }
}
