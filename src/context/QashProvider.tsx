import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { Directory, Paths } from 'expo-file-system';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Platform } from 'react-native';
import {
  applyLoanPayment,
  computeAccountingSummary,
  computeGoalFundingCapacity,
  filterTransactionsList,
  isValidSnapshot,
} from '../modules/shared/qashAccounting';
import {
  createEmptySnapshotForAccount,
  createInitialSeedSnapshot,
  DEFAULT_ACCOUNT_ID,
} from '../modules/shared/seedData';
import type {
  AccessMethod,
  Category,
  ExportPeriod,
  Loan,
  LoanPayment,
  LocalAccountSummary,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  ThemeMode,
  Transaction,
  UserProfile,
} from '../types/models';
import type { QashStoreFacade } from '../services/qashStore/qashStoreFacade';
import {
  createNotificationUiSessionCoordinator,
  deleteAccountFromSqliteStore,
  syncUserSnapshotToSqliteStore,
  tryOpenNativeQashStore,
  type NotificationUiSessionCoordinator,
} from '../services/qashStore/sqliteUiBridge';
import type {
  ActionResult,
  CreateAccountResult,
  CreateCategoryInput,
  CreateLoanInput,
  CreateLocalAccountInput,
  CreateSavingsGoalInput,
  CreateTransactionInput,
  IQashContextValue,
  RegisterLoanPaymentInput,
  TransactionFilters,
  UpdateTransactionInput,
} from '../types/services';
import { isValidAvatarDataUri, isValidAvatarIcon } from '../utils/avatarHelper';
import {
  calculateLoanTotal,
  isValidEmail,
  isValidYmdDate,
  MAX_SAFE_MONETARY_AMOUNT,
  parseStrictDateInput,
  validateTrustedIdentityEmail,
} from '../utils/formatters';
import { filterSnapshotForExport, generateQashPdfReport } from '../utils/pdfExport';
import {
  clearPinLockoutState,
  clearStoredPinHash,
  clearStoredRecoveryKey,
  generateRecoveryKeyCode,
  hasStoredPinHash,
  hasStoredRecoveryKey,
  loadPinLockoutState,
  performDummyPbkdf2Work,
  recordPinFailureAttempt,
  savePinHash,
  saveRecoveryKeyHash,
  validateAccessSecret,
  verifyStoredPin,
  verifyStoredRecoveryKey,
} from '../utils/pinSecurity';

const LEGACY_STORAGE_KEY = '@qash_snapshot_v1';
const ACCOUNTS_REGISTRY_KEY = '@qash_accounts_registry_v1';
const ACTIVE_ACCOUNT_KEY = '@qash_active_account_v1';
const THEME_PREF_KEY = '@qash_theme_v1';
const SIGNED_OUT_SENTINEL = '__signed_out__';
const ACCOUNT_SNAPSHOT_PREFIX = '@qash_snapshot_v2_';

function clearNativeExportCacheSafe(): void {
  if (Platform.OS === 'web') return;
  try {
    const dir = new Directory(Paths.cache, 'qash-exports');
    if (dir.exists) {
      dir.delete();
    }
  } catch {
    // Ignorar en entornos sin sistema de archivos o mocks de pruebas
  }
}

function createGuestSnapshot(tema: ThemeMode = 'claro'): QashSnapshot {
  return createEmptySnapshotForAccount({
    id: 'guest',
    nombre: 'Invitado',
    email: 'sesion@qash.app',
    tema,
  });
}

function getAccountSnapshotKey(accountId: string): string {
  return `${ACCOUNT_SNAPSHOT_PREFIX}${accountId}`;
}

function toAccountSummary(
  profile: UserProfile,
  existing?: Partial<LocalAccountSummary>,
): LocalAccountSummary {
  const now = new Date().toISOString();
  return {
    id: profile.id,
    nombre: profile.nombre,
    email: profile.email,
    moneda: profile.moneda,
    tema: profile.tema ?? 'claro',
    pin_habilitado: Boolean(profile.pin_habilitado),
    auth_method: profile.auth_method,
    avatar_icono: profile.avatar_icono,
    biometria_habilitada: Boolean(profile.biometria_habilitada),
    created_at: existing?.created_at ?? now,
    last_active_at: now,
  };
}

function isValidAccountSummary(candidate: unknown): candidate is LocalAccountSummary {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const a = candidate as Partial<LocalAccountSummary>;
  return (
    typeof a.id === 'string' &&
    a.id.trim().length > 0 &&
    typeof a.nombre === 'string' &&
    typeof a.email === 'string' &&
    (a.moneda === 'COP' || a.moneda === 'USD' || a.moneda === 'EUR') &&
    (a.tema === 'claro' || a.tema === 'oscuro') &&
    typeof a.pin_habilitado === 'boolean' &&
    typeof a.biometria_habilitada === 'boolean'
  );
}

const QashContext = createContext<IQashContextValue | null>(null);

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeSnapshotForPersistence(snapshot: QashSnapshot): QashSnapshot {
  const { pin_codigo: _legacyPin, ...safeProfile } = snapshot.profile;
  return {
    ...snapshot,
    profile: safeProfile,
  };
}

const CSV_FORMULA_PREFIX_REGEX =
  /^(?:[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]*[=+\-@\t\r]|[\t\r\n])/;

export function neutralizeCsvFormula(raw: string): string {
  if (CSV_FORMULA_PREFIX_REGEX.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

export const QashProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [accounts, setAccounts] = useState<LocalAccountSummary[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [sessionUnlockedAccountId, setSessionUnlockedAccountId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<QashSnapshot>(() => createGuestSnapshot());
  const [hydrated, setHydrated] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const preferredThemeRef = useRef<ThemeMode>('claro');
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const activeAccountIdRef = useRef(activeAccountId);
  activeAccountIdRef.current = activeAccountId;
  const sessionUnlockedRef = useRef(sessionUnlockedAccountId);
  sessionUnlockedRef.current = sessionUnlockedAccountId;
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingOnboardingTokensRef = useRef<Map<string, string>>(new Map());
  const sqliteStoreRef = useRef<QashStoreFacade | null>(null);
  const notifCoordinatorRef = useRef<NotificationUiSessionCoordinator | null>(null);

  const clearStorageError = useCallback(() => {
    setStorageError(null);
  }, []);

  const markSessionLocked = useCallback(() => {
    sessionUnlockedRef.current = null;
    setSessionUnlockedAccountId(null);
  }, []);

  const markSessionUnlocked = useCallback((accountId: string) => {
    sessionUnlockedRef.current = accountId;
    setSessionUnlockedAccountId(accountId);
  }, []);

  const isMutationAuthorized = useCallback((): boolean => {
    const targetId = activeAccountIdRef.current;
    if (!targetId) return false;
    const currentProfile = snapshotRef.current.profile;
    if (currentProfile.pin_habilitado && sessionUnlockedRef.current !== currentProfile.id) {
      return false;
    }
    return true;
  }, []);

  const enqueueStorageOp = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueueRef.current.then(task);
    writeQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, []);

  const enterGuestState = useCallback(() => {
    const preservedTheme = snapshotRef.current.profile.tema ?? preferredThemeRef.current;
    preferredThemeRef.current = preservedTheme;
    const guestEmpty = createGuestSnapshot(preservedTheme);
    activeAccountIdRef.current = null;
    snapshotRef.current = guestEmpty;
    setActiveAccountId(null);
    setSessionUnlockedAccountId(null);
    setSnapshot(guestEmpty);
    setStorageError(null);
  }, []);

  const hydrateAccountSnapshot = useCallback(
    async (
      accountId: string,
      summaryMeta?: LocalAccountSummary,
    ): Promise<{ snapshot: QashSnapshot; errorMsg: string | null }> => {
      let hasPinInSecureStore = false;
      try {
        hasPinInSecureStore = await hasStoredPinHash(accountId);
      } catch {
        hasPinInSecureStore = Boolean(summaryMeta?.pin_habilitado);
      }
      const preservePinEnabled = Boolean(summaryMeta?.pin_habilitado || hasPinInSecureStore);
      const preserveBioEnabled = Boolean(preservePinEnabled && summaryMeta?.biometria_habilitada);

      const buildSafeFallback = () => {
        if (accountId === DEFAULT_ACCOUNT_ID && !summaryMeta) {
          const seeded = createInitialSeedSnapshot();
          return sanitizeSnapshotForPersistence({
            ...seeded,
            profile: {
              ...seeded.profile,
              pin_habilitado: preservePinEnabled,
              biometria_habilitada: preserveBioEnabled,
            },
          });
        }
        const empty = createEmptySnapshotForAccount({
          id: accountId,
          nombre: summaryMeta?.nombre ?? 'Usuario Qash',
          email: summaryMeta?.email ?? 'usuario@qash.app',
          moneda: summaryMeta?.moneda ?? 'COP',
          tema: summaryMeta?.tema ?? 'claro',
          pin_habilitado: preservePinEnabled,
        });
        empty.profile.biometria_habilitada = preserveBioEnabled;
        return empty;
      };

      const raw = await AsyncStorage.getItem(getAccountSnapshotKey(accountId));
      if (!raw) {
        return {
          snapshot: buildSafeFallback(),
          errorMsg: preservePinEnabled && !hasPinInSecureStore
            ? 'El bloqueo por PIN está activo, pero no se encontró la clave segura en este dispositivo. El acceso permanece bloqueado por seguridad.'
            : null,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          snapshot: buildSafeFallback(),
          errorMsg: 'Los datos locales tenían un formato inválido; se cargó una copia segura.',
        };
      }
      if (!isValidSnapshot(parsed)) {
        return {
          snapshot: buildSafeFallback(),
          errorMsg: 'Los datos locales tenían un formato inválido; se cargó una copia segura.',
        };
      }

      const legacyPin = parsed.profile.pin_codigo;
      const enforcedPinEnabled = Boolean(parsed.profile.pin_habilitado || preservePinEnabled);
      const enforcedBioEnabled = Boolean(
        enforcedPinEnabled && (parsed.profile.biometria_habilitada || preserveBioEnabled),
      );
      const sanitized = sanitizeSnapshotForPersistence({
        ...parsed,
        profile: {
          ...parsed.profile,
          id: accountId,
          pin_habilitado: enforcedPinEnabled,
          biometria_habilitada: enforcedBioEnabled,
        },
      });
      let errorMsg: string | null = null;

      if (sanitized.profile.pin_habilitado) {
        try {
          if (legacyPin && /^\d{4,6}$/.test(legacyPin.trim())) {
            const alreadyHashed = await hasStoredPinHash(accountId);
            if (!alreadyHashed) {
              await savePinHash(legacyPin.trim(), accountId);
            }
          }
          const hasHash = await hasStoredPinHash(accountId);
          if (!hasHash) {
            errorMsg =
              'El bloqueo por PIN está activo, pero no se encontró la clave segura en este dispositivo. El acceso permanece bloqueado por seguridad.';
          }
        } catch (secError) {
          console.error('[QashProvider] Error verificando clave segura del PIN:', secError);
          errorMsg =
            'El bloqueo por PIN está activo, pero no se pudo acceder al almacenamiento seguro del dispositivo.';
        }
      }

      if (legacyPin !== undefined) {
        await AsyncStorage.setItem(getAccountSnapshotKey(accountId), JSON.stringify(sanitized));
      }

      return { snapshot: sanitized, errorMsg };
    },
    [],
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        clearNativeExportCacheSafe();
        const savedTheme = await AsyncStorage.getItem(THEME_PREF_KEY);
        if (savedTheme === 'oscuro' || savedTheme === 'claro') {
          preferredThemeRef.current = savedTheme;
        }
        const rawRegistry = await AsyncStorage.getItem(ACCOUNTS_REGISTRY_KEY);
        if (rawRegistry) {
          const parsedRegistry: unknown = JSON.parse(rawRegistry);
          if (Array.isArray(parsedRegistry)) {
            const validAccounts = parsedRegistry.filter(isValidAccountSummary);
            if (validAccounts.length > 0) {
              const storedActive = await AsyncStorage.getItem(ACTIVE_ACCOUNT_KEY);
              if (!active) return;

              // Si falta ACTIVE_ACCOUNT_KEY, fue cerrado o es huérfano: fail-closed al selector sin autologin.
              const targetSummary =
                storedActive && storedActive !== SIGNED_OUT_SENTINEL
                  ? validAccounts.find((a) => a.id === storedActive)
                  : undefined;

              if (!targetSummary) {
                accountsRef.current = validAccounts;
                setAccounts(validAccounts);
                enterGuestState();
                return;
              }

              const hydratedAcc = await hydrateAccountSnapshot(targetSummary.id, targetSummary);
              if (!active) return;

              const updatedRegistry = validAccounts.map((acc) =>
                acc.id === targetSummary.id
                  ? toAccountSummary(hydratedAcc.snapshot.profile, acc)
                  : acc,
              );
              accountsRef.current = updatedRegistry;
              activeAccountIdRef.current = targetSummary.id;
              setAccounts(updatedRegistry);
              setActiveAccountId(targetSummary.id);
              setSnapshot(hydratedAcc.snapshot);
              if (hydratedAcc.errorMsg) {
                setStorageError(hydratedAcc.errorMsg);
              }
              return;
            }
          }
        }

        // Migración automática desde clave única v1; en primera instalación limpia inicia en portal de bienvenida sin cuenta demo expuesta.
        const rawLegacy = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
        if (!rawLegacy) {
          await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, SIGNED_OUT_SENTINEL);
          if (active) {
            accountsRef.current = [];
            setAccounts([]);
            enterGuestState();
          }
          return;
        }

        let initialSnap = createInitialSeedSnapshot();
        let initialErr: string | null = null;

        let parsed: unknown = null;
        try {
          parsed = JSON.parse(rawLegacy);
        } catch {
          parsed = null;
        }
        if (isValidSnapshot(parsed)) {
          const legacyPin = parsed.profile.pin_codigo;
          const targetId = parsed.profile.id || DEFAULT_ACCOUNT_ID;
          let hasLegacyHash = false;
          try {
            hasLegacyHash = await hasStoredPinHash(targetId);
          } catch {
            hasLegacyHash = Boolean(parsed.profile.pin_habilitado);
          }
          initialSnap = sanitizeSnapshotForPersistence({
            ...parsed,
            profile: {
              ...parsed.profile,
              id: targetId,
              pin_habilitado: Boolean(parsed.profile.pin_habilitado || hasLegacyHash),
            },
          });
          if (initialSnap.profile.pin_habilitado) {
            try {
              if (legacyPin && /^\d{4,6}$/.test(legacyPin.trim())) {
                const alreadyHashed = await hasStoredPinHash(targetId);
                if (!alreadyHashed) {
                  await savePinHash(legacyPin.trim(), targetId);
                }
              }
              const hasHash = await hasStoredPinHash(targetId);
              if (!hasHash) {
                initialErr =
                  'El bloqueo por PIN está activo, pero no se encontró la clave segura en este dispositivo. El acceso permanece bloqueado por seguridad.';
              }
            } catch (secError) {
              console.error('[QashProvider] Error migrando PIN de cuenta:', secError);
              initialErr =
                'El bloqueo por PIN está activo, pero no se pudo acceder al almacenamiento seguro del dispositivo.';
            }
          }
        } else {
          initialErr =
            'Los datos locales tenían un formato inválido; se cargó una copia segura.';
          try {
            const hasHash = await hasStoredPinHash(DEFAULT_ACCOUNT_ID);
            if (hasHash) {
              initialSnap = sanitizeSnapshotForPersistence({
                ...initialSnap,
                profile: { ...initialSnap.profile, pin_habilitado: true },
              });
            }
          } catch {
            initialSnap = sanitizeSnapshotForPersistence({
              ...initialSnap,
              profile: { ...initialSnap.profile, pin_habilitado: true },
            });
          }
        }

        const primaryId = initialSnap.profile.id || DEFAULT_ACCOUNT_ID;
        const primarySummary = toAccountSummary(initialSnap.profile);
        await AsyncStorage.setItem(getAccountSnapshotKey(primaryId), JSON.stringify(initialSnap));
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify([primarySummary]));
        await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, primaryId);
        await AsyncStorage.removeItem(LEGACY_STORAGE_KEY);

        if (active) {
          accountsRef.current = [primarySummary];
          activeAccountIdRef.current = primaryId;
          setAccounts([primarySummary]);
          setActiveAccountId(primaryId);
          setSnapshot(initialSnap);
          if (initialErr) {
            setStorageError(initialErr);
          }
        }
      } catch (error) {
        console.error('[QashProvider] Error hidratando datos locales:', error);
        if (active) {
          enterGuestState();
          setStorageError('No se pudo leer el almacenamiento local; se cargó una copia segura.');
        }
      } finally {
        if (active) {
          setHydrated(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [enterGuestState, hydrateAccountSnapshot]);

  const persist = useCallback(
    (updater: (prev: QashSnapshot) => QashSnapshot) => {
      if (!isMutationAuthorized()) return;
      const targetId = activeAccountIdRef.current;
      if (!targetId) return;
      const next = sanitizeSnapshotForPersistence(updater(snapshotRef.current));
      snapshotRef.current = next;
      const nextRegistry = accountsRef.current.some((a) => a.id === next.profile.id)
        ? accountsRef.current.map((a) =>
            a.id === next.profile.id ? toAccountSummary(next.profile, a) : a,
          )
        : accountsRef.current;
      accountsRef.current = nextRegistry;
      setSnapshot(next);
      setAccounts(nextRegistry);

      void enqueueStorageOp(async () => {
        if (activeAccountIdRef.current !== targetId) {
          return;
        }
        await AsyncStorage.setItem(getAccountSnapshotKey(targetId), JSON.stringify(next));
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(accountsRef.current));
        if (sqliteStoreRef.current && next.profile.id !== 'guest') {
          await syncUserSnapshotToSqliteStore(sqliteStoreRef.current, next).catch(() => undefined);
        }
      }).catch((error) => {
        console.error('[QashProvider] Error guardando en AsyncStorage:', error);
        setStorageError('No se pudo guardar localmente en el almacenamiento del dispositivo.');
      });
    },
    [enqueueStorageOp, isMutationAuthorized],
  );

  const addTransaction = useCallback(
    (input: CreateTransactionInput): Transaction => {
      if (!isMutationAuthorized()) {
        throw new Error('Desbloquea tu sesión para registrar movimientos.');
      }
      if (!Number.isFinite(input.monto)) {
        throw new Error('El monto de la transacción debe ser un número finito mayor a 0.');
      }
      const monto = Math.round(input.monto);
      if (monto <= 0 || monto > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El monto de la transacción supera el rango permitido.');
      }
      const matchingCat = snapshotRef.current.categories.find(
        (c) => c.id === input.categoria_id && c.tipo === input.tipo,
      );
      if (!matchingCat) {
        throw new Error('La categoría seleccionada no existe o no coincide con el tipo.');
      }
      let normalizedDate = new Date().toISOString();
      if (input.fecha_registro !== undefined) {
        const strict = parseStrictDateInput(input.fecha_registro);
        if (strict) {
          normalizedDate = strict;
        } else if (input.fecha_registro.trim() && Number.isFinite(Date.parse(input.fecha_registro))) {
          normalizedDate = new Date(Date.parse(input.fecha_registro)).toISOString();
        } else {
          throw new Error('La fecha de la transacción es inválida.');
        }
      }
      const rawAhorro = input.ahorro_asignado ?? 0;
      if (input.tipo === 'ingreso' && (!Number.isFinite(rawAhorro) || rawAhorro < 0)) {
        throw new Error('El monto asignado a ahorro debe ser un número válido.');
      }
      const ahorro =
        input.tipo === 'ingreso'
          ? Math.min(monto, Math.max(0, Math.round(rawAhorro)))
          : undefined;

      const tx: Transaction = {
        id: makeId('tx'),
        usuario_id: snapshotRef.current.profile.id,
        categoria_id: input.categoria_id,
        monto,
        tipo: input.tipo,
        descripcion: input.descripcion.trim() || (input.tipo === 'ingreso' ? 'Ingreso' : 'Gasto'),
        ubicacion: input.ubicacion?.trim() || undefined,
        fecha_registro: normalizedDate,
        origen: input.origen ?? 'manual',
        ahorro_asignado: ahorro,
      };

      persist((prev) => ({
        ...prev,
        transactions: [tx, ...prev.transactions],
      }));
      return tx;
    },
    [isMutationAuthorized, persist],
  );

  const updateTransaction = useCallback(
    (id: string, patch: UpdateTransactionInput): Transaction | null => {
      if (!isMutationAuthorized()) return null;
      const current = snapshotRef.current;
      const target = current.transactions.find((t) => t.id === id);
      if (!target) return null;

      const nextType = patch.tipo ?? target.tipo;
      const nextMonto = patch.monto !== undefined ? Math.round(patch.monto) : target.monto;
      if (!Number.isFinite(nextMonto) || nextMonto <= 0 || nextMonto > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El monto del movimiento es inválido.');
      }
      const nextCategoryId = patch.categoria_id ?? target.categoria_id;
      const catValid = current.categories.some(
        (c) => c.id === nextCategoryId && c.tipo === nextType,
      );
      if (!catValid) {
        throw new Error('La categoría no coincide con el tipo de movimiento.');
      }

      let nextDate = target.fecha_registro;
      if (patch.fecha_registro !== undefined) {
        const strict = parseStrictDateInput(patch.fecha_registro);
        if (strict) {
          nextDate = strict;
        } else if (patch.fecha_registro.trim() && Number.isFinite(Date.parse(patch.fecha_registro))) {
          nextDate = new Date(Date.parse(patch.fecha_registro)).toISOString();
        } else {
          throw new Error('La fecha del movimiento es inválida.');
        }
      }

      const rawAhorro =
        patch.ahorro_asignado === null
          ? 0
          : (patch.ahorro_asignado ?? target.ahorro_asignado ?? 0);
      const nextAhorro =
        nextType === 'ingreso'
          ? Math.min(nextMonto, Math.max(0, Math.round(rawAhorro)))
          : undefined;

      const updated: Transaction = {
        ...target,
        tipo: nextType,
        categoria_id: nextCategoryId,
        monto: nextMonto,
        descripcion:
          patch.descripcion !== undefined
            ? patch.descripcion.trim() || (nextType === 'ingreso' ? 'Ingreso' : 'Gasto')
            : target.descripcion,
        ubicacion:
          patch.ubicacion === null
            ? undefined
            : patch.ubicacion !== undefined
              ? patch.ubicacion.trim() || undefined
              : target.ubicacion,
        fecha_registro: nextDate,
        ahorro_asignado: nextAhorro,
      };

      persist((prev) => ({
        ...prev,
        transactions: prev.transactions.map((t) => (t.id === id ? updated : t)),
      }));
      return updated;
    },
    [isMutationAuthorized, persist],
  );

  const deleteTransaction = useCallback(
    (id: string) => {
      if (!isMutationAuthorized()) return;
      persist((prev) => ({
        ...prev,
        transactions: prev.transactions.filter((t) => t.id !== id),
      }));
    },
    [isMutationAuthorized, persist],
  );

  const addLoan = useCallback(
    (input: CreateLoanInput): Loan => {
      if (!isMutationAuthorized()) {
        throw new Error('Desbloquea tu sesión para registrar préstamos.');
      }
      const cleanContact = input.contacto_nombre.trim();
      if (!cleanContact) {
        throw new Error('El nombre del contacto o entidad es obligatorio.');
      }
      if (!Number.isFinite(input.monto_inicial)) {
        throw new Error('El monto inicial del préstamo debe ser un número finito mayor a 0.');
      }
      const montoInicial = Math.round(input.monto_inicial);
      if (montoInicial <= 0 || montoInicial > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El monto inicial del préstamo está fuera del rango permitido.');
      }
      const rateOrFixed = input.tasa_o_valor_interes ?? 0;
      if (!Number.isFinite(rateOrFixed) || rateOrFixed < 0) {
        throw new Error('La tasa o interés debe ser un número válido mayor o igual a 0.');
      }
      if (input.fecha_pactada?.trim() && !isValidYmdDate(input.fecha_pactada.trim())) {
        throw new Error('Fecha pactada inválida. Usa formato YYYY-MM-DD.');
      }

      const normalizedInterest = input.modo_interes === 'ninguno' ? 0 : rateOrFixed;
      const total_a_pagar = calculateLoanTotal(montoInicial, input.modo_interes, normalizedInterest);
      if (
        !Number.isSafeInteger(total_a_pagar) ||
        total_a_pagar < montoInicial ||
        total_a_pagar > MAX_SAFE_MONETARY_AMOUNT * 2
      ) {
        throw new Error('El total calculado del préstamo excede el límite numérico seguro.');
      }

      const loan: Loan = {
        id: makeId('loan'),
        usuario_id: snapshotRef.current.profile.id,
        tipo: input.tipo,
        contacto_nombre: cleanContact,
        monto_inicial: montoInicial,
        modo_interes: input.modo_interes,
        tasa_o_valor_interes: normalizedInterest,
        total_a_pagar,
        saldo_pendiente: total_a_pagar,
        estado: 'pendiente',
        fecha_creacion: new Date().toISOString(),
        fecha_pactada: input.fecha_pactada?.trim() || undefined,
        observaciones: input.observaciones?.trim() || undefined,
      };

      persist((prev) => ({
        ...prev,
        loans: [loan, ...prev.loans],
      }));
      return loan;
    },
    [persist],
  );

  const registerLoanPayment = useCallback(
    (input: RegisterLoanPaymentInput): ActionResult & { payment?: LoanPayment } => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para registrar abonos.' };
      }
      const currentLoan = snapshotRef.current.loans.find((l) => l.id === input.prestamo_id);
      if (!currentLoan) {
        return { ok: false, error: 'Préstamo no encontrado.' };
      }
      if (currentLoan.estado === 'saldado' || currentLoan.saldo_pendiente <= 0) {
        return { ok: false, error: 'Este préstamo ya está saldado.' };
      }
      if (!Number.isFinite(input.monto_abonado)) {
        return { ok: false, error: 'Ingresa un abono válido mayor a 0.' };
      }

      const amount = Math.round(input.monto_abonado);
      if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_SAFE_MONETARY_AMOUNT) {
        return { ok: false, error: 'Ingresa un abono válido mayor a 0.' };
      }
      if (amount > currentLoan.saldo_pendiente) {
        return {
          ok: false,
          error: 'El abono no puede superar el saldo pendiente.',
        };
      }

      const payment: LoanPayment = {
        id: makeId('pay'),
        prestamo_id: input.prestamo_id,
        monto_abonado: amount,
        fecha_abono: input.fecha_abono ?? new Date().toISOString(),
        nota: input.nota?.trim() || undefined,
      };

      persist((prev) => ({
        ...prev,
        loanPayments: [payment, ...prev.loanPayments],
        loans: prev.loans.map((loan) =>
          loan.id === input.prestamo_id
            ? applyLoanPayment(loan, prev.loanPayments, payment)
            : loan,
        ),
      }));
      return { ok: true, payment };
    },
    [isMutationAuthorized, persist],
  );

  const settleLoan = useCallback(
    (loanId: string, nota?: string) => {
      if (!isMutationAuthorized()) return;
      persist((prev) => {
        const target = prev.loans.find((l) => l.id === loanId);
        if (!target || target.estado === 'saldado' || target.saldo_pendiente <= 0) {
          return prev;
        }
        const payment: LoanPayment = {
          id: makeId('pay'),
          prestamo_id: loanId,
          monto_abonado: target.saldo_pendiente,
          fecha_abono: new Date().toISOString(),
          nota: nota?.trim() || 'Devolución total / préstamo saldado',
        };
        return {
          ...prev,
          loanPayments: [payment, ...prev.loanPayments],
          loans: prev.loans.map((loan) =>
            loan.id === loanId ? applyLoanPayment(loan, prev.loanPayments, payment) : loan,
          ),
        };
      });
    },
    [isMutationAuthorized, persist],
  );

  const deleteLoan = useCallback(
    (loanId: string): ActionResult => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para eliminar préstamos.' };
      }
      const exists = snapshotRef.current.loans.some((l) => l.id === loanId);
      if (!exists) {
        return { ok: false, error: 'Préstamo no encontrado.' };
      }
      persist((prev) => ({
        ...prev,
        loans: prev.loans.filter((l) => l.id !== loanId),
        loanPayments: prev.loanPayments.filter((p) => p.prestamo_id !== loanId),
      }));
      return { ok: true };
    },
    [isMutationAuthorized, persist],
  );

  const addSavingsGoal = useCallback(
    (input: CreateSavingsGoalInput): SavingsGoal => {
      if (!isMutationAuthorized()) {
        throw new Error('Desbloquea tu sesión para crear metas de ahorro.');
      }
      const cleanTitle = input.titulo.trim();
      if (!cleanTitle) {
        throw new Error('El título de la meta de ahorro es obligatorio.');
      }
      if (!Number.isFinite(input.monto_objetivo)) {
        throw new Error('El monto objetivo de la meta debe ser un número finito mayor a 0.');
      }
      const objetivo = Math.round(input.monto_objetivo);
      if (objetivo <= 0 || objetivo > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El monto objetivo de la meta está fuera del rango permitido.');
      }
      const initialVal = input.monto_actual ?? 0;
      if (!Number.isFinite(initialVal) || initialVal < 0) {
        throw new Error('El aporte inicial de la meta debe ser un número finito mayor o igual a 0.');
      }
      const inicial = Math.round(initialVal);
      if (inicial > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El aporte inicial supera el rango permitido.');
      }
      const capacity = computeGoalFundingCapacity(snapshotRef.current, inicial);
      if (inicial > 0 && !capacity.ok) {
        throw new Error('El aporte inicial supera tu saldo disponible actual.');
      }
      if (input.fecha_limite?.trim() && !isValidYmdDate(input.fecha_limite.trim())) {
        throw new Error('Fecha límite inválida. Usa formato YYYY-MM-DD.');
      }

      const goal: SavingsGoal = {
        id: makeId('goal'),
        usuario_id: snapshotRef.current.profile.id,
        titulo: cleanTitle,
        monto_objetivo: objetivo,
        monto_actual: inicial,
        fecha_limite: input.fecha_limite?.trim() || undefined,
        icono: input.icono ?? 'sparkles-outline',
        color: input.color ?? '#10B981',
      };
      persist((prev) => ({
        ...prev,
        savingsGoals: [goal, ...prev.savingsGoals],
      }));
      return goal;
    },
    [persist],
  );

  const contributeToGoal = useCallback(
    (goalId: string, amount: number, source: 'auto' | 'reserve' = 'auto'): ActionResult => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para aportar a tus metas.' };
      }
      if (!Number.isFinite(amount)) {
        return { ok: false, error: 'Ingresa un monto válido mayor a 0.' };
      }
      const safeAmount = Math.round(amount);
      if (!Number.isFinite(safeAmount) || safeAmount <= 0 || safeAmount > MAX_SAFE_MONETARY_AMOUNT) {
        return { ok: false, error: 'Ingresa un monto válido dentro del rango permitido.' };
      }
      const targetGoal = snapshotRef.current.savingsGoals.find((g) => g.id === goalId);
      if (!targetGoal) {
        return { ok: false, error: 'Meta de ahorro no encontrada.' };
      }
      if (targetGoal.monto_actual + safeAmount > MAX_SAFE_MONETARY_AMOUNT) {
        return { ok: false, error: 'El monto acumulado de la meta supera el rango permitido.' };
      }

      const capacity = computeGoalFundingCapacity(snapshotRef.current, safeAmount);
      if (source === 'reserve' && safeAmount > capacity.freeReserve) {
        return {
          ok: false,
          error: `Tu reserva libre actual es menor al aporte solicitado.`,
        };
      }
      if (!capacity.ok) {
        return {
          ok: false,
          error: 'El aporte supera tu saldo disponible actual.',
        };
      }

      persist((prev) => ({
        ...prev,
        savingsGoals: prev.savingsGoals.map((goal) =>
          goal.id === goalId
            ? { ...goal, monto_actual: goal.monto_actual + safeAmount }
            : goal,
        ),
      }));
      return { ok: true };
    },
    [isMutationAuthorized, persist],
  );

  const deleteSavingsGoal = useCallback(
    (goalId: string) => {
      if (!isMutationAuthorized()) return;
      persist((prev) => ({
        ...prev,
        savingsGoals: prev.savingsGoals.filter((g) => g.id !== goalId),
      }));
    },
    [isMutationAuthorized, persist],
  );

  const addCategory = useCallback(
    (input: CreateCategoryInput): Category => {
      if (!isMutationAuthorized()) {
        throw new Error('Desbloquea tu sesión para crear categorías.');
      }
      const cleanName = input.nombre.trim();
      if (!cleanName) {
        throw new Error('El nombre de la categoría no puede estar vacío.');
      }
      const category: Category = {
        id: makeId('cat'),
        nombre: cleanName,
        tipo: input.tipo,
        icono: input.icono,
        color: input.color,
      };
      persist((prev) => ({
        ...prev,
        categories: [...prev.categories, category],
      }));
      return category;
    },
    [isMutationAuthorized, persist],
  );

  const updateCategory = useCallback(
    (
      categoryId: string,
      patch: Partial<Pick<CreateCategoryInput, 'nombre' | 'color'>>,
    ): ActionResult => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para editar categorías.' };
      }
      const target = snapshotRef.current.categories.find((c) => c.id === categoryId);
      if (!target) {
        return { ok: false, error: 'Categoría no encontrada.' };
      }
      const nextName = patch.nombre !== undefined ? patch.nombre.trim().slice(0, 40) : target.nombre;
      if (!nextName) {
        return { ok: false, error: 'El nombre de la categoría no puede estar vacío.' };
      }
      const nextColor =
        patch.color && /^#[0-9a-fA-F]{6}$/.test(patch.color) ? patch.color : target.color;
      persist((prev) => ({
        ...prev,
        categories: prev.categories.map((c) =>
          c.id === categoryId ? { ...c, nombre: nextName, color: nextColor } : c,
        ),
      }));
      return { ok: true };
    },
    [isMutationAuthorized, persist],
  );

  const deleteCategory = useCallback(
    (categoryId: string): ActionResult => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para eliminar categorías.' };
      }
      const current = snapshotRef.current;
      const target = current.categories.find((c) => c.id === categoryId);
      if (!target) {
        return { ok: false, error: 'Categoría no encontrada.' };
      }

      const sameTypeRemaining = current.categories.filter(
        (c) => c.tipo === target.tipo && c.id !== categoryId,
      );
      if (sameTypeRemaining.length === 0) {
        return {
          ok: false,
          error: `Debe quedar al menos una categoría de ${target.tipo}.`,
        };
      }

      const fallbackCategoryId = sameTypeRemaining[0].id;
      persist((prev) => ({
        ...prev,
        categories: prev.categories.filter((c) => c.id !== categoryId),
        transactions: prev.transactions.map((tx) =>
          tx.categoria_id === categoryId ? { ...tx, categoria_id: fallbackCategoryId } : tx,
        ),
      }));
      return { ok: true };
    },
    [persist],
  );

  const updateProfile = useCallback(
    (patch: Partial<UserProfile>) => {
      if (!isMutationAuthorized()) return;
      const safePatch: Partial<UserProfile> = {};
      if (typeof patch.nombre === 'string' && patch.nombre.trim()) {
        safePatch.nombre = patch.nombre.trim().slice(0, 80);
      }
      if (patch.moneda === 'COP' || patch.moneda === 'USD' || patch.moneda === 'EUR') {
        safePatch.moneda = patch.moneda;
      }
      if (patch.tema === 'claro' || patch.tema === 'oscuro') {
        safePatch.tema = patch.tema;
      }
      if (patch.avatar_icono !== undefined) {
        if (patch.avatar_icono === '') {
          safePatch.avatar_icono = undefined;
        } else if (isValidAvatarIcon(patch.avatar_icono)) {
          safePatch.avatar_icono = patch.avatar_icono;
        }
      }
      if (patch.avatar_imagen_uri !== undefined) {
        if (patch.avatar_imagen_uri === '') {
          safePatch.avatar_imagen_uri = undefined;
        } else if (isValidAvatarDataUri(patch.avatar_imagen_uri)) {
          safePatch.avatar_imagen_uri = patch.avatar_imagen_uri.trim();
        } else {
          setStorageError('La imagen seleccionada excede el tamaño permitido (220 KB) o tiene formato inválido.');
          return;
        }
      }
      if (typeof patch.notificaciones_habilitadas === 'boolean') {
        safePatch.notificaciones_habilitadas = patch.notificaciones_habilitadas;
      }
      if (patch.modo_ahorro_default === 'porcentaje' || patch.modo_ahorro_default === 'fijo') {
        safePatch.modo_ahorro_default = patch.modo_ahorro_default;
      }
      if (
        typeof patch.porcentaje_ahorro_default === 'number' &&
        Number.isFinite(patch.porcentaje_ahorro_default)
      ) {
        safePatch.porcentaje_ahorro_default = Math.min(
          100,
          Math.max(0, Math.round(patch.porcentaje_ahorro_default)),
        );
      }
      if (
        typeof patch.monto_ahorro_default === 'number' &&
        Number.isFinite(patch.monto_ahorro_default)
      ) {
        safePatch.monto_ahorro_default = Math.min(
          MAX_SAFE_MONETARY_AMOUNT,
          Math.max(0, Math.round(patch.monto_ahorro_default)),
        );
      }

      persist((prev) => ({
        ...prev,
        profile: {
          ...prev.profile,
          ...safePatch,
          id: prev.profile.id,
        },
      }));
    },
    [isMutationAuthorized, persist],
  );

  const setThemeMode = useCallback(
    (mode: ThemeMode) => {
      if (mode !== 'claro' && mode !== 'oscuro') return;
      preferredThemeRef.current = mode;
      void AsyncStorage.setItem(THEME_PREF_KEY, mode).catch(() => undefined);
      if (activeAccountIdRef.current && isMutationAuthorized()) {
        persist((prev) => ({
          ...prev,
          profile: {
            ...prev.profile,
            tema: mode,
          },
        }));
      } else if (!activeAccountIdRef.current) {
        const updatedGuest = sanitizeSnapshotForPersistence({
          ...snapshotRef.current,
          profile: {
            ...snapshotRef.current.profile,
            tema: mode,
          },
        });
        snapshotRef.current = updatedGuest;
        setSnapshot(updatedGuest);
      }
    },
    [isMutationAuthorized, persist],
  );

  const configureLocalSecurity = useCallback(
    async (params: {
      enable: boolean;
      method: AccessMethod;
      newSecret?: string;
      currentSecret?: string;
    }): Promise<ActionResult> => {
      const targetId = activeAccountIdRef.current;
      if (!targetId || !isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión para cambiar la seguridad.' };
      }

      try {
        return await enqueueStorageOp(async () => {
          const hasExisting = (await hasStoredPinHash(targetId)) || snapshotRef.current.profile.pin_habilitado;
          if (hasExisting) {
            const candidate = params.currentSecret ?? '';
            if (!candidate.trim()) {
              return { ok: false, error: 'Debes ingresar tu PIN o contraseña actual para continuar.' };
            }
            const lockState = await loadPinLockoutState(targetId);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return { ok: false, error: `Demasiados intentos. Espera ${secs}s para intentar de nuevo.` };
            }
            const ok = await verifyStoredPin(candidate, targetId);
            if (!ok) {
              const failure = await recordPinFailureAttempt(targetId);
              if (failure.lockedUntil > Date.now()) {
                return {
                  ok: false,
                  error: `Clave actual incorrecta (${failure.failedAttempts}). Bloqueado temporalmente por ${failure.lockDurationSeconds}s.`,
                };
              }
              return {
                ok: false,
                error: `Clave actual incorrecta (${failure.failedAttempts}/5).`,
              };
            }
            await clearPinLockoutState(targetId);
          }

          if (params.enable) {
            const validation = validateAccessSecret(params.newSecret ?? '', params.method);
            if (!validation.valid || !validation.clean) {
              return {
                ok: false,
                error: validation.error ?? 'Define primero un PIN (4-6 dígitos) o contraseña segura.',
              };
            }
            await savePinHash(validation.clean, targetId);
            await clearPinLockoutState(targetId);

            const nextSnap = sanitizeSnapshotForPersistence({
              ...snapshotRef.current,
              profile: {
                ...snapshotRef.current.profile,
                pin_habilitado: true,
                auth_method: params.method,
              },
            });
            const nextRegistry = accountsRef.current.map((a) =>
              a.id === targetId ? toAccountSummary(nextSnap.profile, a) : a,
            );
            await AsyncStorage.setItem(getAccountSnapshotKey(targetId), JSON.stringify(nextSnap));
            await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(nextRegistry));

            snapshotRef.current = nextSnap;
            accountsRef.current = nextRegistry;
            sessionUnlockedRef.current = targetId;
            setSnapshot(nextSnap);
            setAccounts(nextRegistry);
            setSessionUnlockedAccountId(targetId);
            return { ok: true };
          }

          await clearStoredPinHash(targetId);
          await clearPinLockoutState(targetId);
          const nextSnap = sanitizeSnapshotForPersistence({
            ...snapshotRef.current,
            profile: {
              ...snapshotRef.current.profile,
              pin_habilitado: false,
              biometria_habilitada: false,
            },
          });
          const nextRegistry = accountsRef.current.map((a) =>
            a.id === targetId ? toAccountSummary(nextSnap.profile, a) : a,
          );
          await AsyncStorage.setItem(getAccountSnapshotKey(targetId), JSON.stringify(nextSnap));
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(nextRegistry));

          snapshotRef.current = nextSnap;
          accountsRef.current = nextRegistry;
          setSnapshot(nextSnap);
          setAccounts(nextRegistry);
          return { ok: true };
        });
      } catch {
        return { ok: false, error: 'No se pudo actualizar la clave segura del dispositivo.' };
      }
    },
    [enqueueStorageOp, isMutationAuthorized],
  );

  const setBiometricPreference = useCallback(
    (enabled: boolean): ActionResult => {
      if (!isMutationAuthorized()) {
        return { ok: false, error: 'Desbloquea tu sesión primero.' };
      }
      if (enabled && !snapshotRef.current.profile.pin_habilitado) {
        return { ok: false, error: 'Activa primero un PIN o contraseña local antes de habilitar la biometría.' };
      }
      persist((prev) => ({
        ...prev,
        profile: {
          ...prev.profile,
          biometria_habilitada: Boolean(enabled && prev.profile.pin_habilitado),
        },
      }));
      return { ok: true };
    },
    [isMutationAuthorized, persist],
  );

  const confirmPendingNotification = useCallback(
    (notificationId: string, categoria_id: string, ubicacion?: string): Transaction | null => {
      if (!isMutationAuthorized()) return null;
      const current = snapshotRef.current;
      const item = current.pendingNotifications.find((n) => n.id === notificationId);
      if (!item) return null;
      const catValid = current.categories.some(
        (c) => c.id === categoria_id && c.tipo === item.tipo,
      );
      if (!catValid) return null;

      let ahorroAsignado: number | undefined;
      if (item.tipo === 'ingreso') {
        if (
          current.profile.modo_ahorro_default === 'fijo' &&
          Number.isFinite(current.profile.monto_ahorro_default)
        ) {
          ahorroAsignado = Math.min(
            item.monto,
            Math.max(0, Math.round(current.profile.monto_ahorro_default ?? 0)),
          );
        } else {
          const clampedPct = Math.min(
            100,
            Math.max(0, current.profile.porcentaje_ahorro_default),
          );
          ahorroAsignado = Math.min(item.monto, Math.round((item.monto * clampedPct) / 100));
        }
      }

      const cleanMerchant = item.comercio_o_contacto?.trim();
      const tx: Transaction = {
        id: makeId('tx'),
        usuario_id: current.profile.id,
        categoria_id,
        monto: item.monto,
        tipo: item.tipo,
        descripcion: `${item.app_origen.toUpperCase()}: ${cleanMerchant || 'Movimiento detectado'}`,
        ubicacion: ubicacion?.trim() || cleanMerchant || undefined,
        fecha_registro: item.fecha_detectada,
        origen: 'notificacion',
        ahorro_asignado: ahorroAsignado,
      };

      persist((prev) => ({
        ...prev,
        transactions: [tx, ...prev.transactions],
        pendingNotifications: prev.pendingNotifications.filter((n) => n.id !== notificationId),
      }));
      return tx;
    },
    [persist],
  );

  const dismissPendingNotification = useCallback(
    (notificationId: string) => {
      if (!isMutationAuthorized()) return;
      persist((prev) => ({
        ...prev,
        pendingNotifications: prev.pendingNotifications.filter((n) => n.id !== notificationId),
      }));
    },
    [isMutationAuthorized, persist],
  );

  const simulateIncomingNotification = useCallback(
    (item: Omit<PendingNotificationItem, 'id' | 'fecha_detectada'>): PendingNotificationItem => {
      if (!isMutationAuthorized()) {
        throw new Error('Desbloquea tu sesión primero.');
      }
      if (!Number.isFinite(item.monto) || item.monto <= 0 || item.monto > MAX_SAFE_MONETARY_AMOUNT) {
        throw new Error('El monto de la notificación simulada debe ser válido y mayor a 0.');
      }
      const created: PendingNotificationItem = {
        ...item,
        id: makeId('notif'),
        fecha_detectada: new Date().toISOString(),
      };
      persist((prev) => ({
        ...prev,
        pendingNotifications: [created, ...prev.pendingNotifications],
      }));
      return created;
    },
    [persist],
  );

  const exportAsJson = useCallback(
    (period: ExportPeriod = 'todo') => {
      const sanitized = sanitizeSnapshotForPersistence(snapshot);
      if (period === 'todo') {
        return JSON.stringify(sanitized, null, 2);
      }
      const filtered = filterSnapshotForExport(sanitized, period);
      return JSON.stringify(
        {
          profile: sanitized.profile,
          categories: sanitized.categories,
          transactions: filtered.transactions,
          loans: filtered.loans,
          loanPayments: filtered.loanPayments,
          savingsGoals: filtered.savingsGoals,
          periodo: filtered.bounds.label,
        },
        null,
        2,
      );
    },
    [snapshot],
  );

  const exportAsCsv = useCallback(
    (period: ExportPeriod = 'todo') => {
      const categoryMap = new Map(snapshot.categories.map((c) => [c.id, c.nombre]));
      const filtered = filterSnapshotForExport(snapshot, period);
      const header =
        'id,fecha_registro,tipo,categoria_id,categoria_nombre,monto,descripcion,ubicacion,origen,ahorro_asignado';
      const escape = (v: string | number | undefined) => {
        const str = v === undefined ? '' : String(v);
        const singleLine = str.replace(/[\r\n]+/g, ' ');
        const neutralized = neutralizeCsvFormula(singleLine);
        return `"${neutralized.replace(/"/g, '""')}"`;
      };
      const rows = filtered.transactions.map((t) =>
        [
          escape(t.id),
          escape(t.fecha_registro),
          escape(t.tipo),
          escape(t.categoria_id),
          escape(categoryMap.get(t.categoria_id) ?? 'General'),
          escape(t.monto),
          escape(t.descripcion),
          escape(t.ubicacion),
          escape(t.origen),
          escape(t.ahorro_asignado ?? 0),
        ].join(','),
      );
      return [header, ...rows].join('\n');
    },
    [snapshot],
  );

  const exportAsPdf = useCallback(
    (period: ExportPeriod = 'todo') => {
      const generated = generateQashPdfReport(snapshot, period);
      return {
        bytes: generated.bytes,
        filename: generated.filename,
        summaryText: generated.summaryText,
        totalRecords: generated.totalRecords,
      };
    },
    [snapshot],
  );

  const resetDemoData = useCallback(() => {
    const targetId = activeAccountIdRef.current;
    if (!targetId || !isMutationAuthorized()) {
      return;
    }
    const baseDemo = createInitialSeedSnapshot();
    const freshProfile: UserProfile =
      targetId === DEFAULT_ACCOUNT_ID
        ? baseDemo.profile
        : {
            ...baseDemo.profile,
            id: targetId,
            nombre: snapshotRef.current.profile.nombre,
            email: snapshotRef.current.profile.email,
            moneda: snapshotRef.current.profile.moneda,
            tema: snapshotRef.current.profile.tema ?? 'claro',
          };
    const fresh = sanitizeSnapshotForPersistence({
      ...baseDemo,
      profile: freshProfile,
      transactions: baseDemo.transactions.map((t) => ({ ...t, usuario_id: targetId })),
      loans: baseDemo.loans.map((l) => ({ ...l, usuario_id: targetId })),
      savingsGoals: baseDemo.savingsGoals.map((g) => ({ ...g, usuario_id: targetId })),
    });
    snapshotRef.current = fresh;
    setSnapshot(fresh);
    const updatedRegistry = accountsRef.current.map((a) =>
      a.id === targetId ? toAccountSummary(fresh.profile, a) : a,
    );
    accountsRef.current = updatedRegistry;
    setAccounts(updatedRegistry);

    void enqueueStorageOp(async () => {
      await AsyncStorage.setItem(getAccountSnapshotKey(targetId), JSON.stringify(fresh));
      await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));
      await clearStoredPinHash(targetId);
      await clearPinLockoutState(targetId);
    }).catch((error) => {
      console.error('[QashProvider] Error restaurando datos demo:', error);
      setStorageError('No se pudo restablecer el almacenamiento local.');
    });
  }, [enqueueStorageOp, isMutationAuthorized]);

  const enterDemoMode = useCallback(async (): Promise<void> => {
    await enqueueStorageOp(async () => {
      const existingDemo = accountsRef.current.find((a) => a.id === DEFAULT_ACCOUNT_ID);
      if (existingDemo) {
        const hydratedDemo = await hydrateAccountSnapshot(existingDemo.id, existingDemo);
        const updatedReg = accountsRef.current.map((acc) =>
          acc.id === existingDemo.id ? toAccountSummary(hydratedDemo.snapshot.profile, acc) : acc,
        );
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedReg));
        await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, existingDemo.id);
        accountsRef.current = updatedReg;
        activeAccountIdRef.current = existingDemo.id;
        snapshotRef.current = hydratedDemo.snapshot;
        setAccounts(updatedReg);
        setActiveAccountId(existingDemo.id);
        setSessionUnlockedAccountId(hydratedDemo.snapshot.profile.pin_habilitado ? null : existingDemo.id);
        setSnapshot(hydratedDemo.snapshot);
        setStorageError(hydratedDemo.errorMsg);
        return;
      }

      const demoSnap = sanitizeSnapshotForPersistence(createInitialSeedSnapshot());
      const demoSummary = toAccountSummary(demoSnap.profile);
      const nextRegistry = [...accountsRef.current, demoSummary];
      await AsyncStorage.setItem(getAccountSnapshotKey(DEFAULT_ACCOUNT_ID), JSON.stringify(demoSnap));
      await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(nextRegistry));
      await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, DEFAULT_ACCOUNT_ID);

      accountsRef.current = nextRegistry;
      activeAccountIdRef.current = DEFAULT_ACCOUNT_ID;
      snapshotRef.current = demoSnap;
      sessionUnlockedRef.current = DEFAULT_ACCOUNT_ID;
      setAccounts(nextRegistry);
      setActiveAccountId(DEFAULT_ACCOUNT_ID);
      setSessionUnlockedAccountId(DEFAULT_ACCOUNT_ID);
      setSnapshot(demoSnap);
      setStorageError(null);
    });
  }, [enqueueStorageOp, hydrateAccountSnapshot]);

  const createAccount = useCallback(
    async (input: CreateLocalAccountInput): Promise<CreateAccountResult> => {
      const cleanName = input.nombre.trim().slice(0, 80);
      if (!cleanName) {
        throw new Error('El nombre completo es obligatorio.');
      }
      const emailValidation = validateTrustedIdentityEmail(input.email);
      if (!emailValidation.valid || !emailValidation.normalized) {
        throw new Error(emailValidation.error ?? 'Ingresa un correo electrónico válido.');
      }
      const cleanEmail = emailValidation.normalized.slice(0, 120);

      const rawSecretInput = input.secret ?? input.pin ?? '';
      let hasPin = false;
      let resolvedMethod: AccessMethod | undefined = input.authMethod;
      let cleanSecret = '';
      if (rawSecretInput.trim().length > 0) {
        const check = validateAccessSecret(rawSecretInput, input.authMethod);
        if (!check.valid || !check.clean) {
          throw new Error(check.error ?? 'La clave o PIN inicial no es válido.');
        }
        hasPin = true;
        cleanSecret = check.clean;
        resolvedMethod = check.kind;
      }

      return enqueueStorageOp(async () => {
        const duplicate = accountsRef.current.some(
          (acc) => acc.email.trim().toLowerCase() === cleanEmail,
        );
        if (duplicate) {
          throw new Error('Ya existe una cuenta registrada con ese correo electrónico.');
        }

        const newId = makeId('usr');
        const snap = input.seedDemo
          ? (() => {
              const seeded = createInitialSeedSnapshot();
              return sanitizeSnapshotForPersistence({
                ...seeded,
                profile: {
                  ...seeded.profile,
                  id: newId,
                  nombre: cleanName,
                  email: cleanEmail,
                  moneda: input.moneda ?? 'COP',
                  tema: input.tema ?? preferredThemeRef.current,
                  pin_habilitado: hasPin,
                  auth_method: resolvedMethod,
                  avatar_icono: 'wallet-outline',
                  biometria_habilitada: false,
                  notificaciones_habilitadas: Platform.OS !== 'web',
                },
                transactions: seeded.transactions.map((t) => ({ ...t, usuario_id: newId })),
                loans: seeded.loans.map((l) => ({ ...l, usuario_id: newId })),
                savingsGoals: seeded.savingsGoals.map((g) => ({ ...g, usuario_id: newId })),
              });
            })()
          : createEmptySnapshotForAccount({
              id: newId,
              nombre: cleanName,
              email: cleanEmail,
              moneda: input.moneda ?? 'COP',
              tema: input.tema ?? preferredThemeRef.current,
              pin_habilitado: hasPin,
            });

        if (Platform.OS === 'web') {
          snap.profile.notificaciones_habilitadas = false;
        }

        if (resolvedMethod) {
          snap.profile.auth_method = resolvedMethod;
        }
        if (!snap.profile.avatar_icono) {
          snap.profile.avatar_icono = 'wallet-outline';
        }

        if (hasPin) {
          await savePinHash(cleanSecret, newId);
          await clearPinLockoutState(newId);
        }

        const recoveryKey = await generateRecoveryKeyCode();
        await saveRecoveryKeyHash(recoveryKey, newId);

        const summaryRecord = toAccountSummary(snap.profile);
        const nextAccounts = [...accountsRef.current, summaryRecord];

        await AsyncStorage.setItem(getAccountSnapshotKey(newId), JSON.stringify(snap));
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(nextAccounts));

        accountsRef.current = nextAccounts;
        setAccounts(nextAccounts);

        if (input.deferSignIn) {
          const randomBytes = await Crypto.getRandomBytesAsync(16);
          const onboardingToken = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
          pendingOnboardingTokensRef.current.set(newId, onboardingToken);
          await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, SIGNED_OUT_SENTINEL);
          activeAccountIdRef.current = null;
          snapshotRef.current = createGuestSnapshot(preferredThemeRef.current);
          setActiveAccountId(null);
          sessionUnlockedRef.current = null;
          setSessionUnlockedAccountId(null);
          setSnapshot(snapshotRef.current);
          setStorageError(null);
          return { ...summaryRecord, recoveryKey, onboardingToken };
        } else {
          await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, newId);
          activeAccountIdRef.current = newId;
          snapshotRef.current = snap;
          sessionUnlockedRef.current = hasPin ? null : newId;
          setActiveAccountId(newId);
          setSessionUnlockedAccountId(hasPin ? null : newId);
          setSnapshot(snap);
        }
        setStorageError(null);

        return { ...summaryRecord, recoveryKey };
      });
    },
    [enqueueStorageOp],
  );

  const completeOnboardingSession = useCallback(
    async (accountId: string, onboardingToken: string): Promise<ActionResult> => {
      const expectedToken = pendingOnboardingTokensRef.current.get(accountId);
      if (!expectedToken || expectedToken !== onboardingToken) {
        return { ok: false, error: 'Inicia sesión con tu correo y clave para continuar.' };
      }
      pendingOnboardingTokensRef.current.delete(accountId);
      return enqueueStorageOp(async () => {
        const target = accountsRef.current.find((a) => a.id === accountId);
        if (!target) {
          return { ok: false, error: 'Inicia sesión con tu nueva cuenta.' };
        }
        const hydratedAcc = await hydrateAccountSnapshot(target.id, target);
        const updatedRegistry = accountsRef.current.map((acc) =>
          acc.id === target.id ? toAccountSummary(hydratedAcc.snapshot.profile, acc) : acc,
        );
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));
        await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, target.id);

        accountsRef.current = updatedRegistry;
        activeAccountIdRef.current = target.id;
        snapshotRef.current = hydratedAcc.snapshot;
        sessionUnlockedRef.current = target.id;
        setAccounts(updatedRegistry);
        setActiveAccountId(target.id);
        setSessionUnlockedAccountId(target.id);
        setSnapshot(hydratedAcc.snapshot);
        setStorageError(hydratedAcc.errorMsg);
        return { ok: true };
      });
    },
    [enqueueStorageOp, hydrateAccountSnapshot],
  );

  const loginWithCredentials = useCallback(
    async (email: string, secret: string): Promise<ActionResult> => {
      const cleanEmail = email.trim().toLowerCase();
      if (!isValidEmail(cleanEmail)) {
        return { ok: false, error: 'Ingresa un correo electrónico válido.' };
      }

      try {
        return await enqueueStorageOp(async () => {
          const candidate = secret ?? '';
          if (!candidate.trim()) {
            await performDummyPbkdf2Work();
            return {
              ok: false,
              error: 'Credenciales inválidas. Verifica tu correo y tu PIN o contraseña.',
            };
          }
          const target = accountsRef.current.find(
            (a) => a.email.trim().toLowerCase() === cleanEmail,
          );
          if (!target) {
            await performDummyPbkdf2Work();
            return {
              ok: false,
              error: 'Credenciales inválidas. Verifica tu correo y tu PIN o contraseña.',
            };
          }

          let hasHash = false;
          try {
            hasHash = await hasStoredPinHash(target.id);
          } catch {
            return {
              ok: false,
              error: 'No se pudo acceder al almacenamiento seguro del dispositivo.',
            };
          }

          const isProtected = target.pin_habilitado || hasHash;
          if (isProtected) {
            const lockState = await loadPinLockoutState(target.id);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return {
                ok: false,
                error: `Demasiados intentos fallidos. Espera ${secs}s para intentar de nuevo.`,
              };
            }
            const validSecret = await verifyStoredPin(candidate, target.id);
            if (!validSecret) {
              const failure = await recordPinFailureAttempt(target.id);
              if (failure.lockedUntil > Date.now()) {
                return {
                  ok: false,
                  error: `Demasiados intentos fallidos. Espera ${failure.lockDurationSeconds}s para intentar de nuevo.`,
                };
              }
              return {
                ok: false,
                error: 'Credenciales inválidas. Verifica tu correo y tu PIN o contraseña.',
              };
            }
            await clearPinLockoutState(target.id);
          }

          pendingOnboardingTokensRef.current.delete(target.id);
          const hydratedAcc = await hydrateAccountSnapshot(target.id, target);
          const updatedRegistry = accountsRef.current.map((acc) =>
            acc.id === target.id ? toAccountSummary(hydratedAcc.snapshot.profile, acc) : acc,
          );
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));
          await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, target.id);

          accountsRef.current = updatedRegistry;
          activeAccountIdRef.current = target.id;
          snapshotRef.current = hydratedAcc.snapshot;
          sessionUnlockedRef.current = target.id;
          setAccounts(updatedRegistry);
          setActiveAccountId(target.id);
          setSessionUnlockedAccountId(target.id);
          setSnapshot(hydratedAcc.snapshot);
          setStorageError(hydratedAcc.errorMsg);
          return { ok: true };
        });
      } catch (error) {
        console.error('[QashProvider] Error iniciando sesión:', error);
        return { ok: false, error: 'No se pudo verificar el acceso en el almacenamiento local.' };
      }
    },
    [enqueueStorageOp, hydrateAccountSnapshot],
  );

  const recoverAccessWithEmail = useCallback(
    async (params: {
      email: string;
      recoveryKey: string;
      newSecret: string;
      authMethod: AccessMethod;
    }): Promise<ActionResult & { recoveryKey?: string }> => {
      const cleanEmail = params.email.trim().toLowerCase();
      if (!isValidEmail(cleanEmail)) {
        return { ok: false, error: 'Ingresa el correo electrónico registrado.' };
      }
      const keyInput = params.recoveryKey.trim().toUpperCase();
      if (!keyInput) {
        return { ok: false, error: 'Ingresa tu Llave de Recuperación personal.' };
      }
      const secretCheck = validateAccessSecret(params.newSecret, params.authMethod);
      if (!secretCheck.valid || !secretCheck.clean) {
        return { ok: false, error: secretCheck.error ?? 'La nueva clave no es válida.' };
      }
      const verifiedNewSecret = secretCheck.clean;

      try {
        return await enqueueStorageOp(async () => {
          const uniformFailMsg =
            'No fue posible validar ese correo y llave de recuperación en este dispositivo.';
          const target = accountsRef.current.find(
            (a) => a.email.trim().toLowerCase() === cleanEmail,
          );
          if (!target) {
            await performDummyPbkdf2Work();
            return { ok: false, error: uniformFailMsg };
          }

          let hasRecovery = false;
          try {
            hasRecovery = await hasStoredRecoveryKey(target.id);
          } catch {
            return {
              ok: false,
              error: 'No se pudo acceder al almacenamiento seguro del dispositivo.',
            };
          }
          if (!hasRecovery) {
            await performDummyPbkdf2Work();
            return { ok: false, error: uniformFailMsg };
          }

          const lockState = await loadPinLockoutState(target.id);
          const now = Date.now();
          if (lockState.lockedUntil > now) {
            const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
            return {
              ok: false,
              error: `Recuperación bloqueada temporalmente. Espera ${secs}s.`,
            };
          }

          const keyOk = await verifyStoredRecoveryKey(keyInput, target.id);
          if (!keyOk) {
            const failure = await recordPinFailureAttempt(target.id);
            if (failure.lockedUntil > Date.now()) {
              return {
                ok: false,
                error: `Demasiados intentos fallidos. Espera ${failure.lockDurationSeconds}s.`,
              };
            }
            return { ok: false, error: uniformFailMsg };
          }

          await savePinHash(verifiedNewSecret, target.id);
          const nextRecoveryKey = await generateRecoveryKeyCode();
          await saveRecoveryKeyHash(nextRecoveryKey, target.id);
          await clearPinLockoutState(target.id);

          const hydratedAcc = await hydrateAccountSnapshot(target.id, target);
          const updatedSnap: QashSnapshot = sanitizeSnapshotForPersistence({
            ...hydratedAcc.snapshot,
            profile: {
              ...hydratedAcc.snapshot.profile,
              pin_habilitado: true,
              auth_method: params.authMethod,
            },
          });
          await AsyncStorage.setItem(getAccountSnapshotKey(target.id), JSON.stringify(updatedSnap));

          const updatedRegistry = accountsRef.current.map((acc) =>
            acc.id === target.id ? toAccountSummary(updatedSnap.profile, acc) : acc,
          );
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));

          accountsRef.current = updatedRegistry;
          setAccounts(updatedRegistry);
          if (activeAccountIdRef.current === target.id) {
            snapshotRef.current = updatedSnap;
            setSnapshot(updatedSnap);
          }
          return { ok: true, recoveryKey: nextRecoveryKey };
        });
      } catch (error) {
        console.error('[QashProvider] Error recuperando acceso:', error);
        return { ok: false, error: 'No se pudo restablecer la clave en el dispositivo.' };
      }
    },
    [enqueueStorageOp, hydrateAccountSnapshot],
  );

  const regenerateRecoveryKey = useCallback(
    async (currentSecret?: string): Promise<ActionResult & { recoveryKey?: string }> => {
      const targetId = activeAccountIdRef.current;
      if (!targetId) {
        return { ok: false, error: 'Debes iniciar sesión para gestionar tu llave de recuperación.' };
      }

      try {
        return await enqueueStorageOp(async () => {
          let hasHash = false;
          try {
            hasHash = await hasStoredPinHash(targetId);
          } catch {
            return {
              ok: false,
              error: 'No se pudo verificar tu clave actual en el almacenamiento seguro.',
            };
          }

          if (snapshotRef.current.profile.pin_habilitado || hasHash) {
            const candidate = currentSecret ?? '';
            if (!candidate.trim()) {
              return {
                ok: false,
                error: 'Ingresa tu PIN o contraseña actual para regenerar tu llave de recuperación.',
              };
            }
            const lockState = await loadPinLockoutState(targetId);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return { ok: false, error: `Demasiados intentos. Espera ${secs}s.` };
            }
            const ok = await verifyStoredPin(candidate, targetId);
            if (!ok) {
              const failure = await recordPinFailureAttempt(targetId);
              return {
                ok: false,
                error: `Clave actual incorrecta (${failure.failedAttempts}/5).`,
              };
            }
            await clearPinLockoutState(targetId);
          }

          const recoveryKey = await generateRecoveryKeyCode();
          await saveRecoveryKeyHash(recoveryKey, targetId);
          return { ok: true, recoveryKey };
        });
      } catch {
        return { ok: false, error: 'No se pudo generar la llave de recuperación.' };
      }
    },
    [enqueueStorageOp],
  );

  const changeAccountEmail = useCallback(
    async (newEmail: string, currentSecret?: string): Promise<ActionResult> => {
      const targetId = activeAccountIdRef.current;
      if (!targetId) {
        return { ok: false, error: 'Debes haber iniciado sesión para cambiar tu correo.' };
      }

      const emailCheck = validateTrustedIdentityEmail(newEmail);
      if (!emailCheck.valid || !emailCheck.normalized) {
        return { ok: false, error: emailCheck.error ?? 'Correo electrónico inválido.' };
      }
      const nextEmail = emailCheck.normalized.slice(0, 120);

      try {
        return await enqueueStorageOp(async () => {
          const emailTaken = accountsRef.current.some(
            (acc) => acc.id !== targetId && acc.email.trim().toLowerCase() === nextEmail,
          );
          if (emailTaken) {
            return {
              ok: false,
              error: 'Ese correo electrónico ya está asociado a otra cuenta local.',
            };
          }

          let hasHash = false;
          try {
            hasHash = await hasStoredPinHash(targetId);
          } catch {
            return {
              ok: false,
              error: 'No se pudo validar tu sesión segura.',
            };
          }

          if (snapshotRef.current.profile.pin_habilitado || hasHash) {
            const candidate = currentSecret ?? '';
            if (!candidate.trim()) {
              return {
                ok: false,
                error: 'Por seguridad, confirma tu PIN o contraseña actual para cambiar tu correo.',
              };
            }
            const lockState = await loadPinLockoutState(targetId);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return { ok: false, error: `Demasiados intentos. Espera ${secs}s.` };
            }
            const ok = await verifyStoredPin(candidate, targetId);
            if (!ok) {
              const failure = await recordPinFailureAttempt(targetId);
              return {
                ok: false,
                error: `Clave actual incorrecta (${failure.failedAttempts}/5).`,
              };
            }
            await clearPinLockoutState(targetId);
          }

          const updatedSnap = sanitizeSnapshotForPersistence({
            ...snapshotRef.current,
            profile: { ...snapshotRef.current.profile, email: nextEmail },
          });
          const updatedRegistry = accountsRef.current.map((acc) =>
            acc.id === targetId ? toAccountSummary(updatedSnap.profile, acc) : acc,
          );
          await AsyncStorage.setItem(getAccountSnapshotKey(targetId), JSON.stringify(updatedSnap));
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));

          accountsRef.current = updatedRegistry;
          snapshotRef.current = updatedSnap;
          setAccounts(updatedRegistry);
          setSnapshot(updatedSnap);
          return { ok: true };
        });
      } catch {
        return { ok: false, error: 'No se pudo actualizar el correo electrónico.' };
      }
    },
    [enqueueStorageOp],
  );

  const switchAccount = useCallback(
    async (accountId: string, secret?: string): Promise<ActionResult> => {
      try {
        return await enqueueStorageOp(async () => {
          const target = accountsRef.current.find((a) => a.id === accountId);
          if (!target) {
            return { ok: false, error: 'La cuenta seleccionada no existe en este dispositivo.' };
          }

          let hasHash = false;
          try {
            hasHash = await hasStoredPinHash(target.id);
          } catch {
            return { ok: false, error: 'No se pudo verificar la seguridad de la cuenta.' };
          }
          if (target.pin_habilitado || hasHash) {
            const candidate = typeof secret === 'string' ? secret : '';
            if (!candidate.trim()) {
              return { ok: false, error: 'Se requiere tu PIN o contraseña para cambiar a esa cuenta.' };
            }
            const lockState = await loadPinLockoutState(target.id);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return { ok: false, error: `Demasiados intentos. Espera ${secs}s.` };
            }
            const ok = await verifyStoredPin(candidate, target.id);
            if (!ok) {
              await recordPinFailureAttempt(target.id);
              return { ok: false, error: 'Credenciales inválidas para cambiar a esa cuenta.' };
            }
            await clearPinLockoutState(target.id);
          }

          const hydratedAcc = await hydrateAccountSnapshot(target.id, target);
          const updatedRegistry = accountsRef.current.map((acc) =>
            acc.id === target.id ? toAccountSummary(hydratedAcc.snapshot.profile, acc) : acc,
          );
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(updatedRegistry));
          await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, target.id);

          accountsRef.current = updatedRegistry;
          activeAccountIdRef.current = target.id;
          snapshotRef.current = hydratedAcc.snapshot;
          sessionUnlockedRef.current = target.id;
          setAccounts(updatedRegistry);
          setActiveAccountId(target.id);
          setSessionUnlockedAccountId(target.id);
          setSnapshot(hydratedAcc.snapshot);
          setStorageError(hydratedAcc.errorMsg);
          return { ok: true };
        });
      } catch (error) {
        console.error('[QashProvider] Error cambiando de cuenta:', error);
        return { ok: false, error: 'No se pudo cargar la cuenta seleccionada.' };
      }
    },
    [enqueueStorageOp, hydrateAccountSnapshot],
  );

  const signOutAccount = useCallback(async (): Promise<void> => {
    await enqueueStorageOp(async () => {
      clearNativeExportCacheSafe();
      await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, SIGNED_OUT_SENTINEL);
      sessionUnlockedRef.current = null;
      enterGuestState();
    });
  }, [enqueueStorageOp, enterGuestState]);

  const deleteAccount = useCallback(
    async (accountId: string, currentPin?: string): Promise<ActionResult> => {
      try {
        return await enqueueStorageOp(async () => {
          const currentList = accountsRef.current;
          const target = currentList.find((a) => a.id === accountId);
          if (!target) {
            return { ok: false, error: 'Cuenta no encontrada.' };
          }

          let hasHash = false;
          try {
            hasHash = await hasStoredPinHash(accountId);
          } catch {
            return {
              ok: false,
              error: 'No se pudo verificar el almacenamiento seguro de la cuenta.',
            };
          }

          if (target.pin_habilitado || hasHash) {
            const candidate = typeof currentPin === 'string' ? currentPin : '';
            if (!candidate.trim()) {
              return {
                ok: false,
                error: 'Ingresa el PIN o contraseña actual de esta cuenta para eliminarla.',
              };
            }
            const lockState = await loadPinLockoutState(accountId);
            const now = Date.now();
            if (lockState.lockedUntil > now) {
              const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
              return {
                ok: false,
                error: `Demasiados intentos fallidos. Espera ${secs}s para eliminar esta cuenta.`,
              };
            }
            const validSecret = await verifyStoredPin(candidate, accountId);
            if (!validSecret) {
              const failure = await recordPinFailureAttempt(accountId);
              if (failure.lockedUntil > Date.now()) {
                return {
                  ok: false,
                  error: `Clave incorrecta (${failure.failedAttempts}). Bloqueado por ${failure.lockDurationSeconds}s.`,
                };
              }
              return {
                ok: false,
                error: `PIN o contraseña incorrecta para eliminar la cuenta (${failure.failedAttempts}/5).`,
              };
            }
            await clearPinLockoutState(accountId);
          }

          const remaining = currentList.filter((a) => a.id !== accountId);
          await AsyncStorage.removeItem(getAccountSnapshotKey(accountId));
          if (sqliteStoreRef.current) {
            await deleteAccountFromSqliteStore(sqliteStoreRef.current, accountId).catch(
              () => undefined,
            );
          }
          await clearStoredPinHash(accountId);
          await clearStoredRecoveryKey(accountId);
          await clearPinLockoutState(accountId);
          clearNativeExportCacheSafe();
          await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(remaining));

          accountsRef.current = remaining;
          setAccounts(remaining);

          if (activeAccountIdRef.current === accountId) {
            await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, SIGNED_OUT_SENTINEL);
            enterGuestState();
          }
          return { ok: true };
        });
      } catch (error) {
        console.error('[QashProvider] Error eliminando cuenta:', error);
        return { ok: false, error: 'No se pudo eliminar la cuenta local.' };
      }
    },
    [enqueueStorageOp, enterGuestState],
  );

  useEffect(() => {
    let alive = true;
    notifCoordinatorRef.current = createNotificationUiSessionCoordinator({
      onPendingNotification: (item, usuarioId) => {
        if (!alive) return;
        if (
          activeAccountIdRef.current !== usuarioId ||
          sessionUnlockedRef.current !== usuarioId
        ) {
          return;
        }
        persist((prev) => {
          if (prev.pendingNotifications.some((n) => n.id === item.id)) {
            return prev;
          }
          return {
            ...prev,
            pendingNotifications: [item, ...prev.pendingNotifications],
          };
        });
      },
    });

    if (Platform.OS !== 'web') {
      void tryOpenNativeQashStore().then((store) => {
        if (!alive || !store) return;
        sqliteStoreRef.current = store;
        const activeSnap = snapshotRef.current;
        if (
          activeAccountIdRef.current &&
          sessionUnlockedRef.current === activeAccountIdRef.current &&
          activeSnap.profile.id !== 'guest'
        ) {
          void syncUserSnapshotToSqliteStore(store, activeSnap).catch(() => undefined);
        }
      });
    }

    return () => {
      alive = false;
      void notifCoordinatorRef.current?.dispose();
      notifCoordinatorRef.current = null;
      void sqliteStoreRef.current?.dispose();
      sqliteStoreRef.current = null;
    };
  }, [persist]);

  useEffect(() => {
    if (!hydrated || !notifCoordinatorRef.current) {
      return;
    }
    const unlocked = Boolean(activeAccountId && sessionUnlockedAccountId === activeAccountId);
    void notifCoordinatorRef.current.syncSession({
      usuarioId: activeAccountId,
      unlocked,
      notificationsEnabled: Boolean(snapshot.profile.notificaciones_habilitadas),
    });
  }, [
    hydrated,
    activeAccountId,
    sessionUnlockedAccountId,
    snapshot.profile.notificaciones_habilitadas,
  ]);

  const summary = useMemo(() => computeAccountingSummary(snapshot), [snapshot]);

  const filterTransactions = useCallback(
    (filters: TransactionFilters) =>
      filterTransactionsList(snapshot.transactions, filters, snapshot.categories),
    [snapshot.categories, snapshot.transactions],
  );

  const getPaymentsForLoan = useCallback(
    (loanId: string) =>
      snapshot.loanPayments
        .filter((p) => p.prestamo_id === loanId)
        .sort((a, b) => new Date(b.fecha_abono).getTime() - new Date(a.fecha_abono).getTime()),
    [snapshot.loanPayments],
  );

  const value = useMemo<IQashContextValue>(
    () => ({
      ...snapshot,
      accounts,
      activeAccountId,
      sessionUnlockedAccountId,
      markSessionLocked,
      markSessionUnlocked,
      hydrated,
      storageError,
      clearStorageError,
      summary,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      addLoan,
      registerLoanPayment,
      settleLoan,
      deleteLoan,
      addSavingsGoal,
      contributeToGoal,
      deleteSavingsGoal,
      addCategory,
      updateCategory,
      deleteCategory,
      updateProfile,
      setThemeMode,
      configureLocalSecurity,
      setBiometricPreference,
      confirmPendingNotification,
      dismissPendingNotification,
      simulateIncomingNotification,
      exportAsJson,
      exportAsCsv,
      exportAsPdf,
      resetDemoData,
      enterDemoMode,
      createAccount,
      completeOnboardingSession,
      loginWithCredentials,
      recoverAccessWithEmail,
      regenerateRecoveryKey,
      changeAccountEmail,
      switchAccount,
      signOutAccount,
      deleteAccount,
      filterTransactions,
      getPaymentsForLoan,
    }),
    [
      snapshot,
      accounts,
      activeAccountId,
      sessionUnlockedAccountId,
      markSessionLocked,
      markSessionUnlocked,
      hydrated,
      storageError,
      clearStorageError,
      summary,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      addLoan,
      registerLoanPayment,
      settleLoan,
      deleteLoan,
      addSavingsGoal,
      contributeToGoal,
      deleteSavingsGoal,
      addCategory,
      updateCategory,
      deleteCategory,
      updateProfile,
      setThemeMode,
      configureLocalSecurity,
      setBiometricPreference,
      confirmPendingNotification,
      dismissPendingNotification,
      simulateIncomingNotification,
      exportAsJson,
      exportAsCsv,
      exportAsPdf,
      resetDemoData,
      enterDemoMode,
      createAccount,
      completeOnboardingSession,
      loginWithCredentials,
      recoverAccessWithEmail,
      regenerateRecoveryKey,
      changeAccountEmail,
      switchAccount,
      signOutAccount,
      deleteAccount,
      filterTransactions,
      getPaymentsForLoan,
    ],
  );

  return <QashContext.Provider value={value}>{children}</QashContext.Provider>;
};

export function useQash(): IQashContextValue {
  const ctx = useContext(QashContext);
  if (!ctx) {
    throw new Error('useQash debe usarse dentro de QashProvider');
  }
  return ctx;
}
