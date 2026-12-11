-- =====================================================================
-- CanchaYa · Esquema de base de datos (PostgreSQL 14+)
-- Idempotente: se puede ejecutar en cada arranque.
-- =====================================================================

CREATE TABLE IF NOT EXISTS usuarios (
  id             SERIAL PRIMARY KEY,
  nombre         VARCHAR(100) NOT NULL,
  email          VARCHAR(160) NOT NULL UNIQUE,
  password_hash  VARCHAR(100) NOT NULL,
  rol            VARCHAR(20)  NOT NULL DEFAULT 'cliente'
                 CHECK (rol IN ('cliente', 'recepcionista', 'admin')),
  creado_en      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canchas (
  id             SERIAL PRIMARY KEY,
  nombre         VARCHAR(80)  NOT NULL UNIQUE,
  tipo           VARCHAR(20)  NOT NULL CHECK (tipo IN ('futbol7', 'basquetbol')),
  descripcion    VARCHAR(300) NOT NULL DEFAULT '',
  precio_hora    NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (precio_hora >= 0),
  hora_apertura  SMALLINT     NOT NULL DEFAULT 7  CHECK (hora_apertura BETWEEN 0 AND 23),
  hora_cierre    SMALLINT     NOT NULL DEFAULT 23 CHECK (hora_cierre BETWEEN 1 AND 24),
  activa         BOOLEAN      NOT NULL DEFAULT true,
  creado_en      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (hora_cierre > hora_apertura)
);

-- Bloqueos por mantenimiento, torneos, etc. Rango [hora_inicio, hora_fin).
CREATE TABLE IF NOT EXISTS bloqueos (
  id             SERIAL PRIMARY KEY,
  cancha_id      INT          NOT NULL REFERENCES canchas(id) ON DELETE CASCADE,
  fecha          DATE         NOT NULL,
  hora_inicio    SMALLINT     NOT NULL CHECK (hora_inicio BETWEEN 0 AND 23),
  hora_fin       SMALLINT     NOT NULL CHECK (hora_fin BETWEEN 1 AND 24),
  motivo         VARCHAR(200) NOT NULL,
  creado_por     INT          REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (hora_fin > hora_inicio)
);
CREATE INDEX IF NOT EXISTS idx_bloqueos_fecha ON bloqueos (fecha, cancha_id);

-- ---------------------------------------------------------------------
-- F3 · Tabla de reservas PARTICIONADA POR MES (RANGE sobre fecha).
--
-- Garantía de "cero dobles reservas" (SLO #4):
--   UNIQUE (cancha_id, fecha, hora_inicio, cancel_seq)
--   * Una reserva vigente tiene cancel_seq = 0  -> solo puede haber UNA por bloque.
--   * Al cancelarla, cancel_seq = id (único)    -> libera el bloque sin borrar historial.
-- La restricción incluye `fecha`, que es la llave de partición, como exige PostgreSQL.
-- Con varias réplicas de la API detrás del balanceador, la BD es el árbitro:
-- el segundo INSERT concurrente falla con 23505 y la API responde 409.
-- ---------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS reservas_id_seq;

CREATE TABLE IF NOT EXISTS reservas (
  id              BIGINT       NOT NULL DEFAULT nextval('reservas_id_seq'),
  cancha_id       INT          NOT NULL REFERENCES canchas(id),
  usuario_id      INT          REFERENCES usuarios(id) ON DELETE SET NULL,
  nombre_cliente  VARCHAR(100) NOT NULL,
  fecha           DATE         NOT NULL,
  hora_inicio     SMALLINT     NOT NULL CHECK (hora_inicio BETWEEN 0 AND 23),
  estado          VARCHAR(20)  NOT NULL DEFAULT 'confirmada'
                  CHECK (estado IN ('confirmada', 'cancelada', 'asistio', 'no_asistio')),
  origen          VARCHAR(20)  NOT NULL DEFAULT 'web' CHECK (origen IN ('web', 'recepcion')),
  cancel_seq      BIGINT       NOT NULL DEFAULT 0,
  creado_en       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  cancelado_en    TIMESTAMPTZ,
  PRIMARY KEY (id, fecha),
  CONSTRAINT uq_reserva_bloque UNIQUE (cancha_id, fecha, hora_inicio, cancel_seq)
) PARTITION BY RANGE (fecha);

ALTER SEQUENCE reservas_id_seq OWNED BY reservas.id;

CREATE INDEX IF NOT EXISTS idx_reservas_usuario ON reservas (usuario_id, fecha);
CREATE INDEX IF NOT EXISTS idx_reservas_id ON reservas (id);

-- Partición por defecto: atrapa fechas fuera de las particiones mensuales creadas.
CREATE TABLE IF NOT EXISTS reservas_default PARTITION OF reservas DEFAULT;

-- Crea (si no existen) las particiones mensuales desde `meses_atras` hasta `meses_adelante`.
-- La API la llama al arrancar; en AWS también puede agendarse (EventBridge / pg_cron).
CREATE OR REPLACE FUNCTION crear_particiones_reservas(meses_atras INT, meses_adelante INT)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE
  inicio DATE;
  fin    DATE;
  nombre TEXT;
  creadas INT := 0;
  i INT;
BEGIN
  FOR i IN -meses_atras..meses_adelante LOOP
    inicio := (date_trunc('month', current_date) + make_interval(months => i))::date;
    fin    := (inicio + interval '1 month')::date;
    nombre := 'reservas_' || to_char(inicio, 'YYYY_MM');
    IF to_regclass(nombre) IS NULL THEN
      -- Si la partición DEFAULT ya tiene filas de ese mes, no se puede crear la partición;
      -- en ese caso se deja en DEFAULT (caso raro, solo con fechas muy lejanas).
      IF EXISTS (SELECT 1 FROM reservas_default WHERE fecha >= inicio AND fecha < fin) THEN
        CONTINUE;
      END IF;
      EXECUTE format('CREATE TABLE %I PARTITION OF reservas FOR VALUES FROM (%L) TO (%L)',
                     nombre, inicio, fin);
      creadas := creadas + 1;
    END IF;
  END LOOP;
  RETURN creadas;
END;
$$;

-- Consulta de verificación de integridad (SLO #4): debe devolver 0 filas.
CREATE OR REPLACE VIEW v_reservas_duplicadas AS
SELECT cancha_id, fecha, hora_inicio, count(*) AS total
FROM reservas
WHERE estado <> 'cancelada'
GROUP BY cancha_id, fecha, hora_inicio
HAVING count(*) > 1;
