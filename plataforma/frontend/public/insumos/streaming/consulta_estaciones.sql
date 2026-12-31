-- Estaciones que necesitan rebalanceo: compara el último estado informado de cada estación con sus umbrales.
-- Necesita las tablas "procesados" (streaming), "estaciones" y "parametros_estacion" (parcial 2).
-- Sustituye los nombres por los de tus tablas.
WITH ultimo AS (
  SELECT station_id, num_bikes_available AS bicicletas, num_ebikes_available AS electricas,
         num_docks_available AS anclajes_libres, evento_utc,
         ROW_NUMBER() OVER (
           PARTITION BY station_id
           ORDER BY evento_utc DESC, ingesta_utc DESC
         ) AS posicion
  FROM procesados
  WHERE tipo_evento = 'estado_estacion'
)
SELECT e.id_estacion, e.nombre_estacion, e.ciudad, e.capacidad, u.bicicletas, u.anclajes_libres,
       p.umbral_vacia, p.umbral_llena, p.salidas_hora_punta,
       CASE WHEN u.bicicletas = 0 THEN 'Vacía'
            WHEN u.bicicletas <= p.umbral_vacia THEN 'Por vaciarse'
            WHEN u.anclajes_libres = 0 THEN 'Llena'
            ELSE 'Por llenarse' END AS estado
FROM ultimo u
JOIN estaciones e ON e.station_id = u.station_id
JOIN parametros_estacion p ON p.id_estacion = e.id_estacion
WHERE u.posicion = 1
  AND (u.bicicletas <= p.umbral_vacia OR u.bicicletas >= p.umbral_llena OR u.anclajes_libres = 0)
ORDER BY u.bicicletas, e.id_estacion;
