import * as ExpoCrypto from 'expo-crypto';
import {
  assertSafeUserId,
  assertUserExists,
  DEFAULT_USER_ID,
  hasDatabaseTable,
  hasTableColumn,
  queryVisibleCategoriesForUser,
  type IQashDatabase,
} from '../../database';
import type { Category, TransactionType } from '../../types/models';
import type { ActionResult, CreateCategoryInput } from '../../types/services';

interface CategoryOwnerRow {
  id: string;
  nombre: string;
  tipo: TransactionType;
  icono: string;
  color: string;
  usuario_id?: string | null;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ICON_NAME_RE = /^[a-z0-9-]+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

function generateCategoryId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) {
    return `cat-${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `cat-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (typeof ExpoCrypto.randomUUID === 'function') {
    return `cat-${ExpoCrypto.randomUUID()}`;
  }
  throw new Error('No hay generador criptográfico disponible para crear categorías.');
}

export class CategoryService {
  constructor(private readonly db: IQashDatabase) {}

  async listCategories(usuarioId: string = DEFAULT_USER_ID): Promise<Category[]> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    let categories: Category[] = [];
    await this.db.withTransactionAsync(async () => {
      await assertUserExists(this.db, safeUserId);
      categories = await queryVisibleCategoriesForUser(this.db, safeUserId);
    });
    return categories;
  }

  async createCategory(
    input: CreateCategoryInput,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<Category> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Los datos de la categoría deben ser un objeto válido.');
    }
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    const cleanName =
      typeof input.nombre === 'string'
        ? input.nombre.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
        : '';
    if (!cleanName) {
      throw new Error('El nombre de la categoría no puede estar vacío.');
    }
    if (input.tipo !== 'ingreso' && input.tipo !== 'gasto') {
      throw new Error('El tipo de categoría debe ser ingreso o gasto.');
    }
    const cleanIcon =
      typeof input.icono === 'string' && ICON_NAME_RE.test(input.icono.trim())
        ? input.icono.trim()
        : input.tipo === 'gasto'
          ? 'pricetag-outline'
          : 'cash-outline';
    const cleanColor =
      typeof input.color === 'string' && HEX_COLOR_RE.test(input.color.trim())
        ? input.color.trim()
        : '#059669';

    const id = generateCategoryId();

    await this.db.withTransactionAsync(async () => {
      await assertUserExists(this.db, safeUserId);
      const hasCatUserId = await hasTableColumn(this.db, 'categorias', 'usuario_id');
      if (!hasCatUserId) {
        throw new Error('La base de datos requiere migración V3 para categorías por usuario.');
      }

      const visible = await queryVisibleCategoriesForUser(this.db, safeUserId);
      if (
        visible.some(
          (c) => c.tipo === input.tipo && c.nombre.trim().toLowerCase() === cleanName.toLowerCase(),
        )
      ) {
        throw new Error('Ya existe una categoría con ese nombre en tu cuenta.');
      }

      await this.db.runAsync(
        `INSERT INTO categorias (id, nombre, tipo, icono, color, es_default, usuario_id)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
        [id, cleanName, input.tipo, cleanIcon, cleanColor, safeUserId],
      );
    });

    return {
      id,
      nombre: cleanName,
      tipo: input.tipo,
      icono: cleanIcon,
      color: cleanColor,
    };
  }

  async deleteCategory(
    categoryId: string,
    usuarioId: string = DEFAULT_USER_ID,
  ): Promise<ActionResult> {
    const safeUserId = assertSafeUserId(usuarioId, 'usuario_id');
    const safeCatId = assertSafeUserId(categoryId, 'categoria_id');
    let result: ActionResult = { ok: false, error: 'Categoría no encontrada.' };

    await this.db.withTransactionAsync(async () => {
      await assertUserExists(this.db, safeUserId);
      const hasCatUserId = await hasTableColumn(this.db, 'categorias', 'usuario_id');
      const hasHidden = await hasDatabaseTable(this.db, 'categorias_ocultas_usuario');

      const row = await this.db.getFirstAsync<CategoryOwnerRow>(
        hasCatUserId
          ? 'SELECT id, nombre, tipo, icono, color, usuario_id FROM categorias WHERE id = ?'
          : 'SELECT id, nombre, tipo, icono, color FROM categorias WHERE id = ?',
        [safeCatId],
      );

      if (!row) {
        result = { ok: false, error: 'Categoría no encontrada.' };
        return;
      }

      if (hasCatUserId && row.usuario_id !== null && row.usuario_id !== undefined && row.usuario_id !== safeUserId) {
        result = { ok: false, error: 'No puedes eliminar categorías de otra cuenta.' };
        return;
      }

      const visibleForUser = await queryVisibleCategoriesForUser(this.db, safeUserId);
      if (!visibleForUser.some((c) => c.id === safeCatId)) {
        result = { ok: false, error: 'Categoría no encontrada en esta cuenta.' };
        return;
      }

      const sameTypeRemaining = visibleForUser.filter(
        (c) => c.tipo === row.tipo && c.id !== safeCatId,
      );
      if (sameTypeRemaining.length === 0) {
        result = {
          ok: false,
          error: `Debe quedar al menos una categoría de ${row.tipo}.`,
        };
        return;
      }

      const isCustomOwned = Boolean(hasCatUserId && row.usuario_id === safeUserId);
      if (!isCustomOwned && !hasHidden) {
        result = {
          ok: false,
          error: 'No se pudo ocultar la categoría por defecto sin esquema V3.',
        };
        return;
      }

      const fallbackId = sameTypeRemaining[0].id;
      await this.db.runAsync(
        'UPDATE transacciones SET categoria_id = ? WHERE usuario_id = ? AND categoria_id = ?',
        [fallbackId, safeUserId, safeCatId],
      );

      if (isCustomOwned) {
        await this.db.runAsync('DELETE FROM categorias WHERE id = ? AND usuario_id = ?', [
          safeCatId,
          safeUserId,
        ]);
      } else {
        await this.db.runAsync(
          'INSERT OR IGNORE INTO categorias_ocultas_usuario (usuario_id, categoria_id) VALUES (?, ?)',
          [safeUserId, safeCatId],
        );
      }

      result = { ok: true };
    });

    return result;
  }
}

export function createCategoryService(db: IQashDatabase): CategoryService {
  return new CategoryService(db);
}
