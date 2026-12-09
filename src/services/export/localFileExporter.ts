import * as ExpoCrypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

export type LocalBackupFormat = 'json' | 'csv';

export interface LocalFileHandle {
  uri: string;
  create: (options?: { overwrite?: boolean }) => void;
  write: (content: string) => void;
  delete: () => void;
}

export interface LocalSharingAdapter {
  isAvailableAsync: () => Promise<boolean>;
  shareAsync: (
    url: string,
    options?: { mimeType?: string; dialogTitle?: string; UTI?: string },
  ) => Promise<void>;
}

export interface WebDownloadAdapter {
  download: (fileName: string, content: string, mimeType: string) => void;
}

export interface DeliverLocalBackupOptions {
  format: LocalBackupFormat;
  content: string;
  fileName?: string;
  dialogTitle?: string;
  retainInDocuments?: boolean;
  shareOnNative?: boolean;
}

export interface LocalBackupDeliveryResult {
  ok: boolean;
  mode: 'web-download' | 'native-share' | 'native-saved';
  format: LocalBackupFormat;
  fileName: string;
  uri?: string;
  byteLength: number;
  shared: boolean;
  deletedTempFile: boolean;
  error?: string;
}

export interface LocalFileExporterDeps {
  platformOs?: string;
  createNativeFile?: (fileName: string, persistent: boolean) => LocalFileHandle;
  sharing?: LocalSharingAdapter;
  webDownloader?: WebDownloadAdapter;
}

const SAFE_EXPORT_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\.(?:json|csv)$/;
const SAFE_PREFIX_RE = /^[a-zA-Z0-9_-]{1,32}$/;

/**
 * Valida estrictamente nombres de archivo de respaldo bloqueando path traversal (`..`, `/`, `\`)
 * o extensiones distintas a `.json` / `.csv` (CWE-22).
 */
export function assertSafeExportFileName(fileName: string, expectedFormat?: LocalBackupFormat): string {
  if (typeof fileName !== 'string') {
    throw new Error('El nombre del archivo de respaldo debe ser texto válido.');
  }
  const trimmed = fileName.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    !SAFE_EXPORT_FILENAME_RE.test(trimmed)
  ) {
    throw new Error('Nombre de archivo inseguro para exportación local.');
  }
  if (expectedFormat && !trimmed.toLowerCase().endsWith(`.${expectedFormat}`)) {
    throw new Error(`La extensión del archivo debe coincidir con .${expectedFormat}.`);
  }
  return trimmed;
}

function getShortRandomSuffix(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(4);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  if (typeof ExpoCrypto.randomUUID === 'function') {
    return ExpoCrypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  throw new Error('No hay generador criptográfico seguro disponible para crear el respaldo.');
}

/**
 * Genera un nombre de archivo único con timestamp UTC y sufijo CSPRNG evitando colisiones
 * o sobreescrituras silenciosas en caché.
 */
export function buildExportFileName(
  format: LocalBackupFormat,
  prefix: string = 'qash-respaldo',
  now: Date = new Date(),
): string {
  if (format !== 'json' && format !== 'csv') {
    throw new Error('Formato de exportación inválido: solo se permite json o csv.');
  }
  const cleanPrefix = SAFE_PREFIX_RE.test(prefix.trim()) ? prefix.trim() : 'qash-respaldo';
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  const ss = String(now.getUTCSeconds()).padStart(2, '0');
  const suffix = getShortRandomSuffix();
  return `${cleanPrefix}-${y}${m}${d}-${hh}${mm}${ss}-${suffix}.${format}`;
}

function createDefaultWebDownloader(): WebDownloadAdapter | undefined {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof URL.revokeObjectURL !== 'function'
  ) {
    return undefined;
  }
  return {
    download(fileName: string, content: string, mimeType: string) {
      let url: string | null = null;
      let link: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        url = URL.createObjectURL(blob);
        link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.style.display = 'none';
        document.body?.appendChild(link);
        link.click();
      } finally {
        link?.remove();
        if (url) {
          const objectUrl = url;
          const timer = setTimeout(() => {
            URL.revokeObjectURL(objectUrl);
          }, 1500) as unknown as { unref?: () => void };
          timer?.unref?.();
        }
      }
    },
  };
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  try {
    return encodeURIComponent(text).replace(/%[0-9A-F]{2}/gi, 'x').length;
  } catch {
    return text.length;
  }
}

/**
 * Entrega o guarda un respaldo JSON/CSV 100% local en Web (descarga Blob) o Móvil
 * (`expo-file-system` + `expo-sharing`), garantizando limpieza segura de temporales.
 */
export async function deliverLocalBackupFile(
  options: DeliverLocalBackupOptions,
  deps: LocalFileExporterDeps = {},
): Promise<LocalBackupDeliveryResult> {
  if (!options || typeof options !== 'object') {
    throw new Error('Opciones inválidas para entrega local de respaldo.');
  }
  const { format, content } = options;
  if (format !== 'json' && format !== 'csv') {
    throw new Error('Formato de exportación inválido: solo se permite json o csv.');
  }
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('El contenido del respaldo no puede estar vacío.');
  }

  const fileName = options.fileName
    ? assertSafeExportFileName(options.fileName, format)
    : buildExportFileName(format);
  const mimeType = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
  const uti = format === 'json' ? 'public.json' : 'public.comma-separated-values-text';
  const platformOs = deps.platformOs ?? Platform.OS;
  const byteLength = computeUtf8ByteLength(content);

  if (platformOs === 'web') {
    const downloader = deps.webDownloader ?? createDefaultWebDownloader();
    if (!downloader) {
      return {
        ok: false,
        mode: 'web-download',
        format,
        fileName,
        byteLength,
        shared: false,
        deletedTempFile: false,
        error: 'Descarga directa no disponible en este entorno Web.',
      };
    }
    try {
      downloader.download(fileName, content, mimeType);
      return {
        ok: true,
        mode: 'web-download',
        format,
        fileName,
        byteLength,
        shared: false,
        deletedTempFile: false,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        mode: 'web-download',
        format,
        fileName,
        byteLength,
        shared: false,
        deletedTempFile: false,
        error: err instanceof Error ? err.message : 'Error descargando archivo local en Web.',
      };
    }
  }

  const persistent = options.retainInDocuments === true;
  const shouldShare = options.shareOnNative !== false;
  if (!persistent && !shouldShare) {
    return {
      ok: false,
      mode: 'native-saved',
      format,
      fileName,
      byteLength,
      shared: false,
      deletedTempFile: false,
      error: 'Para guardar en dispositivo móvil sin compartir debes habilitar retainInDocuments.',
    };
  }

  const createFile =
    deps.createNativeFile ??
    ((name: string, keepInDocs: boolean) =>
      new File(keepInDocs ? Paths.document : Paths.cache, name) as unknown as LocalFileHandle);
  const sharing = deps.sharing ?? Sharing;

  let handle: LocalFileHandle | null = null;
  let shared = false;
  let output: LocalBackupDeliveryResult;

  try {
    handle = createFile(fileName, persistent);
    handle.create({ overwrite: true });
    handle.write(content);

    if (shouldShare) {
      const canShare = await sharing.isAvailableAsync();
      if (canShare) {
        await sharing.shareAsync(handle.uri, {
          mimeType,
          dialogTitle: options.dialogTitle ?? 'Exportar respaldo local Qash',
          UTI: uti,
        });
        shared = true;
      }
    }

    if (!shared && !persistent) {
      output = {
        ok: false,
        mode: 'native-share',
        format,
        fileName,
        byteLength,
        shared: false,
        deletedTempFile: false,
        error: 'Compartir no está disponible en este dispositivo y no se habilitó guardado persistente en Documentos.',
      };
    } else {
      const resultUri = persistent ? handle.uri : undefined;
      output = {
        ok: true,
        mode: shared ? 'native-share' : 'native-saved',
        format,
        fileName,
        uri: resultUri,
        byteLength,
        shared,
        deletedTempFile: false,
      };
    }
  } catch (err: unknown) {
    output = {
      ok: false,
      mode: shouldShare ? 'native-share' : 'native-saved',
      format,
      fileName,
      byteLength,
      shared: false,
      deletedTempFile: false,
      error: err instanceof Error ? err.message : 'Error escribiendo o compartiendo el respaldo local.',
    };
  } finally {
    if (handle && !persistent) {
      try {
        handle.delete();
        if (output!) {
          output.deletedTempFile = true;
        }
      } catch {
        // Si falló la limpieza en caché, deletedTempFile permanece en false.
      }
    }
  }

  return output;
}
