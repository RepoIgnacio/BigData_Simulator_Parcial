'use strict';
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { from: copiarDesde } = require('pg-copy-streams');
const { tx } = require('../db');

const COLUMNAS_FUENTE = {
  viajes: ['ride_id', 'rideable_type', 'started_at', 'ended_at', 'start_station_name', 'start_station_id', 'end_station_name',
    'end_station_id', 'start_lat', 'start_lng', 'end_lat', 'end_lng', 'member_casual'],
};
const TABLA_FUENTE = { viajes: 'viajes_fuente' };

const MAESTROS = [
  ['estaciones', 'estaciones.csv'],
  ['parametros_estacion', 'parametros_estacion.csv'],
  ['estado_inicial', 'estado_inicial.csv'],
];

async function vacia(pool, tabla) {
  const r = await pool.query(`SELECT 1 FROM ${tabla} LIMIT 1`);
  return r.rowCount === 0;
}

function primeraLinea(ruta) {
  const fd = fs.openSync(ruta, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    return buf.toString('utf8', 0, n).split(/\r?\n/)[0].replace(/^\uFEFF/, '');
  } finally {
    fs.closeSync(fd);
  }
}

/** Carga un CSV completo en una tabla con COPY (rápido: cientos de miles de filas en segundos). */
async function copiarCsv(client, tabla, ruta, columnas) {
  const cols = columnas || primeraLinea(ruta).split(',');
  const flujo = client.query(copiarDesde(`COPY ${tabla} (${cols.join(',')}) FROM STDIN WITH (FORMAT csv, HEADER true)`));
  await pipeline(fs.createReadStream(ruta), flujo);
}

async function sembrarMaestros(pool, dir, log) {
  if (!(await vacia(pool, 'estaciones'))) return { cargado: false, motivo: 'ya había datos' };
  const ruta = path.join(dir, 'maestros');
  if (!fs.existsSync(path.join(ruta, 'estaciones.csv'))) {
    log.warn(`No se encontraron los maestros en ${ruta}`);
    return { cargado: false, motivo: 'archivos ausentes' };
  }
  await tx(pool, async (c) => {
    for (const [tabla, archivo] of MAESTROS) {
      const f = path.join(ruta, archivo);
      if (fs.existsSync(f)) await copiarCsv(c, tabla, f);
    }
    await c.query(`INSERT INTO estado_actual (id_estacion, bicicletas_clasicas, bicicletas_electricas)
                   SELECT id_estacion, bicicletas_clasicas, bicicletas_electricas FROM estado_inicial ON CONFLICT DO NOTHING`);
  });
  log.info('Semilla de maestros cargada');
  return { cargado: true };
}

async function sembrarFuente(pool, dir, log) {
  if (!(await vacia(pool, 'fuente_archivos'))) return { archivos: 0, motivo: 'ya había datos' };
  const ruta = path.join(dir, 'staging');
  const manifiesto = path.join(ruta, 'manifest.json');
  if (!fs.existsSync(manifiesto)) {
    log.warn(`No se encontró ${manifiesto}`);
    return { archivos: 0, motivo: 'archivos ausentes' };
  }
  const lista = JSON.parse(fs.readFileSync(manifiesto, 'utf8'));
  let filas = 0;
  for (const f of lista) {
    await tx(pool, async (c) => {
      await c.query('INSERT INTO fuente_archivos (archivo, dataset, formato) VALUES ($1, $2, $3)', [f.archivo, f.dataset, f.formato]);
      const cols = COLUMNAS_FUENTE[f.dataset];
      await c.query(`CREATE TEMP TABLE tmp_carga (ord SERIAL, ${cols.map((x) => `${x} TEXT`).join(', ')}) ON COMMIT DROP`);
      await copiarCsv(c, 'tmp_carga', path.join(ruta, f.archivo), cols);
      const r = await c.query(
        `INSERT INTO ${TABLA_FUENTE[f.dataset]} (archivo, ${cols.join(', ')})
         SELECT $1, ${cols.join(', ')} FROM tmp_carga ORDER BY ord`,
        [f.archivo]
      );
      filas += r.rowCount;
    });
    log.info(`Semilla: ${f.archivo} cargado`);
  }
  return { archivos: lista.length, filas };
}

async function sembrar(pool, dir, log = console) {
  if (!fs.existsSync(dir)) {
    log.warn(`No existe el directorio de datos ${dir}. Las tablas quedan vacías.`);
    return { maestros: { cargado: false }, fuente: { archivos: 0 } };
  }
  return {
    maestros: await sembrarMaestros(pool, dir, log),
    fuente: await sembrarFuente(pool, dir, log),
  };
}

module.exports = { sembrar, COLUMNAS_FUENTE, TABLA_FUENTE };
