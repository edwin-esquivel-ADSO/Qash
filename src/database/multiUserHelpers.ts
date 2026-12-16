import type { Category, TransactionType } from '../types/models';
import type { IQashDatabase } from './types';

interface PragmaTableInfoRow {
  name: string;
}

interface CategoryRow {
  id: string;
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
  usuario_id?: string | null;
}

const MAX_SAFE_ID_LENGTH = 128;
const SAFE_USER_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertSafeUserId(value: unknown, fieldName: string = 'usuario_id'): string {
  if (typeof value !== 'string') {
    throw new Error(`El campo ${fieldName} debe ser texto válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`El campo ${fieldName} es obligatorio.`);
  }
  if (trimmed.length > MAX_SAFE_ID_LENGTH) {
    throw new Error(`El campo ${fieldName} excede el máximo de ${MAX_SAFE_ID_LENGTH} caracteres.`);
  }
  if (RESERVED_PROTO_KEYS.has(trimmed.toLowerCase()) || !SAFE_USER_ID_RE.test(trimmed)) {
    throw new Error(`El campo ${fieldName} contiene un formato de identificador inválido.`);
  }
  return trimmed;
}

export async function hasTableColumn(
  db: IQashDatabase,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  const safeTable = tableName.replace(/[^a-zA-Z0-9_]/g, '');
  const cols = await db.getAllAsync<PragmaTableInfoRow>(`PRAGMA table_info(${safeTable})`);
  return cols.some((c) => c.name === columnName);
}

export async function hasDatabaseTable(db: IQashDatabase, tableName: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName],
  );
  return Boolean(row);
}

export async function assertUserExists(db: IQashDatabase, usuarioId: string): Promise<void> {
  const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
  const row = await db.getFirstAsync<{ id: string }>('SELECT id FROM usuarios WHERE id = ?', [
    safeUserId,
  ]);
  if (!row) {
    throw new Error('La cuenta de usuario indicada no existe.');
  }
}

export async function queryVisibleCategoriesForUser(
  db: IQashDatabase,
  usuarioId: string,
): Promise<Category[]> {
  const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
  const hasCatUserId = await hasTableColumn(db, 'categorias', 'usuario_id');
  const hasHiddenTable = await hasDatabaseTable(db, 'categorias_ocultas_usuario');

  if (!hasCatUserId) {
    return await db.getAllAsync<Category>(
      'SELECT id, nombre, tipo, icono, color FROM categorias ORDER BY es_default DESC, tipo ASC, nombre ASC',
    );
  }

  const sql = hasHiddenTable
    ? `SELECT c.id, c.nombre, c.tipo, c.icono, c.color
       FROM categorias c
       WHERE (c.usuario_id IS NULL OR c.usuario_id = ?)
         AND NOT EXISTS (
           SELECT 1 FROM categorias_ocultas_usuario h
           WHERE h.usuario_id = ? AND h.categoria_id = c.id
         )
       ORDER BY c.es_default DESC, c.tipo ASC, c.nombre ASC, c.rowid ASC`
    : `SELECT c.id, c.nombre, c.tipo, c.icono, c.color
       FROM categorias c
       WHERE (c.usuario_id IS NULL OR c.usuario_id = ?)
       ORDER BY c.es_default DESC, c.tipo ASC, c.nombre ASC, c.rowid ASC`;

  const params = hasHiddenTable ? [safeUserId, safeUserId] : [safeUserId];
  return await db.getAllAsync<Category>(sql, params);
}

export async function assertVisibleCategoryForUser(
  db: IQashDatabase,
  categoriaId: string,
  expectedType: TransactionType,
  usuarioId: string,
): Promise<{ id: string; tipo: TransactionType }> {
  const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
  const safeCatId = assertSafeUserId(categoriaId, 'categoria_id');
  const hasCatUserId = await hasTableColumn(db, 'categorias', 'usuario_id');
  const hasHiddenTable = await hasDatabaseTable(db, 'categorias_ocultas_usuario');

  const row = await db.getFirstAsync<CategoryRow>(
    hasCatUserId
      ? 'SELECT id, nombre, tipo, icono, color, usuario_id FROM categorias WHERE id = ?'
      : 'SELECT id, nombre, tipo, icono, color FROM categorias WHERE id = ?',
    [safeCatId],
  );
  if (!row) {
    throw new Error('La categoría indicada no existe.');
  }

  if (hasCatUserId && row.usuario_id !== null && row.usuario_id !== undefined && row.usuario_id !== safeUserId) {
    throw new Error('La categoría indicada no pertenece a la cuenta activa.');
  }

  if (hasHiddenTable) {
    const hidden = await db.getFirstAsync<{ categoria_id: string }>(
      'SELECT categoria_id FROM categorias_ocultas_usuario WHERE usuario_id = ? AND categoria_id = ?',
      [safeUserId, safeCatId],
    );
    if (hidden) {
      throw new Error('La categoría indicada fue eliminada para esta cuenta.');
    }
  }

  if (row.tipo !== expectedType) {
    throw new Error('La categoría no coincide con el tipo de movimiento.');
  }

  return { id: row.id, tipo: row.tipo };
}
