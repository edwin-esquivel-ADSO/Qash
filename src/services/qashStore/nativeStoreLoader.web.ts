import type { OpenQashStoreOptions, QashStoreFacade } from './qashStoreFacade';

/**
 * Stub seguro para Web: evita empaquetar `expo-sqlite` WASM en el bundle Web.
 */
export async function tryOpenNativeQashStore(
  _options: OpenQashStoreOptions = {},
): Promise<QashStoreFacade | null> {
  return null;
}
