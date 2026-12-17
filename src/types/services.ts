import type {
  AccessMethod,
  AccountingSummary,
  Category,
  ExportPeriod,
  Loan,
  LoanDirection,
  LoanInterestMode,
  LoanPayment,
  LocalAccountSummary,
  PendingNotificationItem,
  QashSnapshot,
  SavingsGoal,
  ThemeMode,
  CurrencyCode,
  Transaction,
  TransactionOrigin,
  TransactionType,
  UserProfile,
} from './models';

export interface CreateTransactionInput {
  categoria_id: string;
  monto: number;
  tipo: TransactionType;
  descripcion: string;
  ubicacion?: string;
  fecha_registro?: string;
  origen?: TransactionOrigin;
  /** Monto exacto en la moneda base (0 <= ahorro_asignado <= monto) destinado a ahorro si tipo === 'ingreso' */
  ahorro_asignado?: number;
}

export interface CreateLoanInput {
  tipo: LoanDirection;
  contacto_nombre: string;
  monto_inicial: number;
  modo_interes: LoanInterestMode;
  tasa_o_valor_interes?: number;
  fecha_pactada?: string;
  observaciones?: string;
}

export interface RegisterLoanPaymentInput {
  prestamo_id: string;
  monto_abonado: number;
  nota?: string;
  fecha_abono?: string;
}

export interface CreateSavingsGoalInput {
  titulo: string;
  monto_objetivo: number;
  monto_actual?: number;
  fecha_limite?: string;
  icono?: string;
  color?: string;
}

export interface CreateCategoryInput {
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
}

export interface CreateLocalAccountInput {
  nombre: string;
  email: string;
  moneda?: CurrencyCode;
  tema?: ThemeMode;
  authMethod?: AccessMethod;
  secret?: string;
  pin?: string;
  seedDemo?: boolean;
  deferSignIn?: boolean;
}

export interface CreateAccountResult extends LocalAccountSummary {
  recoveryKey?: string;
}

export interface TransactionFilters {
  query?: string;
  tipo?: TransactionType | 'todos';
  categoria_id?: string;
  desde?: string;
  hasta?: string;
}

export interface TransactionQueryOptions extends TransactionFilters {
  usuario_id?: string;
  origen?: TransactionOrigin | 'todos';
  limit?: number;
  offset?: number;
}

export interface UpdateTransactionInput {
  categoria_id?: string;
  monto?: number;
  tipo?: TransactionType;
  descripcion?: string;
  ubicacion?: string | null;
  fecha_registro?: string;
  origen?: TransactionOrigin;
  ahorro_asignado?: number | null;
}

export interface TransactionTotals {
  totalIngresos: number;
  totalGastos: number;
  balanceNeto: number;
  totalAhorroAsignado: number;
  count: number;
}

export interface ITransactionService {
  create(input: CreateTransactionInput, usuarioId?: string): Promise<Transaction>;
  getById(id: string, usuarioId?: string): Promise<Transaction | null>;
  list(options?: TransactionQueryOptions): Promise<Transaction[]>;
  update(
    id: string,
    patch: UpdateTransactionInput,
    usuarioId?: string,
  ): Promise<Transaction | null>;
  remove(id: string, usuarioId?: string): Promise<boolean>;
  getTotals(options?: TransactionQueryOptions): Promise<TransactionTotals>;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export interface IQashStoreActions {
  addTransaction: (input: CreateTransactionInput) => Transaction;
  updateTransaction: (id: string, patch: UpdateTransactionInput) => Transaction | null;
  deleteTransaction: (id: string) => void;
  addLoan: (input: CreateLoanInput) => Loan;
  registerLoanPayment: (input: RegisterLoanPaymentInput) => ActionResult & { payment?: LoanPayment };
  settleLoan: (loanId: string, nota?: string) => void;
  deleteLoan: (loanId: string) => ActionResult;
  addSavingsGoal: (input: CreateSavingsGoalInput) => SavingsGoal;
  contributeToGoal: (
    goalId: string,
    amount: number,
    source?: 'auto' | 'reserve',
  ) => ActionResult;
  deleteSavingsGoal: (goalId: string) => void;
  addCategory: (input: CreateCategoryInput) => Category;
  updateCategory: (
    categoryId: string,
    patch: Partial<Pick<CreateCategoryInput, 'nombre' | 'color'>>,
  ) => ActionResult;
  deleteCategory: (categoryId: string) => ActionResult;
  updateProfile: (patch: Partial<UserProfile>) => void;
  setThemeMode: (mode: ThemeMode) => void;
  configureLocalSecurity: (params: {
    enable: boolean;
    method: AccessMethod;
    newSecret?: string;
    currentSecret?: string;
  }) => Promise<ActionResult>;
  setBiometricPreference: (enabled: boolean) => ActionResult;
  confirmPendingNotification: (
    notificationId: string,
    categoria_id: string,
    ubicacion?: string,
  ) => Transaction | null;
  dismissPendingNotification: (notificationId: string) => void;
  simulateIncomingNotification: (
    item: Omit<PendingNotificationItem, 'id' | 'fecha_detectada'>,
  ) => PendingNotificationItem;
  exportAsJson: (period?: ExportPeriod) => string;
  exportAsCsv: (period?: ExportPeriod) => string;
  exportAsPdf: (period?: ExportPeriod) => {
    bytes: Uint8Array;
    filename: string;
    summaryText: string;
    totalRecords: number;
  };
  resetDemoData: () => void;
  enterDemoMode: () => Promise<void>;
  createAccount: (input: CreateLocalAccountInput) => Promise<
    CreateAccountResult & { onboardingToken?: string }
  >;
  completeOnboardingSession: (accountId: string, onboardingToken: string) => Promise<ActionResult>;
  loginWithCredentials: (email: string, secret: string) => Promise<ActionResult>;
  recoverAccessWithEmail: (params: {
    email: string;
    recoveryKey: string;
    newSecret: string;
    authMethod: AccessMethod;
  }) => Promise<ActionResult & { recoveryKey?: string }>;
  regenerateRecoveryKey: (
    currentSecret?: string,
  ) => Promise<ActionResult & { recoveryKey?: string }>;
  changeAccountEmail: (newEmail: string, currentSecret?: string) => Promise<ActionResult>;
  switchAccount: (accountId: string, secret?: string) => Promise<ActionResult>;
  signOutAccount: () => Promise<void>;
  deleteAccount: (accountId: string, currentPin?: string) => Promise<ActionResult>;
}

export interface IQashContextValue extends QashSnapshot, IQashStoreActions {
  accounts: LocalAccountSummary[];
  activeAccountId: string | null;
  sessionUnlockedAccountId: string | null;
  markSessionLocked: () => void;
  markSessionUnlocked: (accountId: string) => void;
  hydrated: boolean;
  storageError: string | null;
  clearStorageError: () => void;
  summary: AccountingSummary;
  filterTransactions: (filters: TransactionFilters) => Transaction[];
  getPaymentsForLoan: (loanId: string) => LoanPayment[];
}
