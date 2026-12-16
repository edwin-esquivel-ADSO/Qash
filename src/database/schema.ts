export const SCHEMA_VERSION = 3;

export const PRAGMA_STATEMENTS = [
  'PRAGMA foreign_keys = ON;',
  'PRAGMA journal_mode = WAL;',
  'PRAGMA busy_timeout = 5000;',
] as const;

export const MIGRATION_V1_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS usuarios (
    id TEXT PRIMARY KEY,
    nombre TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    moneda TEXT NOT NULL DEFAULT 'COP' CHECK (moneda IN ('COP', 'USD', 'EUR')),
    tema TEXT NOT NULL DEFAULT 'claro' CHECK (tema IN ('claro', 'oscuro')),
    porcentaje_ahorro_default INTEGER NOT NULL DEFAULT 20 CHECK (porcentaje_ahorro_default BETWEEN 0 AND 100),
    pin_habilitado INTEGER NOT NULL DEFAULT 0 CHECK (pin_habilitado IN (0, 1)),
    pin_hash TEXT,
    biometria_habilitada INTEGER NOT NULL DEFAULT 0 CHECK (biometria_habilitada IN (0, 1)),
    notificaciones_habilitadas INTEGER NOT NULL DEFAULT 1 CHECK (notificaciones_habilitadas IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS categorias (
    id TEXT PRIMARY KEY,
    nombre TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
    icono TEXT NOT NULL,
    color TEXT NOT NULL,
    es_default INTEGER NOT NULL DEFAULT 0 CHECK (es_default IN (0, 1))
  );`,
  `CREATE TABLE IF NOT EXISTS transacciones (
    id TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL,
    categoria_id TEXT NOT NULL,
    monto INTEGER NOT NULL CHECK (monto > 0),
    tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
    descripcion TEXT NOT NULL,
    ubicacion TEXT,
    fecha_registro TEXT NOT NULL,
    origen TEXT NOT NULL DEFAULT 'manual' CHECK (origen IN ('manual', 'notificacion')),
    ahorro_asignado INTEGER CHECK (
      ahorro_asignado IS NULL OR
      (ahorro_asignado >= 0 AND ahorro_asignado <= monto)
    ),
    CHECK (tipo = 'ingreso' OR ahorro_asignado IS NULL OR ahorro_asignado = 0),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
    FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE RESTRICT
  );`,
  `CREATE TABLE IF NOT EXISTS prestamos (
    id TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('por_cobrar', 'por_pagar')),
    contacto_nombre TEXT NOT NULL,
    monto_inicial INTEGER NOT NULL CHECK (monto_inicial > 0),
    modo_interes TEXT NOT NULL DEFAULT 'ninguno' CHECK (modo_interes IN ('ninguno', 'porcentaje', 'fijo')),
    tasa_o_valor_interes REAL NOT NULL DEFAULT 0 CHECK (tasa_o_valor_interes >= 0),
    total_a_pagar INTEGER NOT NULL CHECK (total_a_pagar >= monto_inicial),
    saldo_pendiente INTEGER NOT NULL CHECK (saldo_pendiente >= 0 AND saldo_pendiente <= total_a_pagar),
    estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'abonado', 'saldado')),
    fecha_creacion TEXT NOT NULL,
    fecha_pactada TEXT,
    observaciones TEXT,
    CHECK (modo_interes <> 'ninguno' OR tasa_o_valor_interes = 0),
    CHECK (
      (estado = 'saldado' AND saldo_pendiente = 0) OR
      (estado IN ('pendiente', 'abonado') AND saldo_pendiente > 0)
    ),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS abonos (
    id TEXT PRIMARY KEY,
    prestamo_id TEXT NOT NULL,
    monto_abonado INTEGER NOT NULL CHECK (monto_abonado > 0),
    fecha_abono TEXT NOT NULL,
    nota TEXT,
    FOREIGN KEY (prestamo_id) REFERENCES prestamos(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS metas_ahorro (
    id TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL,
    titulo TEXT NOT NULL,
    monto_objetivo INTEGER NOT NULL CHECK (monto_objetivo > 0),
    monto_actual INTEGER NOT NULL DEFAULT 0 CHECK (monto_actual >= 0),
    fecha_limite TEXT,
    icono TEXT NOT NULL DEFAULT 'sparkles-outline',
    color TEXT NOT NULL DEFAULT '#10B981',
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS notificaciones_pendientes (
    id TEXT PRIMARY KEY,
    app_origen TEXT NOT NULL CHECK (app_origen IN ('nequi', 'daviplata', 'bancolombia')),
    tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
    monto INTEGER NOT NULL CHECK (monto > 0),
    comercio_o_contacto TEXT,
    texto_original TEXT NOT NULL,
    fecha_detectada TEXT NOT NULL,
    dedupe_key TEXT UNIQUE
  );`,
  `CREATE INDEX IF NOT EXISTS idx_transacciones_usuario_fecha
    ON transacciones (usuario_id, fecha_registro DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_transacciones_categoria
    ON transacciones (categoria_id);`,
  `CREATE INDEX IF NOT EXISTS idx_transacciones_tipo
    ON transacciones (tipo);`,
  `CREATE INDEX IF NOT EXISTS idx_prestamos_usuario_estado
    ON prestamos (usuario_id, estado);`,
  `CREATE INDEX IF NOT EXISTS idx_abonos_prestamo
    ON abonos (prestamo_id, fecha_abono DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_metas_usuario
    ON metas_ahorro (usuario_id);`,
] as const;

export const MIGRATION_V2_STATEMENTS = [
  `ALTER TABLE usuarios
   ADD COLUMN modo_ahorro_default TEXT NOT NULL DEFAULT 'porcentaje'
   CHECK (modo_ahorro_default IN ('porcentaje', 'fijo'));`,
  `ALTER TABLE usuarios
   ADD COLUMN monto_ahorro_default INTEGER NOT NULL DEFAULT 0
   CHECK (monto_ahorro_default >= 0);`,
  `ALTER TABLE metas_ahorro
   ADD COLUMN monto_desde_disponible INTEGER NOT NULL DEFAULT 0
   CHECK (monto_desde_disponible >= 0 AND monto_desde_disponible <= monto_actual);`,
  `UPDATE metas_ahorro
   SET monto_desde_disponible = MIN(
     monto_actual,
     MAX(
       0,
       MAX(
         0,
         COALESCE(
           (SELECT SUM(m_tot.monto_actual)
            FROM metas_ahorro m_tot
            WHERE m_tot.usuario_id = metas_ahorro.usuario_id),
           0
         ) - COALESCE(
           (SELECT SUM(COALESCE(t.ahorro_asignado, 0))
            FROM transacciones t
            WHERE t.usuario_id = metas_ahorro.usuario_id AND t.tipo = 'ingreso'),
           0
         )
       ) - COALESCE(
         (SELECT SUM(m_prev.monto_actual)
          FROM metas_ahorro m_prev
          WHERE m_prev.usuario_id = metas_ahorro.usuario_id AND m_prev.rowid < metas_ahorro.rowid),
         0
       )
     )
   )
   WHERE monto_actual > 0;`,
] as const;

export const MIGRATION_V3_STATEMENTS = [
  `ALTER TABLE categorias
   ADD COLUMN usuario_id TEXT REFERENCES usuarios(id) ON DELETE CASCADE;`,
  `CREATE INDEX IF NOT EXISTS idx_categorias_usuario
    ON categorias (usuario_id, tipo);`,
  `CREATE TABLE IF NOT EXISTS categorias_ocultas_usuario (
    usuario_id TEXT NOT NULL,
    categoria_id TEXT NOT NULL,
    PRIMARY KEY (usuario_id, categoria_id),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
    FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS notificaciones_pendientes_v3 (
    id TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL,
    app_origen TEXT NOT NULL CHECK (app_origen IN ('nequi', 'daviplata', 'bancolombia')),
    tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
    monto INTEGER NOT NULL CHECK (monto > 0),
    comercio_o_contacto TEXT,
    texto_original TEXT NOT NULL,
    fecha_detectada TEXT NOT NULL,
    dedupe_key TEXT,
    UNIQUE (usuario_id, dedupe_key),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS notificaciones_pendientes_legacy_cuarentena (
    id TEXT PRIMARY KEY,
    app_origen TEXT NOT NULL CHECK (app_origen IN ('nequi', 'daviplata', 'bancolombia')),
    tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
    monto INTEGER NOT NULL CHECK (monto > 0),
    comercio_o_contacto TEXT,
    texto_original TEXT NOT NULL,
    fecha_detectada TEXT NOT NULL,
    dedupe_key TEXT,
    archived_at TEXT NOT NULL
  );`,
  `INSERT INTO notificaciones_pendientes_v3 (
     id, usuario_id, app_origen, tipo, monto, comercio_o_contacto,
     texto_original, fecha_detectada, dedupe_key
   )
   SELECT
     np.id,
     (SELECT u.id FROM usuarios u LIMIT 1),
     np.app_origen,
     np.tipo,
     np.monto,
     np.comercio_o_contacto,
     np.texto_original,
     np.fecha_detectada,
     np.dedupe_key
   FROM notificaciones_pendientes np
   WHERE (SELECT COUNT(*) FROM usuarios) <= 1;`,
  `INSERT OR IGNORE INTO notificaciones_pendientes_legacy_cuarentena (
     id, app_origen, tipo, monto, comercio_o_contacto,
     texto_original, fecha_detectada, dedupe_key, archived_at
   )
   SELECT
     np.id,
     np.app_origen,
     np.tipo,
     np.monto,
     np.comercio_o_contacto,
     np.texto_original,
     np.fecha_detectada,
     np.dedupe_key,
     CURRENT_TIMESTAMP
   FROM notificaciones_pendientes np
   WHERE (SELECT COUNT(*) FROM usuarios) > 1;`,
  `DROP TABLE notificaciones_pendientes;`,
  `ALTER TABLE notificaciones_pendientes_v3 RENAME TO notificaciones_pendientes;`,
  `CREATE INDEX IF NOT EXISTS idx_notificaciones_usuario_fecha
    ON notificaciones_pendientes (usuario_id, fecha_detectada DESC);`,
] as const;

export const DATABASE_MIGRATIONS: ReadonlyArray<{
  version: number;
  statements: readonly string[];
}> = [
  { version: 1, statements: MIGRATION_V1_STATEMENTS },
  { version: 2, statements: MIGRATION_V2_STATEMENTS },
  { version: 3, statements: MIGRATION_V3_STATEMENTS },
];
