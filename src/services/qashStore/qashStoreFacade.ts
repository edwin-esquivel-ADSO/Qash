import { Platform } from 'react-native';
import {
  assertSafeUserId,
  initializeDatabase,
  openQashDatabase,
  QASH_DB_NAME,
  type IQashDatabase,
} from '../../database';
import type {
  AccountingSummary,
  Category,
  CategoryBreakdownItem,
  Loan,
  LoanPayment,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  Transaction,
  TransactionType,
} from '../../types/models';
import type {
  ActionResult,
  CreateCategoryInput,
  CreateLoanInput,
  CreateSavingsGoalInput,
  CreateTransactionInput,
  ITransactionService,
  RegisterLoanPaymentInput,
  TransactionFilters,
  UpdateTransactionInput,
} from '../../types/services';
import {
  clearPinLockoutState,
  loadPinLockoutState,
  LOCKOUT_DURATIONS_MS,
  MAX_PIN_ATTEMPTS_BEFORE_LOCK,
  recordPinFailureAttempt,
  type PinLockoutState,
} from '../../utils/pinSecurity';
import {
  AccountingService,
  createAccountingService,
  type DetailedAccountingSummary,
  type LoanFilters,
  type RecordIncomeInput,
} from '../accounting';
import {
  AccountService,
  createAccountService,
  type CreateSqliteAccountInput,
  type LocalAccountRecord,
  type UpdateAccountProfilePatch,
} from '../accounts';
import { CategoryService, createCategoryService } from '../categories';
import {
  createLocalExportService,
  deliverLocalBackupFile,
  LocalExportService,
  type CsvExportScope,
  type LocalBackupDeliveryResult,
  type LocalBackupFormat,
  type LocalFileExporterDeps,
} from '../export';
import { notificationListenerBridge } from '../notifications';
import type { BankNotificationParseInput } from '../notifications/bankRegexParser';
import type { IQashNotificationBridge } from '../notifications/constants';
import {
  createPendingNotificationQueueService,
  PendingNotificationQueueService,
  type ConfirmNotificationResult,
  type IngestRawNotificationResult,
} from '../notifications/pendingNotificationQueue';
import { createTransactionService } from '../transactions';
import {
  createNotificationSessionController,
  NotificationSessionController,
  type NotificationSessionState,
} from './notificationSessionController';

export const MAX_ACCOUNT_PIN_ATTEMPTS = MAX_PIN_ATTEMPTS_BEFORE_LOCK;
export const ACCOUNT_PIN_LOCKOUT_MS = LOCKOUT_DURATIONS_MS[0];
export { LOCKOUT_DURATIONS_MS };

export interface QashStoreFacadeDeps {
  db: IQashDatabase;
  notificationBridge?: IQashNotificationBridge;
  nowMs?: () => number;
  fileExporterDeps?: LocalFileExporterDeps;
  onNotificationEnqueued?: (item: PendingNotificationItem, usuarioId: string) => void;
  onNotificationError?: (err: Error) => void;
}

export interface OpenQashStoreOptions {
  dbName?: string;
  notificationBridge?: IQashNotificationBridge;
  nowMs?: () => number;
  fileExporterDeps?: LocalFileExporterDeps;
  onNotificationEnqueued?: (item: PendingNotificationItem, usuarioId: string) => void;
  onNotificationError?: (err: Error) => void;
}

export interface SignInAccountResult {
  ok: boolean;
  requiresPin?: boolean;
  lockedUntil?: number;
  remainingAttempts?: number;
  profile?: LocalAccountRecord;
  error?: string;
}

export interface FullAccountSnapshot extends QashSnapshot {
  summary: AccountingSummary;
  detailedSummary: DetailedAccountingSummary;
}

function withTransactionMutex(baseDb: IQashDatabase): IQashDatabase {
  let txQueue: Promise<void> = Promise.resolve();
  return {
    execAsync: (source) => baseDb.execAsync(source),
    runAsync: (source, params) => baseDb.runAsync(source, params),
    getFirstAsync: (source, params) => baseDb.getFirstAsync(source, params),
    getAllAsync: (source, params) => baseDb.getAllAsync(source, params),
    withTransactionAsync: (task) => {
      const next = txQueue.then(() => baseDb.withTransactionAsync(task));
      txQueue = next.catch(() => {});
      return next;
    },
    closeAsync: () => baseDb.closeAsync(),
  };
}

/**
 * Comprueba de forma segura si el entorno actual soporta persistencia SQLite nativa.
 * En Web sin backend SQLite configurado los llamadores deben activar el respaldo seguro.
 */
export function isSqliteStorageAvailable(platformOs: string = Platform.OS): boolean {
  return platformOs !== 'web';
}

/**
 * Fachada unificada multiusuario sobre SQLite (`database + accounts + categories + transactions +
 * accounting + notifications + export`) con serialización de sesión, rate-limiting de PIN
 * y listener nativo fail-closed.
 */
export class QashStoreFacade {
  readonly db: IQashDatabase;
  readonly accounts: AccountService;
  readonly categories: CategoryService;
  readonly transactions: ITransactionService;
  readonly accounting: AccountingService;
  readonly notifications: PendingNotificationQueueService;
  readonly exportService: LocalExportService;
  readonly sessionController: NotificationSessionController;
  private readonly nowMs: () => number;
  private readonly fileExporterDeps?: LocalFileExporterDeps;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private sessionOpQueue: Promise<void> = Promise.resolve();

  constructor(deps: QashStoreFacadeDeps) {
    const serializedDb = withTransactionMutex(deps.db);
    this.db = serializedDb;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.accounts = createAccountService(serializedDb);
    this.categories = createCategoryService(serializedDb);
    this.transactions = createTransactionService(serializedDb);
    this.accounting = createAccountingService(serializedDb);
    this.notifications = createPendingNotificationQueueService(serializedDb);
    this.exportService = createLocalExportService(serializedDb);
    this.fileExporterDeps = deps.fileExporterDeps;
    this.sessionController = createNotificationSessionController({
      bridge: deps.notificationBridge ?? notificationListenerBridge,
      queue: this.notifications,
      nowMs: this.nowMs,
      onItemEnqueued: deps.onNotificationEnqueued,
      onError: deps.onNotificationError,
    });
  }

  private runSessionOp<T>(task: () => Promise<T>): Promise<T> {
    const next = this.sessionOpQueue.then(task);
    this.sessionOpQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (!this.initPromise) {
      this.initPromise = initializeDatabase(this.db)
        .then(() => {
          this.initialized = true;
        })
        .catch((err) => {
          this.initPromise = null;
          throw err;
        });
    }
    await this.initPromise;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  getSessionState(): NotificationSessionState {
    return this.sessionController.getState();
  }

  async flushNotificationSession(): Promise<void> {
    await this.sessionController.flushPendingTasks();
  }

  private requireUnlockedUserId(): string {
    const state = this.sessionController.getState();
    if (!state.activeUsuarioId || !state.isSessionUnlocked) {
      throw new Error('Debes iniciar y desbloquear una cuenta activa antes de operar.');
    }
    return state.activeUsuarioId;
  }

  private assertStillUnlockedForUser(expectedUsuarioId: string, contextMsg: string): void {
    const state = this.sessionController.getState();
    if (!state.isSessionUnlocked || state.activeUsuarioId !== expectedUsuarioId) {
      throw new Error(contextMsg);
    }
  }

  async getAccountPinLockoutState(usuarioId: string): Promise<PinLockoutState> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    return await loadPinLockoutState(safeUserId, this.nowMs);
  }

  private async recordFailedPinAttempt(usuarioId: string): Promise<PinLockoutState> {
    const res = await recordPinFailureAttempt(usuarioId, this.nowMs);
    return { failedAttempts: res.failedAttempts, lockedUntil: res.lockedUntil };
  }

  private async clearPinLockout(usuarioId: string): Promise<void> {
    await clearPinLockoutState(usuarioId);
  }

  private async verifyAccountPinWithRateLimit(
    usuarioId: string,
    pin: string,
  ): Promise<{ ok: boolean; lockedUntil?: number; remainingAttempts?: number; error?: string }> {
    const now = this.nowMs();
    const lockState = await this.getAccountPinLockoutState(usuarioId);
    if (lockState.lockedUntil > now) {
      const waitSec = Math.max(1, Math.ceil((lockState.lockedUntil - now) / 1000));
      return {
        ok: false,
        lockedUntil: lockState.lockedUntil,
        remainingAttempts: 0,
        error: `Demasiados intentos fallidos de acceso. Intenta de nuevo en ${waitSec}s.`,
      };
    }

    const valid = await this.accounts.verifyAccountPin(usuarioId, pin);
    if (valid) {
      await this.clearPinLockout(usuarioId);
      return { ok: true, remainingAttempts: MAX_ACCOUNT_PIN_ATTEMPTS };
    }

    const updated = await recordPinFailureAttempt(usuarioId, this.nowMs);
    if (updated.lockedUntil > now) {
      const waitSec = Math.max(1, updated.lockDurationSeconds);
      return {
        ok: false,
        lockedUntil: updated.lockedUntil,
        remainingAttempts: 0,
        error: `Demasiados intentos fallidos de acceso. Cuenta bloqueada por ${waitSec}s.`,
      };
    }

    return {
      ok: false,
      remainingAttempts: Math.max(0, MAX_ACCOUNT_PIN_ATTEMPTS - updated.failedAttempts),
      error: 'PIN o contraseña incorrecta para esta cuenta.',
    };
  }

  async listAccounts(): Promise<LocalAccountRecord[]> {
    await this.ensureInitialized();
    return await this.accounts.listAccounts();
  }

  async createAccountAndSignIn(input: CreateSqliteAccountInput): Promise<LocalAccountRecord> {
    return await this.runSessionOp(async () => {
      await this.ensureInitialized();
      await this.sessionController.deactivateSession();
      const created = await this.accounts.createAccount(input);
      await this.sessionController.activateSession({
        usuarioId: created.id,
        unlocked: true,
        notificationsEnabled: created.notificaciones_habilitadas,
      });
      return created;
    });
  }

  async signIn(usuarioId: string, pin?: string): Promise<SignInAccountResult> {
    return await this.runSessionOp(async () => {
      await this.ensureInitialized();
      const prev = this.sessionController.getState();
      if (prev.activeUsuarioId && prev.activeUsuarioId !== usuarioId) {
        await this.sessionController.deactivateSession();
      }

      const account = await this.accounts.getAccountById(usuarioId);
      if (!account) {
        await this.sessionController.deactivateSession();
        return { ok: false, error: 'La cuenta seleccionada no existe.' };
      }

      if (account.pin_habilitado) {
        const now = this.nowMs();
        const currentLock = await this.getAccountPinLockoutState(account.id);
        if (currentLock.lockedUntil > now) {
          await this.sessionController.lockSession();
          const waitSec = Math.max(1, Math.ceil((currentLock.lockedUntil - now) / 1000));
          return {
            ok: false,
            requiresPin: true,
            lockedUntil: currentLock.lockedUntil,
            remainingAttempts: 0,
            error: `Demasiados intentos fallidos de PIN. Intenta de nuevo en ${waitSec}s.`,
          };
        }

        if (pin === undefined) {
          await this.sessionController.lockSession();
          return {
            ok: false,
            requiresPin: true,
            remainingAttempts: Math.max(
              0,
              MAX_ACCOUNT_PIN_ATTEMPTS -
                (currentLock.lockedUntil > 0 && now >= currentLock.lockedUntil
                  ? 0
                  : currentLock.failedAttempts),
            ),
            error: 'Ingresa tu PIN para acceder a esta cuenta.',
          };
        }

        if (typeof pin !== 'string' || !pin.trim()) {
          const failed = await this.recordFailedPinAttempt(account.id);
          await this.sessionController.lockSession();
          return {
            ok: false,
            requiresPin: true,
            lockedUntil: failed.lockedUntil || undefined,
            remainingAttempts: Math.max(0, MAX_ACCOUNT_PIN_ATTEMPTS - failed.failedAttempts),
            error: 'Ingresa tu PIN válido para acceder a esta cuenta.',
          };
        }

        const authRes = await this.verifyAccountPinWithRateLimit(account.id, pin);
        if (!authRes.ok) {
          await this.sessionController.lockSession();
          return {
            ok: false,
            requiresPin: true,
            lockedUntil: authRes.lockedUntil,
            remainingAttempts: authRes.remainingAttempts,
            error: authRes.error,
          };
        }
      }

      await this.sessionController.activateSession({
        usuarioId: account.id,
        unlocked: true,
        notificationsEnabled: account.notificaciones_habilitadas,
      });
      return { ok: true, profile: account };
    });
  }

  async lockSession(): Promise<void> {
    await this.runSessionOp(async () => {
      await this.sessionController.lockSession();
    });
  }

  async unlockSession(pin: string): Promise<boolean> {
    return await this.runSessionOp(async () => {
      await this.ensureInitialized();
      const state = this.sessionController.getState();
      if (!state.activeUsuarioId) {
        return false;
      }
      const account = await this.accounts.getAccountById(state.activeUsuarioId);
      if (!account) {
        await this.sessionController.deactivateSession();
        return false;
      }
      if (account.pin_habilitado) {
        const authRes = await this.verifyAccountPinWithRateLimit(account.id, pin);
        if (!authRes.ok) {
          return false;
        }
      }
      await this.sessionController.activateSession({
        usuarioId: account.id,
        unlocked: true,
        notificationsEnabled: account.notificaciones_habilitadas,
      });
      return true;
    });
  }

  async signOut(): Promise<void> {
    await this.runSessionOp(async () => {
      await this.sessionController.deactivateSession();
    });
  }

  async deleteAccount(usuarioId: string, currentPin?: string): Promise<boolean> {
    return await this.runSessionOp(async () => {
      await this.ensureInitialized();
      const target = await this.accounts.getAccountById(usuarioId);
      if (!target) {
        return false;
      }
      if (target.pin_habilitado) {
        const authRes = await this.verifyAccountPinWithRateLimit(usuarioId, currentPin ?? '');
        if (!authRes.ok) {
          throw new Error(
            authRes.error ?? 'Debes verificar el PIN actual para eliminar una cuenta protegida.',
          );
        }
      }
      const state = this.sessionController.getState();
      if (state.activeUsuarioId === usuarioId) {
        await this.sessionController.deactivateSession();
      }
      const deleted = await this.accounts.deleteAccount(usuarioId, currentPin);
      if (deleted) {
        await this.clearPinLockout(usuarioId);
      }
      return deleted;
    });
  }

  async updateProfile(patch: UpdateAccountProfilePatch): Promise<LocalAccountRecord> {
    return await this.runSessionOp(async () => {
      const usuarioId = this.requireUnlockedUserId();
      const updated = await this.accounts.updateProfile(usuarioId, patch);
      await this.sessionController.refreshNotificationsIfActive(
        usuarioId,
        updated.notificaciones_habilitadas,
      );
      return updated;
    });
  }

  async enablePin(newPin: string, currentPin?: string): Promise<LocalAccountRecord> {
    return await this.runSessionOp(async () => {
      const usuarioId = this.requireUnlockedUserId();
      return await this.accounts.enableAccountPin(usuarioId, newPin, currentPin);
    });
  }

  async disablePin(currentPin: string): Promise<LocalAccountRecord> {
    return await this.runSessionOp(async () => {
      const usuarioId = this.requireUnlockedUserId();
      return await this.accounts.disableAccountPin(usuarioId, currentPin);
    });
  }

  async setBiometrics(enabled: boolean, currentPin: string): Promise<LocalAccountRecord> {
    return await this.runSessionOp(async () => {
      const usuarioId = this.requireUnlockedUserId();
      return await this.accounts.setAccountBiometrics(usuarioId, enabled, currentPin);
    });
  }

  async loadSnapshot(): Promise<FullAccountSnapshot> {
    const usuarioId = this.requireUnlockedUserId();
    const profile = await this.accounts.getAccountById(usuarioId);
    if (!profile) {
      await this.sessionController.deactivateSession();
      throw new Error('La cuenta activa ya no existe.');
    }

    const categories = await this.categories.listCategories(usuarioId);
    const transactions = await this.transactions.list({ usuario_id: usuarioId });
    const loans = await this.accounting.listLoans({ usuario_id: usuarioId });
    const savingsGoals = await this.accounting.listSavingsGoals(usuarioId);
    const pendingNotifications = await this.notifications.listPending(undefined, usuarioId);
    const detailedSummary = await this.accounting.getDetailedSummary(usuarioId);

    const loanPayments: LoanPayment[] = [];
    for (const loan of loans) {
      const payments = await this.accounting.listPaymentsForLoan(loan.id, usuarioId);
      loanPayments.push(...payments);
    }

    this.assertStillUnlockedForUser(
      usuarioId,
      'La sesión cambió o fue bloqueada durante la carga de datos.',
    );

    const summary: AccountingSummary = {
      saldo_disponible: detailedSummary.saldo_disponible,
      saldo_ahorro: detailedSummary.saldo_ahorro,
      total_ingresos: detailedSummary.total_ingresos,
      total_gastos: detailedSummary.total_gastos,
      total_por_cobrar: detailedSummary.total_por_cobrar,
      total_por_pagar: detailedSummary.total_por_pagar,
    };

    return {
      profile,
      categories,
      transactions,
      loans,
      loanPayments,
      savingsGoals,
      pendingNotifications,
      summary,
      detailedSummary,
    };
  }

  async listCategories(): Promise<Category[]> {
    return await this.categories.listCategories(this.requireUnlockedUserId());
  }

  async createCategory(input: CreateCategoryInput): Promise<Category> {
    return await this.categories.createCategory(input, this.requireUnlockedUserId());
  }

  async deleteCategory(categoryId: string): Promise<ActionResult> {
    return await this.categories.deleteCategory(categoryId, this.requireUnlockedUserId());
  }

  async addTransaction(input: CreateTransactionInput): Promise<Transaction> {
    return await this.transactions.create(input, this.requireUnlockedUserId());
  }

  async recordIncomeWithSavings(
    input: RecordIncomeInput,
  ): Promise<{ transaction: Transaction; summary: AccountingSummary }> {
    const res = await this.accounting.recordIncomeWithSavings(input, this.requireUnlockedUserId());
    return { transaction: res.transaction, summary: res.summary };
  }

  async updateTransaction(
    id: string,
    patch: UpdateTransactionInput,
  ): Promise<Transaction | null> {
    return await this.transactions.update(id, patch, this.requireUnlockedUserId());
  }

  async deleteTransaction(id: string): Promise<boolean> {
    return await this.transactions.remove(id, this.requireUnlockedUserId());
  }

  async listTransactions(filters: TransactionFilters = {}): Promise<Transaction[]> {
    return await this.transactions.list({
      ...filters,
      usuario_id: this.requireUnlockedUserId(),
    });
  }

  async getExpenseCategoryBreakdown(range?: {
    desde?: string;
    hasta?: string;
  }): Promise<CategoryBreakdownItem[]> {
    return await this.accounting.getExpenseCategoryBreakdown(this.requireUnlockedUserId(), range);
  }

  async getSummary(): Promise<AccountingSummary> {
    return await this.accounting.getSummary(this.requireUnlockedUserId());
  }

  async addLoan(input: CreateLoanInput): Promise<Loan> {
    return await this.accounting.createLoan(input, this.requireUnlockedUserId());
  }

  async listLoans(filters: Omit<LoanFilters, 'usuario_id'> = {}): Promise<Loan[]> {
    return await this.accounting.listLoans({
      ...filters,
      usuario_id: this.requireUnlockedUserId(),
    });
  }

  async getPaymentsForLoan(loanId: string): Promise<LoanPayment[]> {
    return await this.accounting.listPaymentsForLoan(loanId, this.requireUnlockedUserId());
  }

  async registerLoanPayment(
    input: RegisterLoanPaymentInput,
  ): Promise<ActionResult & { payment?: LoanPayment; loan?: Loan; summary?: AccountingSummary }> {
    try {
      const res = await this.accounting.registerLoanPayment(input, this.requireUnlockedUserId());
      return {
        ok: true,
        payment: res.payment,
        loan: res.loan,
        summary: res.summary,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo registrar el abono.',
      };
    }
  }

  async settleLoan(loanId: string, nota?: string): Promise<Loan> {
    const res = await this.accounting.settleLoan(loanId, nota, this.requireUnlockedUserId());
    return res.loan;
  }

  async addSavingsGoal(input: CreateSavingsGoalInput): Promise<SavingsGoal> {
    return await this.accounting.createSavingsGoal(input, this.requireUnlockedUserId());
  }

  async listSavingsGoals(): Promise<SavingsGoal[]> {
    return await this.accounting.listSavingsGoals(this.requireUnlockedUserId());
  }

  async contributeToGoal(
    goalId: string,
    amount: number,
  ): Promise<ActionResult & { goal?: SavingsGoal; summary?: AccountingSummary }> {
    try {
      const res = await this.accounting.contributeToGoal(
        goalId,
        amount,
        this.requireUnlockedUserId(),
      );
      return {
        ok: true,
        goal: res.goal,
        summary: res.summary,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo abonar a la meta.',
      };
    }
  }

  async deleteSavingsGoal(goalId: string): Promise<boolean> {
    return await this.accounting.deleteSavingsGoal(goalId, this.requireUnlockedUserId());
  }

  async listPendingNotifications(limit?: number): Promise<PendingNotificationItem[]> {
    return await this.notifications.listPending(limit, this.requireUnlockedUserId());
  }

  async ingestRawNotification(
    rawEvent: BankNotificationParseInput,
  ): Promise<IngestRawNotificationResult> {
    return await this.notifications.ingestRawEvent(rawEvent, this.requireUnlockedUserId());
  }

  async confirmPendingNotification(
    notificationId: string,
    categoriaId: string,
    ubicacion?: string,
    descripcion?: string,
  ): Promise<ConfirmNotificationResult> {
    return await this.notifications.confirmNotification({
      notificationId,
      categoria_id: categoriaId,
      usuario_id: this.requireUnlockedUserId(),
      ubicacion,
      descripcion,
    });
  }

  async dismissPendingNotification(notificationId: string): Promise<boolean> {
    return await this.notifications.dismissNotification(
      notificationId,
      this.requireUnlockedUserId(),
    );
  }

  async exportAsJson(): Promise<string> {
    const usuarioId = this.requireUnlockedUserId();
    const json = await this.exportService.exportDatabaseToJson({ usuarioId });
    this.assertStillUnlockedForUser(
      usuarioId,
      'La sesión fue bloqueada antes de entregar el respaldo JSON.',
    );
    return json;
  }

  async exportAsCsv(scope: CsvExportScope = 'ledger'): Promise<string> {
    const usuarioId = this.requireUnlockedUserId();
    const csv = await this.exportService.exportDatabaseToCsv({ usuarioId, csvScope: scope });
    this.assertStillUnlockedForUser(
      usuarioId,
      'La sesión fue bloqueada antes de entregar el respaldo CSV.',
    );
    return csv;
  }

  async deliverLocalBackup(
    format: LocalBackupFormat,
    csvScope: CsvExportScope = 'ledger',
    fileName?: string,
  ): Promise<LocalBackupDeliveryResult> {
    const usuarioId = this.requireUnlockedUserId();
    const content =
      format === 'csv'
        ? await this.exportService.exportDatabaseToCsv({ usuarioId, csvScope })
        : await this.exportService.exportDatabaseToJson({ usuarioId });

    this.assertStillUnlockedForUser(
      usuarioId,
      'La sesión cambió o fue bloqueada antes de escribir el archivo de respaldo.',
    );

    return await deliverLocalBackupFile({ format, content, fileName }, this.fileExporterDeps);
  }

  async dispose(): Promise<void> {
    await this.runSessionOp(async () => {
      await this.sessionController.deactivateSession();
    });
  }
}

export function createQashStoreFacade(deps: QashStoreFacadeDeps): QashStoreFacade {
  return new QashStoreFacade(deps);
}

export async function openQashStoreFacade(
  options: OpenQashStoreOptions = {},
): Promise<QashStoreFacade> {
  if (!isSqliteStorageAvailable()) {
    throw new Error('SQLite nativo no está disponible en Web; usa almacenamiento de respaldo.');
  }
  const db = await openQashDatabase(options.dbName ?? QASH_DB_NAME);
  const store = createQashStoreFacade({
    db,
    notificationBridge: options.notificationBridge,
    nowMs: options.nowMs,
    fileExporterDeps: options.fileExporterDeps,
    onNotificationEnqueued: options.onNotificationEnqueued,
    onNotificationError: options.onNotificationError,
  });
  await store.initialize();
  return store;
}

export type DefaultCategoryType = TransactionType;
