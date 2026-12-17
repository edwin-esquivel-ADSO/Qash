export type CurrencyCode = 'COP' | 'USD' | 'EUR';
export type ThemeMode = 'claro' | 'oscuro';
export type SavingsRuleMode = 'porcentaje' | 'fijo';
export type AccessMethod = 'pin' | 'password';
export type ExportPeriod = 'todo' | 'mes' | 'semana' | 'hoy';

export type TransactionType = 'ingreso' | 'gasto';
export type TransactionOrigin = 'manual' | 'notificacion';

export type LoanDirection = 'por_cobrar' | 'por_pagar';
export type LoanInterestMode = 'ninguno' | 'porcentaje' | 'fijo';
export type LoanStatus = 'pendiente' | 'abonado' | 'saldado';

export type BankNotificationSource = 'nequi' | 'daviplata' | 'bancolombia';

export interface UserProfile {
  id: string;
  nombre: string;
  email: string;
  moneda: CurrencyCode;
  tema?: ThemeMode;
  porcentaje_ahorro_default: number;
  modo_ahorro_default?: SavingsRuleMode;
  monto_ahorro_default?: number;
  pin_habilitado: boolean;
  /** @deprecated Solo compatibilidad temporal con snapshots antiguos. Nunca se persiste ni se exporta en texto plano. */
  pin_codigo?: string;
  auth_method?: AccessMethod;
  avatar_icono?: string;
  avatar_imagen_uri?: string;
  biometria_habilitada: boolean;
  notificaciones_habilitadas: boolean;
}

export interface Category {
  id: string;
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
}

export interface Transaction {
  id: string;
  usuario_id: string;
  categoria_id: string;
  monto: number;
  tipo: TransactionType;
  descripcion: string;
  ubicacion?: string;
  fecha_registro: string;
  origen: TransactionOrigin;
  /** Monto reservado a ahorro cuando es un ingreso con regla de distribucion */
  ahorro_asignado?: number;
}

export interface Loan {
  id: string;
  usuario_id: string;
  tipo: LoanDirection;
  contacto_nombre: string;
  monto_inicial: number;
  modo_interes: LoanInterestMode;
  tasa_o_valor_interes: number;
  total_a_pagar: number;
  saldo_pendiente: number;
  estado: LoanStatus;
  fecha_creacion: string;
  fecha_pactada?: string;
  observaciones?: string;
}

export interface LoanPayment {
  id: string;
  prestamo_id: string;
  monto_abonado: number;
  fecha_abono: string;
  nota?: string;
}

export interface SavingsGoal {
  id: string;
  usuario_id: string;
  titulo: string;
  monto_objetivo: number;
  monto_actual: number;
  fecha_limite?: string;
  icono: string;
  color: string;
}

export interface PendingNotificationItem {
  id: string;
  app_origen: BankNotificationSource;
  tipo: TransactionType;
  monto: number;
  comercio_o_contacto?: string;
  texto_original: string;
  fecha_detectada: string;
}

export interface AccountingSummary {
  saldo_disponible: number;
  saldo_ahorro: number;
  total_ingresos: number;
  total_gastos: number;
  total_por_cobrar: number;
  total_por_pagar: number;
}

export interface CategoryBreakdownItem {
  categoria: Category;
  total: number;
  porcentaje: number;
}

export interface QashSnapshot {
  profile: UserProfile;
  categories: Category[];
  transactions: Transaction[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  savingsGoals: SavingsGoal[];
  pendingNotifications: PendingNotificationItem[];
}

/** Alias de dominio en español alineados con el modelo ER de Qash (Módulo A1) */
export type Usuario = UserProfile;
export type Categoria = Category;
export type Transaccion = Transaction;
export type Prestamo = Loan;
export type Abono = LoanPayment;
export type MetaAhorro = SavingsGoal;
export type NotificacionPendiente = PendingNotificationItem;
export type ResumenContable = AccountingSummary;

export interface SchemaMigrationRecord {
  version: number;
  applied_at: string;
}

export interface LocalAccountSummary {
  id: string;
  nombre: string;
  email: string;
  moneda: CurrencyCode;
  tema: ThemeMode;
  pin_habilitado: boolean;
  auth_method?: AccessMethod;
  avatar_icono?: string;
  avatar_imagen_uri?: string;
  biometria_habilitada: boolean;
  created_at: string;
  last_active_at: string;
}
