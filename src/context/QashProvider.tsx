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
  filterTransactionsList,
  isValidSnapshot,
} from '../modules/shared/qashAccounting';
import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import type {
  Category,
  Loan,
  LoanPayment,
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
  CreateSavingsGoalInput,
  CreateTransactionInput,
  IQashContextValue,
  RegisterLoanPaymentInput,
  TransactionFilters,
} from '../types/services';
import { calculateLoanTotal, isValidYmdDate } from '../utils/formatters';
import {
  clearPinLockoutState,
  clearStoredPinHash,
  hasStoredPinHash,
  savePinHash,
} from '../utils/pinSecurity';

const STORAGE_KEY = '@qash_snapshot_v1';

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

function neutralizeCsvFormula(raw: string): string {
  if (/^[=+\-@\t\r]/.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

export const QashProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [snapshot, setSnapshot] = useState<QashSnapshot>(() => createInitialSeedSnapshot());
  const [hydrated, setHydrated] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  const clearStorageError = useCallback(() => {
    setStorageError(null);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw && active) {
          const parsed: unknown = JSON.parse(raw);
          if (isValidSnapshot(parsed)) {
            const legacyPin = parsed.profile.pin_codigo;
            let sanitized = sanitizeSnapshotForPersistence(parsed);

            if (legacyPin && parsed.profile.pin_habilitado) {
              const alreadyHashed = await hasStoredPinHash();
              if (!alreadyHashed && /^\d{4,6}$/.test(legacyPin.trim())) {
                await savePinHash(legacyPin.trim());
              }
            }
            if (legacyPin !== undefined) {
              await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
            }
            if (sanitized.profile.pin_habilitado) {
              const hasHash = await hasStoredPinHash();
              if (!hasHash) {
                sanitized = {
                  ...sanitized,
                  profile: { ...sanitized.profile, pin_habilitado: false },
                };
              }
            }
            if (active) {
              setSnapshot(sanitized);
            }
          }
        }
      } catch (error) {
        console.error('[QashProvider] Error hidratando datos locales:', error);
        if (active) {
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
  }, []);

  const persist = useCallback((updater: (prev: QashSnapshot) => QashSnapshot) => {
    setSnapshot((prev) => {
      const next = sanitizeSnapshotForPersistence(updater(prev));
      snapshotRef.current = next;
      writeQueueRef.current = writeQueueRef.current
        .then(async () => {
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        })
        .catch((error) => {
          console.error('[QashProvider] Error guardando en AsyncStorage:', error);
          setStorageError('No se pudo guardar localmente en el almacenamiento del dispositivo.');
        });
      return next;
    });
  }, []);

  const addTransaction = useCallback(
    (input: CreateTransactionInput): Transaction => {
      if (!Number.isFinite(input.monto) || Math.round(input.monto) <= 0) {
        throw new Error('El monto de la transacción debe ser un número finito mayor a 0.');
      }
      const monto = Math.round(input.monto);
      const rawAhorro = input.ahorro_asignado ?? 0;
      if (input.tipo === 'ingreso' && !Number.isFinite(rawAhorro)) {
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
        fecha_registro: input.fecha_registro ?? new Date().toISOString(),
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
      if (!Number.isFinite(input.monto_inicial) || Math.round(input.monto_inicial) <= 0) {
        throw new Error('El monto inicial del préstamo debe ser un número finito mayor a 0.');
      }
      const rateOrFixed = input.tasa_o_valor_interes ?? 0;
      if (!Number.isFinite(rateOrFixed) || rateOrFixed < 0) {
        throw new Error('La tasa o interés debe ser un número válido mayor o igual a 0.');
      }
      if (input.fecha_pactada?.trim() && !isValidYmdDate(input.fecha_pactada.trim())) {
        throw new Error('Fecha pactada inválida. Usa formato YYYY-MM-DD.');
      }

      const montoInicial = Math.round(input.monto_inicial);
      const normalizedInterest = input.modo_interes === 'ninguno' ? 0 : rateOrFixed;
      const total_a_pagar = calculateLoanTotal(montoInicial, input.modo_interes, normalizedInterest);

      const loan: Loan = {
        id: makeId('loan'),
        usuario_id: snapshotRef.current.profile.id,
        tipo: input.tipo,
        contacto_nombre: input.contacto_nombre.trim(),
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
      if (!Number.isFinite(amount) || amount <= 0) {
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
      if (!Number.isFinite(input.monto_objetivo) || Math.round(input.monto_objetivo) <= 0) {
        throw new Error('El monto objetivo de la meta debe ser un número finito mayor a 0.');
      }
      const initialVal = input.monto_actual ?? 0;
      if (!Number.isFinite(initialVal) || initialVal < 0) {
        throw new Error('El aporte inicial de la meta debe ser un número finito mayor o igual a 0.');
      }
      if (input.fecha_limite?.trim() && !isValidYmdDate(input.fecha_limite.trim())) {
        throw new Error('Fecha límite inválida. Usa formato YYYY-MM-DD.');
      }

      const goal: SavingsGoal = {
        id: makeId('goal'),
        usuario_id: snapshotRef.current.profile.id,
        titulo: input.titulo.trim(),
        monto_objetivo: Math.round(input.monto_objetivo),
        monto_actual: Math.round(initialVal),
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
      if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
        return { ok: false, error: 'Ingresa un monto válido mayor a 0.' };
      }

      const currentSummary = computeAccountingSummary(snapshotRef.current);
      if (safeAmount > currentSummary.saldo_disponible) {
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
      const category: Category = {
        id: makeId('cat'),
        nombre: input.nombre.trim(),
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
      const { pin_codigo: _ignoredPin, ...safePatch } = patch;
      persist((prev) => ({
        ...prev,
        profile: { ...prev.profile, ...safePatch },
      }));
    },
    [persist],
  );

  const confirmPendingNotification = useCallback(
    (notificationId: string, categoria_id: string, ubicacion?: string): Transaction | null => {
      const current = snapshotRef.current;
      const item = current.pendingNotifications.find((n) => n.id === notificationId);
      if (!item) return null;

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
          ahorroAsignado = Math.round(
            (item.monto * current.profile.porcentaje_ahorro_default) / 100,
          );
        }
      }

      const tx: Transaction = {
        id: makeId('tx'),
        usuario_id: current.profile.id,
        categoria_id,
        monto: item.monto,
        tipo: item.tipo,
        descripcion: `${item.app_origen.toUpperCase()}: ${item.comercio_o_contacto ?? 'Movimiento detectado'}`,
        ubicacion: ubicacion?.trim() || item.comercio_o_contacto,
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
      if (!Number.isFinite(item.monto) || item.monto <= 0) {
        throw new Error('El monto de la notificación simulada debe ser mayor a 0.');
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
      const neutralized = neutralizeCsvFormula(str);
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
    const fresh = sanitizeSnapshotForPersistence(createInitialSeedSnapshot());
    snapshotRef.current = fresh;
    setSnapshot(fresh);
    writeQueueRef.current = writeQueueRef.current
      .then(async () => {
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
        await clearStoredPinHash();
        await clearPinLockoutState();
      })
      .catch((error) => {
        console.error('[QashProvider] Error restaurando datos demo:', error);
        setStorageError('No se pudo restablecer el almacenamiento local.');
      });
  }, []);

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
      filterTransactions,
      getPaymentsForLoan,
    }),
    [
      snapshot,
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
