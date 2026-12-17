import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const PIN_HASH_KEY = 'qash_pin_hash_v1';
const PIN_LOCKOUT_KEY = 'qash_pin_lockout_v1';
const RECOVERY_HASH_KEY = 'qash_recovery_hash_v1';
const PRIMARY_LEGACY_IDS = new Set(['default', 'user-1', 'user-local-1']);

function sanitizeAccountScope(userId?: string): string {
  const raw = typeof userId === 'string' ? userId.trim() : '';
  if (!raw) return 'default';
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  return safe || 'default';
}

export function getPinHashStorageKey(userId?: string): string {
  const scope = sanitizeAccountScope(userId);
  return scope === 'default' ? PIN_HASH_KEY : `${PIN_HASH_KEY}__${scope}`;
}

export function getPinLockoutStorageKey(userId?: string): string {
  const scope = sanitizeAccountScope(userId);
  return scope === 'default' ? PIN_LOCKOUT_KEY : `${PIN_LOCKOUT_KEY}__${scope}`;
}

function isLegacyCapableAccount(userId?: string): boolean {
  return PRIMARY_LEGACY_IDS.has(sanitizeAccountScope(userId));
}

export const PBKDF2_ITERATIONS = 10_000;
export const MAX_PIN_ATTEMPTS_BEFORE_LOCK = 5;
export const LOCKOUT_DURATIONS_MS = [30_000, 60_000, 120_000, 300_000] as const;

const WEAK_PINS = new Set([
  '0000',
  '1234',
  '4321',
  '0123',
  '3210',
  '1122',
  '2211',
  '1212',
  '2121',
  '2000',
  '2024',
  '2025',
  '2026',
  '12345',
  '54321',
  '01234',
  '123456',
  '654321',
  '012345',
]);

const WEAK_PASSWORD_CORES = new Set([
  'password',
  'admin',
  'qwerty',
  'qash',
  'welcome',
  'secret',
  'usuario',
  'clave',
  'temporal',
  'contrasena',
  'test',
  'demo',
]);

export interface PinLockoutState {
  failedAttempts: number;
  lockedUntil: number;
}

const lockoutOpQueues = new Map<string, Promise<unknown>>();

function runSerializedLockout<T>(scopeKey: string, task: () => Promise<T>): Promise<T> {
  const prev = lockoutOpQueues.get(scopeKey) ?? Promise.resolve();
  const next = prev.then(task, task);
  lockoutOpQueues.set(
    scopeKey,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(message: Uint8Array): Uint8Array {
  const msgLen = message.length;
  const bitLen = msgLen * 8;
  const paddedLen = Math.ceil((msgLen + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(message);
  padded[msgLen] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256Bytes(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = new Uint8Array(blockSize);
  if (key.length > blockSize) {
    k.set(sha256Bytes(key));
  } else {
    k.set(key);
  }
  const oPad = new Uint8Array(blockSize + 32);
  const iPad = new Uint8Array(blockSize + data.length);
  for (let i = 0; i < blockSize; i += 1) {
    oPad[i] = k[i] ^ 0x5c;
    iPad[i] = k[i] ^ 0x36;
  }
  iPad.set(data, blockSize);
  oPad.set(sha256Bytes(iPad), blockSize);
  return sha256Bytes(oPad);
}

function utf8EncodeBytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i += 1) {
    if (encoded[i] === '%') {
      bytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return new Uint8Array(bytes);
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeSecretInput(secret: string): string {
  if (typeof secret !== 'string') return '';
  if (/^\s*\d+\s*$/.test(secret)) {
    return secret.trim();
  }
  return secret;
}

async function derivePbkdf2Sha256Hex(
  secret: string,
  saltHex: string,
  iterations: number,
): Promise<string> {
  const passwordBytes = utf8EncodeBytes(secret);
  const saltBytes = hexToBytes(saltHex);
  if (!saltBytes || saltBytes.length === 0) {
    throw new Error('Sal criptográfica inválida.');
  }

  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.deriveBits === 'function') {
    const rawKey = await subtle.importKey(
      'raw',
      passwordBytes.buffer.slice(
        passwordBytes.byteOffset,
        passwordBytes.byteOffset + passwordBytes.byteLength,
      ) as ArrayBuffer,
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const derivedBits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: saltBytes.buffer.slice(
          saltBytes.byteOffset,
          saltBytes.byteOffset + saltBytes.byteLength,
        ) as ArrayBuffer,
        iterations,
      },
      rawKey,
      256,
    );
    return bytesToHex(new Uint8Array(derivedBits));
  }

  const block1Input = new Uint8Array(saltBytes.length + 4);
  block1Input.set(saltBytes);
  block1Input[saltBytes.length] = 0;
  block1Input[saltBytes.length + 1] = 0;
  block1Input[saltBytes.length + 2] = 0;
  block1Input[saltBytes.length + 3] = 1;

  let u = hmacSha256Bytes(passwordBytes, block1Input);
  const result = new Uint8Array(u);
  for (let i = 1; i < iterations; i += 1) {
    u = hmacSha256Bytes(passwordBytes, u);
    for (let j = 0; j < 32; j += 1) {
      result[j] ^= u[j];
    }
  }
  return bytesToHex(result);
}

/**
 * Lee y escribe secretos exigiendo SecureStore (Keystore/Keychain) en móvil sin degradar
 * silenciosamente a AsyncStorage no cifrado.
 */
async function setSecureItem(key: string, value: string): Promise<void> {
  if (Platform.OS !== 'web') {
    const available = await SecureStore.isAvailableAsync();
    if (!available) {
      throw new Error(
        'El almacenamiento seguro del dispositivo (Keystore/Keychain) no está disponible.',
      );
    }
    await SecureStore.setItemAsync(key, value);
    return;
  }
  await AsyncStorage.setItem(`@${key}`, value);
}

async function getSecureItem(key: string): Promise<string | null> {
  if (Platform.OS !== 'web') {
    const available = await SecureStore.isAvailableAsync();
    if (!available) {
      throw new Error(
        'El almacenamiento seguro del dispositivo (Keystore/Keychain) no está disponible.',
      );
    }
    return await SecureStore.getItemAsync(key);
  }
  return await AsyncStorage.getItem(`@${key}`);
}

async function deleteSecureItem(key: string): Promise<void> {
  if (Platform.OS !== 'web') {
    const available = await SecureStore.isAvailableAsync();
    if (!available) {
      throw new Error(
        'El almacenamiento seguro del dispositivo (Keystore/Keychain) no está disponible.',
      );
    }
    await SecureStore.deleteItemAsync(key);
    return;
  }
  await AsyncStorage.removeItem(`@${key}`);
}

export function isWeakPin(rawPin: string): boolean {
  const clean = rawPin.trim();
  if (WEAK_PINS.has(clean)) return true;
  if (/^(\d)\1+$/.test(clean)) return true;
  if ('0123456789'.includes(clean) || '9876543210'.includes(clean)) return true;
  return false;
}

export function isWeakPassword(rawPassword: string): boolean {
  const normalized = typeof rawPassword === 'string' ? rawPassword.toLowerCase() : '';
  const trimmed = normalized.trim();
  if (trimmed.length < 8) return true;
  if (['password', '12345678', 'qwerty12', 'admin123', 'qash1234'].includes(trimmed)) return true;
  if (/^(.)\1+$/.test(trimmed) || /(.)\1{4,}/.test(trimmed)) return true;
  const alphaCore = trimmed.replace(/[^a-z]/g, '');
  if (alphaCore && WEAK_PASSWORD_CORES.has(alphaCore)) return true;
  return false;
}

export function validateNewPin(rawPin: string): {
  valid: boolean;
  clean?: string;
  error?: string;
} {
  if (typeof rawPin !== 'string') {
    return { valid: false, error: 'El PIN debe tener entre 4 y 6 dígitos numéricos.' };
  }
  const clean = rawPin.trim();
  if (!/^\d{4,6}$/.test(clean)) {
    return { valid: false, error: 'El PIN debe tener entre 4 y 6 dígitos numéricos.' };
  }
  if (isWeakPin(clean)) {
    return {
      valid: false,
      error: 'Elige un PIN más seguro (evita secuencias como 0000, 1234, 2345 o dígitos repetidos).',
    };
  }
  return { valid: true, clean };
}

export function validateStrongPassword(rawPassword: string): {
  valid: boolean;
  clean?: string;
  error?: string;
} {
  if (typeof rawPassword !== 'string') {
    return { valid: false, error: 'Ingresa una contraseña segura.' };
  }
  if (rawPassword.length === 0 || !rawPassword.trim()) {
    return { valid: false, error: 'Ingresa una contraseña segura.' };
  }
  if (rawPassword.length < 8 || rawPassword.length > 64) {
    return {
      valid: false,
      error: 'La contraseña debe tener entre 8 y 64 caracteres.',
    };
  }
  if (
    !/[a-zA-Z]/.test(rawPassword) ||
    !/\d/.test(rawPassword) ||
    !/[^a-zA-Z0-9\s]/.test(rawPassword)
  ) {
    return {
      valid: false,
      error: 'Mezcla letras, números y al menos un símbolo único (ej. ! @ # $ % *).',
    };
  }
  if (isWeakPassword(rawPassword)) {
    return {
      valid: false,
      error: 'Evita contraseñas obvias, nombres comunes o caracteres repetidos.',
    };
  }
  return { valid: true, clean: rawPassword };
}

export interface PasswordStrengthReport {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Muy débil' | 'Débil' | 'Media' | 'Fuerte' | 'Muy fuerte';
  percent: number;
  checks: {
    minLength: boolean;
    hasLetters: boolean;
    hasMixedCase: boolean;
    hasNumbers: boolean;
    hasUniqueSymbol: boolean;
    noWeakPattern: boolean;
  };
}

export function evaluatePasswordStrength(rawPassword: string): PasswordStrengthReport {
  const source = typeof rawPassword === 'string' ? rawPassword : '';
  const minLength = source.length >= 8;
  const hasLetters = /[a-zA-Z]/.test(source);
  const hasMixedCase = /[a-z]/.test(source) && /[A-Z]/.test(source);
  const hasNumbers = /\d/.test(source);
  const uniqueSymbols = new Set(source.match(/[^a-zA-Z0-9\s]/g) ?? []);
  const hasUniqueSymbol = uniqueSymbols.size >= 1;
  const weakPattern = isWeakPassword(source);
  const noWeakPattern = Boolean(source.trim()) && !weakPattern;
  const checks = {
    minLength,
    hasLetters,
    hasMixedCase,
    hasNumbers,
    hasUniqueSymbol,
    noWeakPattern,
  };

  if (!source.trim()) {
    return {
      score: 0,
      label: 'Muy débil',
      percent: 8,
      checks,
    };
  }

  let points = 0;
  if (minLength) points += 1;
  if (source.length >= 12) points += 1;
  if (hasLetters && hasMixedCase) points += 1;
  if (hasNumbers) points += 1;
  if (hasUniqueSymbol) points += 1;
  if (uniqueSymbols.size >= 2) points += 1;

  if (!minLength || !hasLetters || weakPattern) {
    return {
      score: 1,
      label: 'Débil',
      percent: 25,
      checks,
    };
  }
  if (!hasNumbers || !hasUniqueSymbol || points <= 3) {
    return {
      score: 2,
      label: 'Media',
      percent: 55,
      checks,
    };
  }
  if (points <= 4) {
    return {
      score: 3,
      label: 'Fuerte',
      percent: 80,
      checks,
    };
  }
  return {
    score: 4,
    label: 'Muy fuerte',
    percent: 100,
    checks,
  };
}

export function validateAccessSecret(
  rawSecret: string,
  expectedKind?: 'pin' | 'password',
): {
  valid: boolean;
  clean?: string;
  kind?: 'pin' | 'password';
  error?: string;
} {
  if (typeof rawSecret !== 'string') {
    return { valid: false, error: 'Ingresa un PIN o contraseña válida.' };
  }
  if (!rawSecret.trim()) {
    return { valid: false, error: 'El PIN o contraseña no puede estar vacío.' };
  }
  const pureDigits = /^\s*\d+\s*$/.test(rawSecret);
  if (expectedKind === 'pin' || (!expectedKind && pureDigits)) {
    const pinCheck = validateNewPin(rawSecret);
    return pinCheck.valid
      ? { valid: true, clean: pinCheck.clean, kind: 'pin' }
      : { valid: false, error: pinCheck.error };
  }
  const passCheck = validateStrongPassword(rawSecret);
  return passCheck.valid
    ? { valid: true, clean: passCheck.clean, kind: 'password' }
    : { valid: false, error: passCheck.error };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function getLockoutDurationMs(failedAttempts: number): number {
  if (failedAttempts < MAX_PIN_ATTEMPTS_BEFORE_LOCK) {
    return 0;
  }
  const tier = failedAttempts - MAX_PIN_ATTEMPTS_BEFORE_LOCK;
  const idx = Math.min(LOCKOUT_DURATIONS_MS.length - 1, Math.max(0, tier));
  return LOCKOUT_DURATIONS_MS[idx];
}

export async function hashPinWithSalt(pin: string, existingSaltHex?: string): Promise<string> {
  const normalized = normalizeSecretInput(pin);
  const saltHex = existingSaltHex ?? bytesToHex(await Crypto.getRandomBytesAsync(16));
  const derivedHex = await derivePbkdf2Sha256Hex(normalized, saltHex, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${saltHex}$${derivedHex}`;
}

export async function verifyPinAgainstHash(pin: string, storedHash: string): Promise<boolean> {
  if (typeof pin !== 'string' || typeof storedHash !== 'string' || !storedHash) {
    return false;
  }
  const normalized = normalizeSecretInput(pin);
  const parts = storedHash.split('$');

  if (parts.length === 4 && parts[0] === 'pbkdf2_sha256') {
    const iterations = Number.parseInt(parts[1], 10);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (
      !Number.isInteger(iterations) ||
      iterations < 1000 ||
      iterations > 1_000_000 ||
      !saltHex ||
      !expectedHex
    ) {
      return false;
    }
    const derived = await derivePbkdf2Sha256Hex(normalized, saltHex, iterations);
    return constantTimeEqual(derived, expectedHex);
  }

  // Compatibilidad controlada para hashes heredados sha256$<salt>$<digest>
  if (parts.length === 3 && parts[0] === 'sha256' && parts[1] && parts[2]) {
    const digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${parts[1]}:${normalized.trim()}`,
    );
    return constantTimeEqual(`sha256$${parts[1]}$${digest}`, storedHash);
  }

  return false;
}

export async function performDummyPbkdf2Work(): Promise<void> {
  await derivePbkdf2Sha256Hex('dummy-anti-enum', '00112233445566778899aabbccddeeff', PBKDF2_ITERATIONS);
}

export async function savePinHash(pin: string, userId?: string): Promise<string> {
  const hash = await hashPinWithSalt(pin);
  await setSecureItem(getPinHashStorageKey(userId), hash);
  return hash;
}

export async function getStoredPinHash(userId?: string): Promise<string | null> {
  const scopedKey = getPinHashStorageKey(userId);
  const scopedVal = await getSecureItem(scopedKey);
  if (scopedVal) return scopedVal;
  if (scopedKey !== PIN_HASH_KEY && isLegacyCapableAccount(userId)) {
    const legacy = await getSecureItem(PIN_HASH_KEY);
    if (legacy) {
      await setSecureItem(scopedKey, legacy);
      await deleteSecureItem(PIN_HASH_KEY);
      return legacy;
    }
  }
  return null;
}

export async function hasStoredPinHash(userId?: string): Promise<boolean> {
  const hash = await getStoredPinHash(userId);
  return Boolean(hash && (hash.startsWith('pbkdf2_sha256$') || hash.startsWith('sha256$')));
}

export async function verifyStoredPin(pin: string, userId?: string): Promise<boolean> {
  const stored = await getStoredPinHash(userId);
  if (!stored) return false;
  const ok = await verifyPinAgainstHash(pin, stored);
  if (ok && stored.startsWith('sha256$')) {
    try {
      await savePinHash(pin, userId);
    } catch {
      // No impedir el desbloqueo si ya verificó; reintentar luego.
    }
  }
  return ok;
}

export async function clearStoredPinHash(userId?: string): Promise<void> {
  await deleteSecureItem(getPinHashStorageKey(userId));
  if (isLegacyCapableAccount(userId)) {
    await deleteSecureItem(PIN_HASH_KEY);
  }
}

function getRecoveryHashStorageKey(userId?: string): string {
  return `${RECOVERY_HASH_KEY}__${sanitizeAccountScope(userId)}`;
}

export async function generateRecoveryKeyCode(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(16);
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let body = '';
  for (let i = 0; i < bytes.length; i += 1) {
    body += alphabet[bytes[i] % alphabet.length];
  }
  return `QASH-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}`;
}

export async function saveRecoveryKeyHash(rawKey: string, userId?: string): Promise<string> {
  const normalized = rawKey.trim().toUpperCase();
  const hash = await hashPinWithSalt(normalized);
  await setSecureItem(getRecoveryHashStorageKey(userId), hash);
  return hash;
}

export async function hasStoredRecoveryKey(userId?: string): Promise<boolean> {
  const hash = await getSecureItem(getRecoveryHashStorageKey(userId));
  return Boolean(hash && hash.startsWith('pbkdf2_sha256$'));
}

export async function verifyStoredRecoveryKey(rawKey: string, userId?: string): Promise<boolean> {
  const stored = await getSecureItem(getRecoveryHashStorageKey(userId));
  if (!stored) return false;
  return verifyPinAgainstHash(rawKey.trim().toUpperCase(), stored);
}

export async function clearStoredRecoveryKey(userId?: string): Promise<void> {
  await deleteSecureItem(getRecoveryHashStorageKey(userId));
}

export async function loadPinLockoutState(
  userId?: string,
  nowMs: () => number = () => Date.now(),
): Promise<PinLockoutState> {
  const scopedKey = getPinLockoutStorageKey(userId);
  let raw = await getSecureItem(scopedKey);
  if (!raw && scopedKey !== PIN_LOCKOUT_KEY && isLegacyCapableAccount(userId)) {
    raw = await getSecureItem(PIN_LOCKOUT_KEY);
    if (raw) {
      await setSecureItem(scopedKey, raw);
      await deleteSecureItem(PIN_LOCKOUT_KEY);
    }
  }
  if (!raw) return { failedAttempts: 0, lockedUntil: 0 };
  try {
    const parsed = JSON.parse(raw) as Partial<PinLockoutState>;
    const failedAttempts =
      typeof parsed.failedAttempts === 'number' &&
      Number.isFinite(parsed.failedAttempts) &&
      parsed.failedAttempts >= 0
        ? Math.floor(parsed.failedAttempts)
        : MAX_PIN_ATTEMPTS_BEFORE_LOCK;
    const lockedUntil =
      typeof parsed.lockedUntil === 'number' &&
      Number.isFinite(parsed.lockedUntil) &&
      parsed.lockedUntil >= 0
        ? parsed.lockedUntil
        : nowMs() + LOCKOUT_DURATIONS_MS[0];
    return { failedAttempts, lockedUntil };
  } catch (error) {
    console.error('[PinSecurity] Estado de intentos corrupto:', error);
    return {
      failedAttempts: MAX_PIN_ATTEMPTS_BEFORE_LOCK,
      lockedUntil: nowMs() + LOCKOUT_DURATIONS_MS[0],
    };
  }
}

export async function savePinLockoutState(state: PinLockoutState, userId?: string): Promise<void> {
  await setSecureItem(getPinLockoutStorageKey(userId), JSON.stringify(state));
}

export async function clearPinLockoutState(userId?: string): Promise<void> {
  const scopedKey = getPinLockoutStorageKey(userId);
  await runSerializedLockout(scopedKey, async () => {
    await deleteSecureItem(scopedKey);
    if (isLegacyCapableAccount(userId)) {
      await deleteSecureItem(PIN_LOCKOUT_KEY);
    }
  });
}

export async function recordPinFailureAttempt(
  userId?: string,
  nowMs: () => number = () => Date.now(),
): Promise<{
  failedAttempts: number;
  lockedUntil: number;
  lockDurationSeconds: number;
}> {
  const scopedKey = getPinLockoutStorageKey(userId);
  return await runSerializedLockout(scopedKey, async () => {
    const current = await loadPinLockoutState(userId, nowMs);
    const now = nowMs();
    const nextAttempts = current.failedAttempts + 1;
    const delayMs = getLockoutDurationMs(nextAttempts);
    const nextLockedUntil = delayMs > 0 ? now + delayMs : 0;
    await savePinLockoutState({ failedAttempts: nextAttempts, lockedUntil: nextLockedUntil }, userId);
    return {
      failedAttempts: nextAttempts,
      lockedUntil: nextLockedUntil,
      lockDurationSeconds: Math.ceil(delayMs / 1000),
    };
  });
}

export const VERIFICATION_CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_VERIFICATION_CODE_ATTEMPTS = 5;

export interface ExpiringVerificationChallenge {
  id: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
  used: boolean;
}

/**
 * Genera un código temporal criptográfico de 6 dígitos con caducidad en minutos,
 * almacenamiento exclusivo mediante hash PBKDF2-HMAC-SHA256, límite de intentos
 * y uso único estricto.
 */
export async function createExpiringVerificationChallenge(
  ttlMs: number = VERIFICATION_CODE_TTL_MS,
  nowMs: () => number = () => Date.now(),
): Promise<{ code: string; challenge: ExpiringVerificationChallenge }> {
  const randomBytes = await Crypto.getRandomBytesAsync(4);
  const num =
    ((randomBytes[0] << 24) |
      (randomBytes[1] << 16) |
      (randomBytes[2] << 8) |
      randomBytes[3]) >>>
    0;
  const code = String(num % 1_000_000).padStart(6, '0');
  const codeHash = await hashPinWithSalt(code);
  const idHex = await bytesToHex(await Crypto.getRandomBytesAsync(8));
  const boundedTtl = Math.max(60_000, Math.min(15 * 60 * 1000, Math.trunc(ttlMs)));

  return {
    code,
    challenge: {
      id: `vc_${idHex}`,
      codeHash,
      expiresAt: nowMs() + boundedTtl,
      attempts: 0,
      maxAttempts: MAX_VERIFICATION_CODE_ATTEMPTS,
      used: false,
    },
  };
}

/**
 * Verifica un código temporal contra su desafío hash fail-closed:
 * - Inválido si ya fue usado (1 solo uso).
 * - Inválido si excedió intentos máximos (bloqueado).
 * - Inválido si expiró el TTL.
 * - Marca `used = true` inmediatamente cuando coincide.
 */
export async function verifyExpiringVerificationChallenge(
  challenge: ExpiringVerificationChallenge,
  rawCode: string,
  nowMs: () => number = () => Date.now(),
): Promise<{
  ok: boolean;
  nextChallenge: ExpiringVerificationChallenge;
  error?: string;
}> {
  if (challenge.used) {
    return {
      ok: false,
      nextChallenge: challenge,
      error: 'Este código de verificación ya fue utilizado. Solicita uno nuevo.',
    };
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    return {
      ok: false,
      nextChallenge: challenge,
      error: 'Código bloqueado por exceso de intentos fallidos. Solicita uno nuevo.',
    };
  }
  if (nowMs() > challenge.expiresAt) {
    return {
      ok: false,
      nextChallenge: { ...challenge, used: true },
      error: 'El código de verificación expiró. Solicita uno nuevo.',
    };
  }

  const clean = typeof rawCode === 'string' ? rawCode.trim() : '';
  const nextAttempts = challenge.attempts + 1;
  const matched = /^\d{6}$/.test(clean) && (await verifyPinAgainstHash(clean, challenge.codeHash));

  if (matched) {
    return {
      ok: true,
      nextChallenge: {
        ...challenge,
        attempts: nextAttempts,
        used: true,
      },
    };
  }

  const lockedNow = nextAttempts >= challenge.maxAttempts;
  return {
    ok: false,
    nextChallenge: {
      ...challenge,
      attempts: nextAttempts,
      used: lockedNow,
    },
    error: lockedNow
      ? 'Código bloqueado por demasiados intentos fallidos. Solicita uno nuevo.'
      : `Código incorrecto (${nextAttempts}/${challenge.maxAttempts}).`,
  };
}

