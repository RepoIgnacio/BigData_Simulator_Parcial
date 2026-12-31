-- Tabla de Athena sobre los eventos que entrega Firehose (salida de la Lambda).
-- Después de crearla ejecuta: MSCK REPAIR TABLE lago_citibike.procesados;
-- Sustituye NOMBRE-DEL-BUCKET por el de tu bucket y lago_citibike por el nombre de tu base, si es otro.
CREATE EXTERNAL TABLE IF NOT EXISTS lago_citibike.procesados (
  tipo_evento string, station_id string,
  ride_id string, rideable_type string, member_casual string,
  num_bikes_available int, num_ebikes_available int, num_docks_available int,
  is_renting int, is_returning int,
  fecha_utc string, hora_utc string, minuto_utc string,
  evento_utc string, ingesta_utc string
)
PARTITIONED BY (anio string, mes string, dia string, hora string)
ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe'
LOCATION 's3://NOMBRE-DEL-BUCKET/processed/citibike/';
