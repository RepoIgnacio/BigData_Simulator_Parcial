-- Control de la entrega: cuántos eventos llegaron de cada tipo, cuántos viajes distintos y cuántas estaciones informaron.
-- Sustituye "procesados" por el nombre real de tu tabla.
SELECT tipo_evento,
       COUNT(*)                   AS recibidos,
       COUNT(DISTINCT ride_id)    AS viajes_distintos,
       COUNT(DISTINCT station_id) AS estaciones,
       MIN(minuto_utc)            AS inicio,
       MAX(minuto_utc)            AS fin
FROM procesados
GROUP BY tipo_evento
ORDER BY tipo_evento;
