'use strict';
const crypto = require('crypto');
const { formatoFuente } = require('../validators');

const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);
const num = (x) => Number(x);

// Columnas de cada tabla que el estudiante puede ver en «Últimos 10 registros»
const TABLAS = {
  viajes: { tabla: 'viajes_fuente', orden: 'id DESC', columnas: ['id', 'archivo', 'ride_id', 'rideable_type', 'started_at', 'ended_at', 'start_station_name', 'start_station_id', 'end_station_name', 'end_station_id', 'start_lat', 'start_lng', 'end_lat', 'end_lng', 'member_casual'] },
  estaciones: { tabla: 'estaciones', orden: 'id_estacion DESC', columnas: ['id_estacion', 'station_id', 'nombre_estacion', 'latitud', 'longitud', 'capacidad', 'ciudad'] },
  parametros_estacion: { tabla: 'parametros_estacion', orden: 'id_estacion DESC', columnas: ['id_estacion', 'salidas_hora_punta', 'llegadas_hora_punta', 'umbral_vacia', 'umbral_llena'] },
  estado_inicial: { tabla: 'estado_inicial', orden: 'id_estacion DESC', columnas: ['id_estacion', 'bicicletas_clasicas', 'bicicletas_electricas'] },
};

async function ultimos(db, dataset, limite) {
  const t = TABLAS[dataset];
  if (!t) return null;
  const r = await db.query(`SELECT ${t.columnas.join(', ')} FROM ${t.tabla} ORDER BY ${t.orden} LIMIT $1`, [limite]);
  return { dataset, columnas: t.columnas, filas: r.rows };
}

async function resumenBatch(db) {
  const c = await db.query(
    `SELECT
       (SELECT count(*) FROM viajes_fuente) AS viajes,
       (SELECT count(*) FROM viajes_fuente v JOIN fuente_archivos a ON a.archivo = v.archivo WHERE a.agregado) AS viajes_agregados,
       (SELECT count(*) FROM estaciones) AS estaciones,
       (SELECT count(*) FROM estaciones WHERE ciudad = 'Jersey City') AS estaciones_jersey_city,
       (SELECT count(*) FROM estaciones WHERE ciudad = 'Hoboken') AS estaciones_hoboken,
       (SELECT COALESCE(sum(capacidad), 0) FROM estaciones) AS anclajes,
       (SELECT count(*) FROM parametros_estacion) AS parametros_estacion`
  );
  return Object.fromEntries(Object.entries(c.rows[0]).map(([k, v]) => [k, num(v)]));
}

async function archivos(db) {
  const r = await db.query(
    `SELECT a.archivo, a.dataset, a.formato, a.agregado, (SELECT count(*) FROM viajes_fuente x WHERE x.archivo = a.archivo) AS filas
     FROM fuente_archivos a ORDER BY a.dataset, a.archivo`
  );
  return r.rows.map((x) => ({ ...x, filas: num(x.filas) }));
}

async function existe(db, tabla, columna, valor) {
  const r = await db.query(`SELECT 1 FROM ${tabla} WHERE ${columna} = $1`, [valor]);
  return r.rowCount > 0;
}

async function estacion(db, id) {
  const r = await db.query('SELECT id_estacion, nombre_estacion, latitud, longitud FROM estaciones WHERE id_estacion = $1', [id]);
  return r.rows[0] || null;
}

const ARCHIVO_VIAJES_AGREGADOS = 'viajes_agregados.csv';

/** Agrega un viaje a la base fuente, con nombres y coordenadas de las estaciones. Se exporta en viajes_agregados.csv. */
async function agregarViaje(db, v, inicio, termino) {
  await db.query(
    `INSERT INTO fuente_archivos (archivo, dataset, formato, agregado) VALUES ($1, 'viajes', 'estandar', TRUE)
     ON CONFLICT (archivo) DO NOTHING`, [ARCHIVO_VIAJES_AGREGADOS]);
  const fin = new Date(v.inicio.getTime() + v.duracion_min * 60000);
  const r = await db.query(
    `INSERT INTO viajes_fuente (archivo, ride_id, rideable_type, started_at, ended_at, start_station_name, start_station_id,
                                end_station_name, end_station_id, start_lat, start_lng, end_lat, end_lng, member_casual)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [ARCHIVO_VIAJES_AGREGADOS, crypto.randomBytes(8).toString('hex').toUpperCase(), v.rideable_type, formatoFuente(v.inicio),
      formatoFuente(fin), inicio.nombre_estacion, inicio.id_estacion, termino.nombre_estacion, termino.id_estacion,
      String(inicio.latitud), String(inicio.longitud), String(termino.latitud), String(termino.longitud), v.member_casual]
  );
  return r.rows[0];
}

async function eliminarAgregados(db) {
  const n = await db.query(
    'SELECT count(*) AS n FROM viajes_fuente v JOIN fuente_archivos a ON a.archivo = v.archivo WHERE a.agregado');
  await db.query('DELETE FROM fuente_archivos WHERE agregado');
  return { viajesEliminados: num(n.rows[0].n) };
}

// ---------------------------------------------------------------------------- eventos
const CAMPOS_EVENTO = ['tipo_evento', 'station_id', 'ride_id', 'rideable_type', 'member_casual', 'num_bikes_available',
  'num_ebikes_available', 'num_docks_available', 'is_renting', 'is_returning', 'evento_utc', 'ingesta_utc', 'origen'];

function aEvento(f) {
  const n = (x) => (x === null || x === undefined ? null : Number(x));
  return {
    id: Number(f.id), tipo_evento: f.tipo_evento, station_id: f.station_id, ride_id: f.ride_id,
    rideable_type: f.rideable_type, member_casual: f.member_casual,
    num_bikes_available: n(f.num_bikes_available), num_ebikes_available: n(f.num_ebikes_available),
    num_docks_available: n(f.num_docks_available), is_renting: n(f.is_renting), is_returning: n(f.is_returning),
    evento_utc: iso(f.evento_utc), ingesta_utc: iso(f.ingesta_utc),
    origen: f.origen, publicado: !!f.publicado, creado_en: iso(f.creado_en), actualizado_en: iso(f.actualizado_en),
  };
}

async function insertarEventos(db, eventos, origenPorDefecto = 'manual') {
  const salida = [];
  for (let i = 0; i < eventos.length; i += 300) {
    const lote = eventos.slice(i, i + 300);
    const params = [];
    const filas = lote.map((e, k) => {
      const base = k * CAMPOS_EVENTO.length;
      for (const c of CAMPOS_EVENTO) {
        let v = e[c];
        if (c === 'ingesta_utc' && !v) v = new Date().toISOString();
        if (c === 'origen' && !v) v = origenPorDefecto;
        params.push(v === undefined ? null : v);
      }
      return `(${CAMPOS_EVENTO.map((_, j) => `$${base + j + 1}`).join(',')})`;
    });
    const r = await db.query(`INSERT INTO eventos_streaming (${CAMPOS_EVENTO.join(',')}) VALUES ${filas.join(',')} RETURNING *`, params);
    salida.push(...r.rows.map(aEvento));
  }
  return salida;
}

async function ultimosEventos(db, limite) {
  const r = await db.query('SELECT * FROM eventos_streaming ORDER BY id DESC LIMIT $1', [limite]);
  return r.rows.map(aEvento);
}

async function obtenerEvento(db, id) {
  const r = await db.query('SELECT * FROM eventos_streaming WHERE id = $1', [id]);
  return r.rows[0] ? aEvento(r.rows[0]) : null;
}

async function actualizarEvento(db, id, cambios) {
  const sets = [];
  const params = [];
  for (const c of CAMPOS_EVENTO) {
    if (c !== 'ingesta_utc' && c !== 'origen' && cambios[c] !== undefined) {
      params.push(cambios[c]);
      sets.push(`${c} = $${params.length}`);
    }
  }
  if (!sets.length) return obtenerEvento(db, id);
  params.push(id);
  const r = await db.query(
    `UPDATE eventos_streaming SET ${sets.join(', ')}, actualizado_en = now(), publicado = FALSE
     WHERE id = $${params.length} RETURNING *`,
    params
  );
  return r.rows[0] ? aEvento(r.rows[0]) : null;
}

async function eliminarEvento(db, id) {
  const r = await db.query('DELETE FROM eventos_streaming WHERE id = $1', [id]);
  return r.rowCount > 0;
}

async function vaciarEventos(db) {
  const r = await db.query('DELETE FROM eventos_streaming');
  return r.rowCount;
}

/** Eventos con id mayor a `despues`, en orden. Es lo que lee el productor de CloudShell. */
async function feed(db, despues, limite) {
  const r = await db.query('SELECT * FROM eventos_streaming WHERE id > $1 ORDER BY id ASC LIMIT $2', [despues, limite]);
  return r.rows.map(aEvento);
}

async function ultimoIdEvento(db) {
  const r = await db.query('SELECT COALESCE(max(id), 0) AS id FROM eventos_streaming');
  return num(r.rows[0].id);
}

async function marcarPublicados(db, ids) {
  if (!ids.length) return;
  await db.query('UPDATE eventos_streaming SET publicado = TRUE WHERE id = ANY($1::bigint[])', [ids]);
}

async function resumenStreaming(db) {
  const t = await db.query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE tipo_evento = 'viaje_iniciado') AS viajes,
            count(*) FILTER (WHERE tipo_evento = 'estado_estacion') AS estados,
            count(*) FILTER (WHERE publicado) AS publicados,
            max(evento_utc) AS ultimo_evento
     FROM eventos_streaming`
  );
  const c = await db.query(
    `SELECT count(*) AS criticas,
            count(*) FILTER (WHERE estado IN ('Vacía', 'Por vaciarse')) AS por_vaciarse,
            count(*) FILTER (WHERE estado = 'Vacía') AS vacias,
            count(*) FILTER (WHERE estado IN ('Llena', 'Por llenarse')) AS por_llenarse
     FROM v_estaciones_criticas`
  );
  const e = await db.query(
    `SELECT DISTINCT ON (formato) formato, filas, s3_uri, creado_en
     FROM exportaciones WHERE dataset = 'eventos' ORDER BY formato, id DESC`
  );
  const x = t.rows[0];
  const k = c.rows[0];
  return {
    total: num(x.total), viajes: num(x.viajes), estados: num(x.estados), publicados: num(x.publicados),
    ultimoEvento: iso(x.ultimo_evento), estacionesCriticas: num(k.criticas), porVaciarse: num(k.por_vaciarse),
    vacias: num(k.vacias), porLlenarse: num(k.por_llenarse),
    ultimasExportaciones: e.rows.map((y) => ({ ...y, filas: num(y.filas), creado_en: iso(y.creado_en) })),
  };
}

/** Conserva solo los últimos `maximo` eventos para no llenar el disco. */
async function recortarEventos(db, maximo) {
  const r = await db.query(
    `DELETE FROM eventos_streaming
     WHERE id <= COALESCE((SELECT id FROM eventos_streaming ORDER BY id DESC OFFSET $1 LIMIT 1), 0)`,
    [maximo]
  );
  return r.rowCount;
}

// ---------------------------------------------------------------------------- configuración y exportaciones
async function leerConfig(db, clave, porDefecto) {
  const r = await db.query('SELECT valor FROM configuracion WHERE clave = $1', [clave]);
  return r.rows[0] ? r.rows[0].valor : porDefecto;
}

async function guardarConfig(db, clave, valor) {
  await db.query(
    `INSERT INTO configuracion (clave, valor) VALUES ($1, $2::jsonb)
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`,
    [clave, JSON.stringify(valor)]
  );
}

async function registrarExportacion(db, { dataset, formato, archivo, filas, s3Uri }) {
  const r = await db.query(
    `INSERT INTO exportaciones (dataset, formato, archivo, filas, s3_uri) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [dataset, formato, archivo, filas, s3Uri]
  );
  const x = r.rows[0];
  return { id: num(x.id), dataset: x.dataset, formato: x.formato, archivo: x.archivo, filas: num(x.filas), s3_uri: x.s3_uri, creado_en: iso(x.creado_en) };
}

async function ultimasExportaciones(db, datasets, limite = 12) {
  const r = await db.query(
    'SELECT * FROM exportaciones WHERE dataset = ANY($1::text[]) ORDER BY id DESC LIMIT $2',
    [datasets, limite]
  );
  return r.rows.map((x) => ({
    id: num(x.id), dataset: x.dataset, formato: x.formato, archivo: x.archivo,
    filas: num(x.filas), s3_uri: x.s3_uri, creado_en: iso(x.creado_en),
  }));
}

module.exports = {
  TABLAS, ARCHIVO_VIAJES_AGREGADOS,
  ultimos, resumenBatch, archivos, existe, estacion, agregarViaje, eliminarAgregados,
  aEvento, insertarEventos, ultimosEventos, obtenerEvento, actualizarEvento, eliminarEvento, vaciarEventos,
  feed, ultimoIdEvento, marcarPublicados, resumenStreaming, recortarEventos,
  leerConfig, guardarConfig, registrarExportacion, ultimasExportaciones,
};
