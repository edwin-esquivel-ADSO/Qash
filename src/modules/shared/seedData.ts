import type { Category, CurrencyCode, QashSnapshot, ThemeMode } from '../../types/models';
import { calculateLoanTotal } from '../../utils/formatters';

/**
 * Datos semilla temporales del adaptador local de Módulo B.
 * Cuando Módulo A (Jose) integre SQLite en src/database/, este archivo puede retirarse sin conflictos.
 */

export const DEFAULT_ACCOUNT_ID = 'user-1';

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'cat-food', nombre: 'Alimentación', tipo: 'gasto', icono: 'fast-food-outline', color: '#F97316' },
  { id: 'cat-transport', nombre: 'Transporte', tipo: 'gasto', icono: 'bus-outline', color: '#38BDF8' },
  { id: 'cat-services', nombre: 'Servicios', tipo: 'gasto', icono: 'flash-outline', color: '#FACC15' },
  { id: 'cat-leisure', nombre: 'Ocio', tipo: 'gasto', icono: 'game-controller-outline', color: '#EC4899' },
  { id: 'cat-health', nombre: 'Salud', tipo: 'gasto', icono: 'medkit-outline', color: '#EF4444' },
  { id: 'cat-study', nombre: 'Estudio', tipo: 'gasto', icono: 'school-outline', color: '#8B5CF6' },
  { id: 'cat-salary', nombre: 'Salario / Pago', tipo: 'ingreso', icono: 'wallet-outline', color: '#22C55E' },
  { id: 'cat-freelance', nombre: 'Trabajo Extra', tipo: 'ingreso', icono: 'briefcase-outline', color: '#10B981' },
];

export function createEmptySnapshotForAccount(params: {
  id: string;
  nombre: string;
  email: string;
  moneda?: CurrencyCode;
  tema?: ThemeMode;
  pin_habilitado?: boolean;
}): QashSnapshot {
  return {
    profile: {
      id: params.id,
      nombre: params.nombre,
      email: params.email,
      moneda: params.moneda ?? 'COP',
      tema: params.tema ?? 'claro',
      porcentaje_ahorro_default: 20,
      modo_ahorro_default: 'porcentaje',
      monto_ahorro_default: 0,
      pin_habilitado: Boolean(params.pin_habilitado),
      biometria_habilitada: false,
      notificaciones_habilitadas: true,
    },
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    transactions: [],
    loans: [],
    loanPayments: [],
    savingsGoals: [],
    pendingNotifications: [],
  };
}

export function createInitialSeedSnapshot(nowIso: string = new Date().toISOString()): QashSnapshot {
  const now = new Date(nowIso).getTime();
  const hoursAgo = (h: number) => new Date(now - h * 3600 * 1000).toISOString();

  return {
    profile: {
      id: 'user-1',
      nombre: 'Edwin Esquivel',
      email: 'edwin@qash.app',
      moneda: 'COP',
      tema: 'claro',
      porcentaje_ahorro_default: 20,
      modo_ahorro_default: 'porcentaje',
      monto_ahorro_default: 0,
      pin_habilitado: false,
      biometria_habilitada: false,
      notificaciones_habilitadas: true,
    },
    categories: DEFAULT_CATEGORIES,
    transactions: [
      {
        id: 'tx-seed-1',
        usuario_id: 'user-1',
        categoria_id: 'cat-salary',
        monto: 1800000,
        tipo: 'ingreso',
        descripcion: 'Pago quincenal / proyecto ADSO',
        ubicacion: 'Nequi',
        fecha_registro: hoursAgo(72),
        origen: 'manual',
        ahorro_asignado: 360000,
      },
      {
        id: 'tx-seed-2',
        usuario_id: 'user-1',
        categoria_id: 'cat-food',
        monto: 48500,
        tipo: 'gasto',
        descripcion: 'Mercado básico semanal',
        ubicacion: 'D1',
        fecha_registro: hoursAgo(40),
        origen: 'manual',
      },
      {
        id: 'tx-seed-3',
        usuario_id: 'user-1',
        categoria_id: 'cat-transport',
        monto: 18000,
        tipo: 'gasto',
        descripcion: 'Recarga transporte',
        ubicacion: 'SENA',
        fecha_registro: hoursAgo(20),
        origen: 'manual',
      },
      {
        id: 'tx-seed-4',
        usuario_id: 'user-1',
        categoria_id: 'cat-services',
        monto: 65000,
        tipo: 'gasto',
        descripcion: 'Plan móvil e internet',
        ubicacion: 'Daviplata',
        fecha_registro: hoursAgo(8),
        origen: 'notificacion',
      },
    ],
    loans: (() => {
      const firstTotal = calculateLoanTotal(100000, 'porcentaje', 10);
      const firstPaid = 50000;
      const secondTotal = calculateLoanTotal(40000, 'ninguno', 0);
      return [
        {
          id: 'loan-seed-1',
          usuario_id: 'user-1',
          tipo: 'por_cobrar',
          contacto_nombre: 'Carlos Mendoza',
          monto_inicial: 100000,
          modo_interes: 'porcentaje',
          tasa_o_valor_interes: 10,
          total_a_pagar: firstTotal,
          saldo_pendiente: firstTotal - firstPaid,
          estado: 'abonado',
          fecha_creacion: hoursAgo(96),
          fecha_pactada: '2026-12-15',
          observaciones: 'Préstamo con 10% de interés acordado',
        },
        {
          id: 'loan-seed-2',
          usuario_id: 'user-1',
          tipo: 'por_pagar',
          contacto_nombre: 'Laura Gómez',
          monto_inicial: 40000,
          modo_interes: 'ninguno',
          tasa_o_valor_interes: 0,
          total_a_pagar: secondTotal,
          saldo_pendiente: secondTotal,
          estado: 'pendiente',
          fecha_creacion: hoursAgo(30),
          fecha_pactada: '2026-12-10',
          observaciones: 'Almuerzo grupal',
        },
      ];
    })(),
    loanPayments: [
      {
        id: 'pay-seed-1',
        prestamo_id: 'loan-seed-1',
        monto_abonado: 50000,
        fecha_abono: hoursAgo(24),
        nota: 'Primer abono por Nequi',
      },
    ],
    savingsGoals: [
      {
        id: 'goal-seed-1',
        usuario_id: 'user-1',
        titulo: 'Fondo de emergencia',
        monto_objetivo: 1000000,
        monto_actual: 260000,
        fecha_limite: '2027-03-01',
        icono: 'shield-checkmark-outline',
        color: '#10B981',
      },
      {
        id: 'goal-seed-2',
        usuario_id: 'user-1',
        titulo: 'Equipo de desarrollo',
        monto_objetivo: 2500000,
        monto_actual: 100000,
        fecha_limite: '2027-06-30',
        icono: 'laptop-outline',
        color: '#38BDF8',
      },
    ],
    pendingNotifications: [
      {
        id: 'notif-seed-1',
        app_origen: 'nequi',
        tipo: 'gasto',
        monto: 15000,
        comercio_o_contacto: 'Cafetería SENA',
        texto_original: 'Nequi: Pagaste $15.000 en Cafetería SENA.',
        fecha_detectada: hoursAgo(1),
      },
    ],
  };
}
