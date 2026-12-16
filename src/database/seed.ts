import type { Category, UserProfile } from '../types/models';
import type { IQashDatabase } from './types';

export const DEFAULT_USER_ID = 'user-1';

export const DEFAULT_USER_PROFILE: UserProfile = {
  id: DEFAULT_USER_ID,
  nombre: 'Usuario Qash',
  email: '',
  moneda: 'COP',
  tema: 'claro',
  porcentaje_ahorro_default: 20,
  modo_ahorro_default: 'porcentaje',
  monto_ahorro_default: 0,
  pin_habilitado: false,
  biometria_habilitada: false,
  notificaciones_habilitadas: true,
};

export const INITIAL_CATEGORIES: readonly Category[] = [
  { id: 'cat-food', nombre: 'Alimentación', tipo: 'gasto', icono: 'fast-food-outline', color: '#F97316' },
  { id: 'cat-transport', nombre: 'Transporte', tipo: 'gasto', icono: 'bus-outline', color: '#38BDF8' },
  { id: 'cat-services', nombre: 'Servicios', tipo: 'gasto', icono: 'flash-outline', color: '#FACC15' },
  { id: 'cat-leisure', nombre: 'Ocio', tipo: 'gasto', icono: 'game-controller-outline', color: '#EC4899' },
  { id: 'cat-health', nombre: 'Salud', tipo: 'gasto', icono: 'medkit-outline', color: '#EF4444' },
  { id: 'cat-study', nombre: 'Estudio', tipo: 'gasto', icono: 'school-outline', color: '#8B5CF6' },
  { id: 'cat-salary', nombre: 'Salario / Pago', tipo: 'ingreso', icono: 'wallet-outline', color: '#22C55E' },
  { id: 'cat-freelance', nombre: 'Trabajo Extra', tipo: 'ingreso', icono: 'briefcase-outline', color: '#10B981' },
];

/**
 * Inserta de forma idempotente el perfil base (moneda COP, sin PIN en claro)
 * y las categorías iniciales.
 */
export async function seedInitialData(db: IQashDatabase): Promise<void> {
  const nowIso = new Date().toISOString();
  const userCountRow = await db.getFirstAsync<{ total: number }>(
    'SELECT COUNT(*) AS total FROM usuarios',
  );

  // Solo siembra la cuenta base en instalaciones vacías; si fue eliminada intencionalmente
  // habiendo otras cuentas registradas, no debe resucitar sin autenticación.
  if ((userCountRow?.total ?? 0) === 0) {
    await db.runAsync(
      `INSERT OR IGNORE INTO usuarios (
        id, nombre, email, moneda, tema, porcentaje_ahorro_default,
        modo_ahorro_default, monto_ahorro_default,
        pin_habilitado, pin_hash, biometria_habilitada, notificaciones_habilitadas,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        DEFAULT_USER_PROFILE.id,
        DEFAULT_USER_PROFILE.nombre,
        DEFAULT_USER_PROFILE.email,
        DEFAULT_USER_PROFILE.moneda,
        DEFAULT_USER_PROFILE.tema ?? 'claro',
        DEFAULT_USER_PROFILE.porcentaje_ahorro_default,
        DEFAULT_USER_PROFILE.modo_ahorro_default ?? 'porcentaje',
        DEFAULT_USER_PROFILE.monto_ahorro_default ?? 0,
        DEFAULT_USER_PROFILE.pin_habilitado ? 1 : 0,
        null,
        DEFAULT_USER_PROFILE.biometria_habilitada ? 1 : 0,
        DEFAULT_USER_PROFILE.notificaciones_habilitadas ? 1 : 0,
        nowIso,
        nowIso,
      ],
    );
  }

  for (const cat of INITIAL_CATEGORIES) {
    await db.runAsync(
      `INSERT OR IGNORE INTO categorias (id, nombre, tipo, icono, color, es_default)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [cat.id, cat.nombre, cat.tipo, cat.icono, cat.color],
    );
  }
}
