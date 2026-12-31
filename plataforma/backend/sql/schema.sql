-- Esquema del Centro de datos Asignatura Big Data, plataforma de evaluaciones parciales: caso Citi Bike
-- (red de Jersey City y Hoboken). Es idempotente: el backend lo ejecuta en cada arranque.

-- ---------------------------------------------------------------------------
-- Maestros (datos de referencia, limpios y tipados)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS estaciones (
    id_estacion     TEXT PRIMARY KEY,           -- código corto de la estación (short_name en GBFS), p. ej. HB102
    station_id      TEXT NOT NULL UNIQUE,       -- identificador GBFS (UUID): es el que llega en el streaming
    nombre_estacion TEXT NOT NULL,
    latitud         DOUBLE PRECISION NOT NULL,
    longitud        DOUBLE PRECISION NOT NULL,
    capacidad       INTEGER NOT NULL,           -- anclajes de la estación
    ciudad          TEXT NOT NULL               -- Jersey City | Hoboken
);

-- Demanda en hora punta (lun a vie, 7 a 9 h y 17 a 19 h) y umbrales de alerta de cada estación
CREATE TABLE IF NOT EXISTS parametros_estacion (
    id_estacion         TEXT PRIMARY KEY,
    salidas_hora_punta  NUMERIC(8,2) NOT NULL,  -- viajes que salen por hora, en promedio
    llegadas_hora_punta NUMERIC(8,2) NOT NULL,  -- viajes que llegan por hora, en promedio
    umbral_vacia        INTEGER NOT NULL,       -- con esta cantidad de bicicletas o menos, la estación está por vaciarse
    umbral_llena        INTEGER NOT NULL        -- con esta cantidad de bicicletas o más, la estación está por llenarse
);

-- Bicicletas con que termina el histórico: el streaming continúa desde aquí
CREATE TABLE IF NOT EXISTS estado_inicial (
    id_estacion           TEXT PRIMARY KEY,
    bicicletas_clasicas   INTEGER NOT NULL,
    bicicletas_electricas INTEGER NOT NULL
);

-- Estado vivo de cada estación durante el streaming (lo actualiza el simulador)
CREATE TABLE IF NOT EXISTS estado_actual (
    id_estacion           TEXT PRIMARY KEY,
    bicicletas_clasicas   INTEGER     NOT NULL,
    bicicletas_electricas INTEGER     NOT NULL,
    actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Parcial 2 (batch): viajes tal como los entrega el sistema fuente.
-- Las columnas son TEXT a propósito: llegan fechas en dos formatos, tipos de bicicleta escritos de varias formas,
-- estaciones de prueba, coordenadas en cero, duplicados y viajes sin término. Detectarlo es parte de la evaluación.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fuente_archivos (
    archivo   TEXT PRIMARY KEY,
    dataset   TEXT        NOT NULL CHECK (dataset IN ('viajes')),
    -- estandar | legado (separador ; y encabezados en mayúsculas) | truncado (última línea incompleta)
    formato   TEXT        NOT NULL DEFAULT 'estandar' CHECK (formato IN ('estandar', 'legado', 'truncado')),
    agregado  BOOLEAN     NOT NULL DEFAULT FALSE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS viajes_fuente (
    id                 BIGSERIAL PRIMARY KEY,
    archivo            TEXT NOT NULL REFERENCES fuente_archivos (archivo) ON DELETE CASCADE,
    ride_id            TEXT,
    rideable_type      TEXT,
    started_at         TEXT,
    ended_at           TEXT,
    start_station_name TEXT,
    start_station_id   TEXT,
    end_station_name   TEXT,
    end_station_id     TEXT,
    start_lat          TEXT,
    start_lng          TEXT,
    end_lat            TEXT,
    end_lng            TEXT,
    member_casual      TEXT
);
CREATE INDEX IF NOT EXISTS ix_viajes_fuente_archivo ON viajes_fuente (archivo, id);

-- ---------------------------------------------------------------------------
-- Parcial 3 (streaming): viajes que comienzan y estado de las estaciones (formato GBFS station_status).
-- Sin restricciones a propósito: los eventos inválidos sirven para practicar las reglas de la Lambda.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS eventos_streaming (
    id                   BIGSERIAL PRIMARY KEY,
    tipo_evento          TEXT        NOT NULL,   -- viaje_iniciado | estado_estacion
    station_id           TEXT,                   -- UUID de GBFS
    ride_id              TEXT,
    rideable_type        TEXT,
    member_casual        TEXT,
    num_bikes_available  INTEGER,
    num_ebikes_available INTEGER,
    num_docks_available  INTEGER,
    is_renting           INTEGER,
    is_returning         INTEGER,
    evento_utc           TIMESTAMPTZ NOT NULL,
    ingesta_utc          TIMESTAMPTZ NOT NULL DEFAULT now(),
    origen               TEXT        NOT NULL DEFAULT 'manual',
    publicado            BOOLEAN     NOT NULL DEFAULT FALSE,
    creado_en            TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_eventos_tipo_fecha ON eventos_streaming (tipo_evento, evento_utc);
CREATE INDEX IF NOT EXISTS ix_eventos_estacion ON eventos_streaming (station_id);

CREATE TABLE IF NOT EXISTS exportaciones (
    id        BIGSERIAL PRIMARY KEY,
    dataset   TEXT        NOT NULL,
    formato   TEXT        NOT NULL,
    archivo   TEXT        NOT NULL,
    filas     INTEGER     NOT NULL,
    s3_uri    TEXT        NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS configuracion (
    clave TEXT PRIMARY KEY,
    valor JSONB NOT NULL
);

-- ---------------------------------------------------------------------------
-- Vistas para conectar Superset sin escribir consultas complejas (streaming, datos ya tipados)
-- ---------------------------------------------------------------------------

-- Último estado informado de cada estación (descarta lecturas inválidas y estaciones fuera del maestro)
CREATE OR REPLACE VIEW v_estado_ultimo AS
SELECT DISTINCT ON (s.id_estacion)
       s.id_estacion, s.nombre_estacion, s.ciudad, s.capacidad,
       e.num_bikes_available AS bicicletas, e.num_ebikes_available AS electricas, e.num_docks_available AS anclajes_libres,
       e.evento_utc
FROM eventos_streaming e
JOIN estaciones s ON s.station_id = e.station_id
WHERE e.tipo_evento = 'estado_estacion'
  AND e.num_bikes_available >= 0
  AND e.num_docks_available >= 0
  AND e.num_ebikes_available BETWEEN 0 AND e.num_bikes_available
ORDER BY s.id_estacion, e.evento_utc DESC, e.id DESC;

-- Estaciones que necesitan rebalanceo: vacías o por vaciarse, llenas o por llenarse
CREATE OR REPLACE VIEW v_estaciones_criticas AS
SELECT u.id_estacion, u.nombre_estacion, u.ciudad, u.capacidad, u.bicicletas, u.anclajes_libres,
       p.umbral_vacia, p.umbral_llena,
       CASE WHEN u.bicicletas = 0 THEN 'Vacía'
            WHEN u.bicicletas <= p.umbral_vacia THEN 'Por vaciarse'
            WHEN u.anclajes_libres = 0 THEN 'Llena'
            ELSE 'Por llenarse' END AS estado,
       u.evento_utc
FROM v_estado_ultimo u
JOIN parametros_estacion p ON p.id_estacion = u.id_estacion
WHERE u.bicicletas <= p.umbral_vacia OR u.bicicletas >= p.umbral_llena OR u.anclajes_libres = 0;

-- Viajes válidos, uno por ride_id (descarta repetidos, tipos no válidos y estaciones fuera del maestro)
CREATE OR REPLACE VIEW v_viajes_depurados AS
WITH ordenados AS (
    SELECT e.*, row_number() OVER (PARTITION BY e.ride_id ORDER BY e.ingesta_utc, e.id) AS posicion
    FROM eventos_streaming e
    WHERE e.tipo_evento = 'viaje_iniciado'
      AND e.ride_id IS NOT NULL
      AND e.rideable_type IN ('classic_bike', 'electric_bike')
      AND e.member_casual IN ('member', 'casual')
)
SELECT o.ride_id, s.id_estacion, s.nombre_estacion, s.ciudad, o.rideable_type, o.member_casual,
       date_trunc('minute', o.evento_utc AT TIME ZONE 'UTC') AS minuto_utc, o.evento_utc
FROM ordenados o
JOIN estaciones s ON s.station_id = o.station_id
WHERE o.posicion = 1;

CREATE OR REPLACE VIEW v_viajes_por_minuto AS
SELECT minuto_utc,
       count(*)                                          AS viajes,
       count(*) FILTER (WHERE rideable_type = 'electric_bike') AS electricas,
       count(*) FILTER (WHERE member_casual = 'member')        AS miembros
FROM v_viajes_depurados
GROUP BY minuto_utc;

CREATE OR REPLACE VIEW v_viajes_por_estacion AS
SELECT id_estacion, nombre_estacion, ciudad, count(*) AS viajes
FROM v_viajes_depurados
GROUP BY id_estacion, nombre_estacion, ciudad;

-- ---------------------------------------------------------------------------
-- Permisos del usuario de solo lectura para Superset (el rol lo crea db/init)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'superset_ro') THEN
        GRANT USAGE ON SCHEMA public TO superset_ro;
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO superset_ro;
        REVOKE ALL ON configuracion FROM superset_ro;
    END IF;
END
$$;
