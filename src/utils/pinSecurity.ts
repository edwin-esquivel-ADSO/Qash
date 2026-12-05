import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const PIN_HASH_KEY = 'qash_pin_hash_v1';
const PIN_LOCKOUT_KEY = 'qash_pin_lockout_v1';

const WEAK_PINS = new Set([
  '0000',
  '1234',
  '4321',
  '0123',
  '3210',
  '12345',
  '54321',
  '01234',
  '123456',
  '654321',
  '012345',
]);

export interface PinLockoutState {
  failedAttempts: number;
  lockedUntil: number;
}

async function setSecureItem(key: string, value: string): Promise<void> {
  if (Platform.OS !== 'web') {
    try {
      const available = await SecureStore.isAvailableAsync();
      if (available) {
        await SecureStore.setItemAsync(key, value);
        return;
      }
    } catch (error) {
      console.error('[PinSecurity] Error escribiendo en SecureStore:', error);
    }
  }
  await AsyncStorage.setItem(`@${key}`, value);
}

async function getSecureItem(key: string): Promise<string | null> {
  if (Platform.OS !== 'web') {
    try {
      const available = await SecureStore.isAvailableAsync();
      if (available) {
        return await SecureStore.getItemAsync(key);
      }
    } catch (error) {
      console.error('[PinSecurity] Error leyendo de SecureStore:', error);
    }
  }
  return await AsyncStorage.getItem(`@${key}`);
}

async function deleteSecureItem(key: string): Promise<void> {
  if (Platform.OS !== 'web') {
    try {
      const available = await SecureStore.isAvailableAsync();
      if (available) {
        await SecureStore.deleteItemAsync(key);
      }
    } catch (error) {
      console.error('[PinSecurity] Error eliminando de SecureStore:', error);
    }
  }
  await AsyncStorage.removeItem(`@${key}`);
}

export function isWeakPin(rawPin: string): boolean {
  const clean = rawPin.trim();
  if (WEAK_PINS.has(clean)) return true;
  if (/^(\d)\1+$/.test(clean)) return true;
  return false;
}

export function validateNewPin(rawPin: string): {
  valid: boolean;
  clean?: string;
  error?: string;
} {
  const clean = rawPin.trim();
  if (!/^\d{4,6}$/.test(clean)) {
    return { valid: false, error: 'El PIN debe tener entre 4 y 6 dígitos numéricos.' };
  }
  if (isWeakPin(clean)) {
    return {
      valid: false,
      error: 'Elige un PIN más seguro (evita 0000, 1234 o dígitos repetidos).',
    };
  }
  return { valid: true, clean };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPinWithSalt(pin: string, existingSaltHex?: string): Promise<string> {
  const saltHex = existingSaltHex ?? bytesToHex(await Crypto.getRandomBytesAsync(16));
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${saltHex}:${pin.trim()}`,
  );
  return `sha256$${saltHex}$${digest}`;
}

export async function verifyPinAgainstHash(pin: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'sha256' || !parts[1] || !parts[2]) {
    return false;
  }
  const computed = await hashPinWithSalt(pin, parts[1]);
  return constantTimeEqual(computed, storedHash);
}

export async function savePinHash(pin: string): Promise<string> {
  const hash = await hashPinWithSalt(pin.trim());
  await setSecureItem(PIN_HASH_KEY, hash);
  return hash;
}

export async function getStoredPinHash(): Promise<string | null> {
  return await getSecureItem(PIN_HASH_KEY);
}

export async function hasStoredPinHash(): Promise<boolean> {
  const hash = await getStoredPinHash();
  return Boolean(hash && hash.startsWith('sha256$'));
}

export async function verifyStoredPin(pin: string): Promise<boolean> {
  const stored = await getStoredPinHash();
  if (!stored) return false;
  return await verifyPinAgainstHash(pin, stored);
}

export async function clearStoredPinHash(): Promise<void> {
  await deleteSecureItem(PIN_HASH_KEY);
}

export async function loadPinLockoutState(): Promise<PinLockoutState> {
  try {
    const raw = await getSecureItem(PIN_LOCKOUT_KEY);
    if (!raw) return { failedAttempts: 0, lockedUntil: 0 };
    const parsed = JSON.parse(raw) as Partial<PinLockoutState>;
    const failedAttempts =
      typeof parsed.failedAttempts === 'number' &&
      Number.isFinite(parsed.failedAttempts) &&
      parsed.failedAttempts >= 0
        ? Math.floor(parsed.failedAttempts)
        : 0;
    const lockedUntil =
      typeof parsed.lockedUntil === 'number' &&
      Number.isFinite(parsed.lockedUntil) &&
      parsed.lockedUntil >= 0
        ? parsed.lockedUntil
        : 0;
    return { failedAttempts, lockedUntil };
  } catch (error) {
    console.error('[PinSecurity] Error leyendo estado de intentos:', error);
    return { failedAttempts: 0, lockedUntil: 0 };
  }
}

export async function savePinLockoutState(state: PinLockoutState): Promise<void> {
  await setSecureItem(PIN_LOCKOUT_KEY, JSON.stringify(state));
}

export async function clearPinLockoutState(): Promise<void> {
  await deleteSecureItem(PIN_LOCKOUT_KEY);
}
