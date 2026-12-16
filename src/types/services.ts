import type {
  AccountingSummary,
  Category,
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
  pin?: string;
  seedDemo?: boolean;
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
  deleteTransaction: (id: string) => void;
  addLoan: (input: CreateLoanInput) => Loan;
  registerLoanPayment: (input: RegisterLoanPaymentInput) => ActionResult & { payment?: LoanPayment };
  settleLoan: (loanId: string, nota?: string) => void;
  addSavingsGoal: (input: CreateSavingsGoalInput) => SavingsGoal;
  contributeToGoal: (goalId: string, amount: number) => ActionResult;
  deleteSavingsGoal: (goalId: string) => void;
  addCategory: (input: CreateCategoryInput) => Category;
  deleteCategory: (categoryId: string) => ActionResult;
  updateProfile: (patch: Partial<UserProfile>) => void;
  confirmPendingNotification: (
    notificationId: string,
    categoria_id: string,
    ubicacion?: string,
  ) => Transaction | null;
  dismissPendingNotification: (notificationId: string) => void;
  simulateIncomingNotification: (
    item: Omit<PendingNotificationItem, 'id' | 'fecha_detectada'>,
  ) => PendingNotificationItem;
  exportAsJson: () => string;
  exportAsCsv: () => string;
  resetDemoData: () => void;
  createAccount: (input: CreateLocalAccountInput) => Promise<LocalAccountSummary>;
  switchAccount: (accountId: string) => Promise<ActionResult>;
  signOutAccount: () => Promise<void>;
  deleteAccount: (accountId: string, currentPin?: string) => Promise<ActionResult>;
}

export interface IQashContextValue extends QashSnapshot, IQashStoreActions {
  accounts: LocalAccountSummary[];
  activeAccountId: string | null;
  hydrated: boolean;
  storageError: string | null;
  clearStorageError: () => void;
  summary: AccountingSummary;
  filterTransactions: (filters: TransactionFilters) => Transaction[];
  getPaymentsForLoan: (loanId: string) => LoanPayment[];
}
