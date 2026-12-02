/**
 * Contratos mínimos de acceso a SQLite compatibles con `expo-sqlite` (`SQLiteDatabase`)
 * y con adaptadores en memoria para pruebas unitarias e integración.
 */
export type SQLiteBindValue = string | number | null | Uint8Array;
export type SQLiteBindParams = SQLiteBindValue[] | Record<string, SQLiteBindValue>;

export interface SQLiteRunResult {
  lastInsertRowId: number;
  changes: number;
}

export interface IQashDatabase {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params?: SQLiteBindParams): Promise<SQLiteRunResult>;
  getFirstAsync<T>(source: string, params?: SQLiteBindParams): Promise<T | null>;
  getAllAsync<T>(source: string, params?: SQLiteBindParams): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
}

export interface DatabaseInitResult {
  version: number;
  migrated: boolean;
}
