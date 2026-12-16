import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  Category,
  Loan,
  LoanPayment,
  LocalAccountSummary,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  Transaction,
  UserProfile,
} from '../types/models';
import type {
  ActionResult,
  CreateCategoryInput,
  CreateLoanInput,
  CreateLocalAccountInput,
  CreateSavingsGoalInput,
  CreateTransactionInput,
  IQashContextValue,
  RegisterLoanPaymentInput,
  TransactionFilters,
} from '../types/services';
import {
  calculateLoanTotal,
  isValidEmail,
  isValidYmdDate,
  MAX_SAFE_MONETARY_AMOUNT,
} from '../utils/formatters';
import {
  clearPinLockoutState,
  clearStoredPinHash,
  hasStoredPinHash,
  loadPinLockoutState,
  recordPinFailureAttempt,
  savePinHash,
  validateAccessSecret,
  verifyStoredPin,
} from '../utils/pinSecurity';

const LEGACY_STORAGE_KEY = '@qash_snapshot_v1';
const ACCOUNTS_REGISTRY_KEY = '@qash_accounts_registry_v1';
const ACTIVE_ACCOUNT_KEY = '@qash_active_account_v1';
const SIGNED_OUT_SENTINEL = '__signed_out__';
const ACCOUNT_SNAPSHOT_PREFIX = '@qash_snapshot_v2_';

function createGuestSnapshot(): QashSnapshot {
  return createEmptySnapshotForAccount({
    id: 'guest',
    nombre: 'Invitado',
    email: 'sesion@qash.app',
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
  const [accounts, setAccounts] = useState<LocalAccountSummary[]>(() => [
    toAccountSummary(createInitialSeedSnapshot().profile),
  ]);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(DEFAULT_ACCOUNT_ID);
  const [snapshot, setSnapshot] = useState<QashSnapshot>(() => createInitialSeedSnapshot());
  const [hydrated, setHydrated] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const activeAccountIdRef = useRef(activeAccountId);
  activeAccountIdRef.current = activeAccountId;
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  const clearStorageError = useCallback(() => {
    setStorageError(null);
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
    const guestEmpty = createGuestSnapshot();
    activeAccountIdRef.current = null;
    snapshotRef.current = guestEmpty;
    setActiveAccountId(null);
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
      const sanitized = sanitizeSnapshotForPersistence({
        ...parsed,
        profile: { ...parsed.profile, id: accountId },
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

        // Migración automática desde clave única v1 (o inicialización limpia primera vez)
        const rawLegacy = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
        let initialSnap = createInitialSeedSnapshot();
        let initialErr: string | null = null;

        if (rawLegacy) {
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(rawLegacy);
          } catch {
            parsed = null;
          }
          if (isValidSnapshot(parsed)) {
            const legacyPin = parsed.profile.pin_codigo;
            const targetId = parsed.profile.id || DEFAULT_ACCOUNT_ID;
            initialSnap = sanitizeSnapshotForPersistence({
              ...parsed,
              profile: { ...parsed.profile, id: targetId },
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
        }

        const primaryId = initialSnap.profile.id || DEFAULT_ACCOUNT_ID;
        const primarySummary = toAccountSummary(initialSnap.profile);
        await AsyncStorage.setItem(getAccountSnapshotKey(primaryId), JSON.stringify(initialSnap));
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify([primarySummary]));
        await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, primaryId);
        if (rawLegacy !== null) {
          await AsyncStorage.removeItem(LEGACY_STORAGE_KEY);
        }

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
      }).catch((error) => {
        console.error('[QashProvider] Error guardando en AsyncStorage:', error);
        setStorageError('No se pudo guardar localmente en el almacenamiento del dispositivo.');
      });
    },
    [enqueueStorageOp],
  );

  const addTransaction = useCallback(
    (input: CreateTransactionInput): Transaction => {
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
      if (
        input.fecha_registro !== undefined &&
        (!input.fecha_registro.trim() || !Number.isFinite(Date.parse(input.fecha_registro)))
      ) {
        throw new Error('La fecha de la transacción es inválida.');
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
        fecha_registro: input.fecha_registro?.trim() ?? new Date().toISOString(),
        origen: input.origen ?? 'manual',
        ahorro_asignado: ahorro,
      };

      persist((prev) => ({
        ...prev,
        transactions: [tx, ...prev.transactions],
      }));
      return tx;
    },
    [persist],
  );

  const deleteTransaction = useCallback(
    (id: string) => {
      persist((prev) => ({
        ...prev,
        transactions: prev.transactions.filter((t) => t.id !== id),
      }));
    },
    [persist],
  );

  const addLoan = useCallback(
    (input: CreateLoanInput): Loan => {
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

      persist((prev) => {
        const latestLoan = prev.loans.find((l) => l.id === input.prestamo_id);
        if (!latestLoan || latestLoan.estado === 'saldado' || amount > latestLoan.saldo_pendiente) {
          return prev;
        }
        return {
          ...prev,
          loanPayments: [payment, ...prev.loanPayments],
          loans: prev.loans.map((loan) =>
            loan.id === input.prestamo_id
              ? applyLoanPayment(loan, prev.loanPayments, payment)
              : loan,
          ),
        };
      });
      return { ok: true, payment };
    },
    [persist],
  );

  const settleLoan = useCallback(
    (loanId: string, nota?: string) => {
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
    [persist],
  );

  const addSavingsGoal = useCallback(
    (input: CreateSavingsGoalInput): SavingsGoal => {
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
    (goalId: string, amount: number): ActionResult => {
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
    [persist],
  );

  const deleteSavingsGoal = useCallback(
    (goalId: string) => {
      persist((prev) => ({
        ...prev,
        savingsGoals: prev.savingsGoals.filter((g) => g.id !== goalId),
      }));
    },
    [persist],
  );

  const addCategory = useCallback(
    (input: CreateCategoryInput): Category => {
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
    [persist],
  );

  const deleteCategory = useCallback(
    (categoryId: string): ActionResult => {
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
      const safePatch: Partial<UserProfile> = {};
      if (typeof patch.nombre === 'string' && patch.nombre.trim()) {
        safePatch.nombre = patch.nombre.trim().slice(0, 80);
      }
      if (typeof patch.email === 'string' && isValidEmail(patch.email.trim())) {
        const candidateEmail = patch.email.trim().toLowerCase().slice(0, 120);
        const currentId = snapshotRef.current.profile.id;
        const emailTaken = accountsRef.current.some(
          (acc) => acc.id !== currentId && acc.email.trim().toLowerCase() === candidateEmail,
        );
        if (emailTaken) {
          setStorageError('Ese correo electrónico ya pertenece a otra cuenta registrada.');
          return;
        }
        safePatch.email = candidateEmail;
      }
      if (patch.moneda === 'COP' || patch.moneda === 'USD' || patch.moneda === 'EUR') {
        safePatch.moneda = patch.moneda;
      }
      if (patch.tema === 'claro' || patch.tema === 'oscuro') {
        safePatch.tema = patch.tema;
      }
      if (typeof patch.pin_habilitado === 'boolean') {
        safePatch.pin_habilitado = patch.pin_habilitado;
      }
      if (typeof patch.biometria_habilitada === 'boolean') {
        safePatch.biometria_habilitada = patch.biometria_habilitada;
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

      persist((prev) => {
        const nextPinEnabled = safePatch.pin_habilitado ?? prev.profile.pin_habilitado;
        const nextBiometria =
          nextPinEnabled && safePatch.biometria_habilitada !== undefined
            ? safePatch.biometria_habilitada
            : nextPinEnabled
              ? prev.profile.biometria_habilitada
              : false;
        return {
          ...prev,
          profile: {
            ...prev.profile,
            ...safePatch,
            id: prev.profile.id,
            biometria_habilitada: nextBiometria,
          },
        };
      });
    },
    [persist],
  );

  const confirmPendingNotification = useCallback(
    (notificationId: string, categoria_id: string, ubicacion?: string): Transaction | null => {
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
      persist((prev) => ({
        ...prev,
        pendingNotifications: prev.pendingNotifications.filter((n) => n.id !== notificationId),
      }));
    },
    [persist],
  );

  const simulateIncomingNotification = useCallback(
    (item: Omit<PendingNotificationItem, 'id' | 'fecha_detectada'>): PendingNotificationItem => {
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
    () => JSON.stringify(sanitizeSnapshotForPersistence(snapshot), null, 2),
    [snapshot],
  );

  const exportAsCsv = useCallback(() => {
    const header =
      'id,fecha_registro,tipo,categoria_id,monto,descripcion,ubicacion,origen,ahorro_asignado';
    const escape = (v: string | number | undefined) => {
      const str = v === undefined ? '' : String(v);
      const singleLine = str.replace(/[\r\n]+/g, ' ');
      const neutralized = neutralizeCsvFormula(singleLine);
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const rows = snapshot.transactions.map((t) =>
      [
        escape(t.id),
        escape(t.fecha_registro),
        escape(t.tipo),
        escape(t.categoria_id),
        escape(t.monto),
        escape(t.descripcion),
        escape(t.ubicacion),
        escape(t.origen),
        escape(t.ahorro_asignado ?? 0),
      ].join(','),
    );
    return [header, ...rows].join('\n');
  }, [snapshot.transactions]);

  const resetDemoData = useCallback(() => {
    const targetId = activeAccountIdRef.current;
    if (!targetId) {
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
  }, [enqueueStorageOp]);

  const createAccount = useCallback(
    async (input: CreateLocalAccountInput): Promise<LocalAccountSummary> => {
      const cleanName = input.nombre.trim().slice(0, 80);
      if (!cleanName) {
        throw new Error('El nombre de la cuenta es obligatorio.');
      }
      const cleanEmail = input.email.trim().toLowerCase().slice(0, 120);
      if (!isValidEmail(cleanEmail)) {
        throw new Error('Ingresa un correo electrónico válido para la nueva cuenta.');
      }

      const rawPin = input.pin?.trim() ?? '';
      let hasPin = false;
      if (rawPin.length > 0) {
        const check = validateAccessSecret(rawPin);
        if (!check.valid || !check.clean) {
          throw new Error(check.error ?? 'La clave o PIN inicial no es válido.');
        }
        hasPin = true;
      }

      return enqueueStorageOp(async () => {
        const duplicate = accountsRef.current.some(
          (acc) => acc.email.trim().toLowerCase() === cleanEmail,
        );
        if (duplicate) {
          throw new Error('Ya existe una cuenta local registrada con ese correo electrónico.');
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
                  tema: input.tema ?? 'claro',
                  pin_habilitado: hasPin,
                  biometria_habilitada: false,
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
              tema: input.tema ?? 'claro',
              pin_habilitado: hasPin,
            });

        if (hasPin) {
          await savePinHash(rawPin, newId);
          await clearPinLockoutState(newId);
        }

        const summaryRecord = toAccountSummary(snap.profile);
        const nextAccounts = [...accountsRef.current, summaryRecord];

        await AsyncStorage.setItem(getAccountSnapshotKey(newId), JSON.stringify(snap));
        await AsyncStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(nextAccounts));
        await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, newId);

        accountsRef.current = nextAccounts;
        activeAccountIdRef.current = newId;
        snapshotRef.current = snap;
        setAccounts(nextAccounts);
        setActiveAccountId(newId);
        setSnapshot(snap);
        setStorageError(null);

        return summaryRecord;
      });
    },
    [enqueueStorageOp],
  );

  const switchAccount = useCallback(
    async (accountId: string): Promise<ActionResult> => {
      try {
        return await enqueueStorageOp(async () => {
          const target = accountsRef.current.find((a) => a.id === accountId);
          if (!target) {
            return { ok: false, error: 'La cuenta seleccionada no existe en este dispositivo.' };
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
          setAccounts(updatedRegistry);
          setActiveAccountId(target.id);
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
      await AsyncStorage.setItem(ACTIVE_ACCOUNT_KEY, SIGNED_OUT_SENTINEL);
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
          if (currentList.length <= 1) {
            return {
              ok: false,
              error: 'Debe permanecer al menos una cuenta registrada en el dispositivo.',
            };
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
            const candidate = typeof currentPin === 'string' ? currentPin.trim() : '';
            if (!candidate) {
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
          await clearStoredPinHash(accountId);
          await clearPinLockoutState(accountId);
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

  const summary = useMemo(() => computeAccountingSummary(snapshot), [snapshot]);

  const filterTransactions = useCallback(
    (filters: TransactionFilters) => filterTransactionsList(snapshot.transactions, filters),
    [snapshot.transactions],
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
      hydrated,
      storageError,
      clearStorageError,
      summary,
      addTransaction,
      deleteTransaction,
      addLoan,
      registerLoanPayment,
      settleLoan,
      addSavingsGoal,
      contributeToGoal,
      deleteSavingsGoal,
      addCategory,
      deleteCategory,
      updateProfile,
      confirmPendingNotification,
      dismissPendingNotification,
      simulateIncomingNotification,
      exportAsJson,
      exportAsCsv,
      resetDemoData,
      createAccount,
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
      hydrated,
      storageError,
      clearStorageError,
      summary,
      addTransaction,
      deleteTransaction,
      addLoan,
      registerLoanPayment,
      settleLoan,
      addSavingsGoal,
      contributeToGoal,
      deleteSavingsGoal,
      addCategory,
      deleteCategory,
      updateProfile,
      confirmPendingNotification,
      dismissPendingNotification,
      simulateIncomingNotification,
      exportAsJson,
      exportAsCsv,
      resetDemoData,
      createAccount,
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
