-- Un viaje por ride_id (conserva la primera ingesta registrada) y solo estaciones del maestro.
-- Necesita las tablas "procesados" (streaming) y "estaciones" (parcial 2). Sustituye los nombres por los de tus tablas.
WITH ordenados AS (
  SELECT ride_id, station_id, rideable_type, member_casual, minuto_utc,
         ROW_NUMBER() OVER (
           PARTITION BY ride_id
           ORDER BY ingesta_utc, evento_utc
         ) AS posicion
  FROM procesados
  WHERE tipo_evento = 'viaje_iniciado'
)
SELECT o.minuto_utc, e.id_estacion, e.nombre_estacion, e.ciudad, o.rideable_type, o.member_casual, o.ride_id
FROM ordenados o
JOIN estaciones e ON e.station_id = o.station_id
WHERE o.posicion = 1
ORDER BY o.minuto_utc, e.id_estacion;
