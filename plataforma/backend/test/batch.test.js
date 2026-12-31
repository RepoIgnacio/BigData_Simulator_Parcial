'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const parquet = require('@dsnp/parquetjs');
const { levantarApi, DATOS_DIR } = require('./helpers');

let t;
test.before(async () => { t = await levantarApi(); });
test.after(async () => { await t.cerrar(); });

const lineas = (b) => b.toString('utf8').split('\n');
const leer = (rel) => fs.readFileSync(path.join(DATOS_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const filasDe = (rel) => leer(rel).trim().split('\n').length - 1;
const N01 = filasDe('staging/viajes_2025-01.csv');
const N02 = filasDe('staging/viajes_2025-02.csv');
const N03 = filasDe('staging/viajes_2025-03.csv');
const N_EST = filasDe('maestros/estaciones.csv');
const ENCABEZADO = 'ride_id,rideable_type,started_at,ended_at,start_station_name,start_station_id,end_station_name,end_station_id,start_lat,start_lng,end_lat,end_lng,member_casual';
const viaje = (extra = {}) => ({ id_estacion_inicio: 'HB102', id_estacion_termino: 'JC115', rideable_type: 'electric_bike', member_casual: 'member', duracion_min: 12, started_at: '2025-02-10 08:15:00', ...extra });

test('la semilla carga las estaciones, sus parámetros y los archivos de viajes', async () => {
  const r = await t.llamar('GET', '/batch/resumen', { clave: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.estaciones, N_EST);
  assert.equal(r.json.estaciones_jersey_city + r.json.estaciones_hoboken, N_EST);
  assert.equal(r.json.parametros_estacion, N_EST);
  assert.equal(r.json.viajes, N01 + N02 + N03);
  const a = await t.llamar('GET', '/batch/archivos', { clave: null });
  assert.deepEqual(a.json.map((x) => [x.archivo, x.formato, x.filas]), [
    ['viajes_2025-01.csv', 'estandar', N01], ['viajes_2025-02.csv', 'truncado', N02], ['viajes_2025-03.csv', 'legado', N03],
  ]);
  const s = await t.pool.query('SELECT count(*)::int AS n FROM estado_actual');
  assert.equal(s.rows[0].n, N_EST);
});

test('los viajes fuente conservan los problemas de calidad (columnas de texto)', async () => {
  const q = await t.pool.query(
    `SELECT count(*) FILTER (WHERE end_station_id IS NULL) AS sin_termino,
            count(*) FILTER (WHERE started_at ~ '^\\d{2}/\\d{2}/\\d{4}') AS fecha_eeuu,
            count(*) FILTER (WHERE start_station_id LIKE 'TEST-%') AS prueba,
            count(*) FILTER (WHERE start_lat = '0.0') AS coord_cero,
            count(*) FILTER (WHERE rideable_type NOT IN ('classic_bike', 'electric_bike')) AS tipo_raro,
            count(*) - count(DISTINCT ride_id) AS repetidos
     FROM viajes_fuente`);
  const x = q.rows[0];
  for (const k of ['sin_termino', 'fecha_eeuu', 'prueba', 'coord_cero', 'tipo_raro', 'repetidos']) assert.ok(Number(x[k]) > 0, k);
});

test('últimos registros de cada tabla y validación del dataset', async () => {
  for (const ds of ['viajes', 'estaciones', 'parametros_estacion', 'estado_inicial']) {
    const r = await t.llamar('GET', `/batch/ultimos?dataset=${ds}&limite=10`, { clave: null });
    assert.equal(r.status, 200, ds);
    assert.equal(r.json.filas.length, 10, ds);
  }
  assert.equal((await t.llamar('GET', '/batch/ultimos?dataset=ventas', { clave: null })).status, 400);
  const c = await t.llamar('GET', '/batch/catalogo', { clave: null });
  assert.equal(c.json.estaciones.length, N_EST);
});

test('las escrituras exigen la clave', async () => {
  assert.equal((await t.llamar('POST', '/batch/viajes', { cuerpo: viaje(), clave: null })).status, 401);
  assert.equal((await t.llamar('POST', '/batch/exportar', { cuerpo: {}, clave: 'otra-clave' })).status, 401);
  assert.equal((await t.llamar('DELETE', '/batch/agregados', { clave: null })).status, 401);
});

test('agregar un viaje: valida, completa nombres y coordenadas, y aparece primero', async () => {
  const mal = await t.llamar('POST', '/batch/viajes', { cuerpo: viaje({ id_estacion_inicio: 'X1', duracion_min: 0, rideable_type: 'scooter' }) });
  assert.equal(mal.status, 400);
  assert.equal(mal.json.detalle.length, 3);
  assert.equal((await t.llamar('POST', '/batch/viajes', { cuerpo: viaje({ id_estacion_termino: 'JC999' }) })).status, 400);
  const r = await t.llamar('POST', '/batch/viajes', { cuerpo: viaje() });
  assert.equal(r.status, 201, r.texto);
  assert.match(r.json.ride_id, /^[0-9A-F]{16}$/);
  assert.equal(r.json.started_at, '2025-02-10 08:15:00');
  assert.equal(r.json.ended_at, '2025-02-10 08:27:00');
  assert.equal(r.json.start_station_name, 'Hoboken Terminal - River St & Hudson Pl');
  assert.ok(Number(r.json.end_lat) > 40);
  const u = await t.llamar('GET', '/batch/ultimos?dataset=viajes&limite=1', { clave: null });
  assert.equal(u.json.filas[0].ride_id, r.json.ride_id);
});

test('exportar viajes: reproduce cada archivo fuente, incluido el agregado', async () => {
  const r = await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'viajes' } });
  assert.equal(r.status, 201, r.texto);
  assert.deepEqual(r.json.archivos.map((x) => x.archivo), ['viajes_2025-01.csv', 'viajes_2025-02.csv', 'viajes_2025-03.csv', 'viajes_agregados.csv']);

  // Archivo estándar: idéntico al que escribió el generador
  const exportado = t.almacen.objetos.get('export_batch/viajes/viajes_2025-01.csv').cuerpo.toString('utf8');
  assert.equal(exportado, leer('staging/viajes_2025-01.csv'), 'el CSV exportado debe ser idéntico al del sistema fuente');

  // Archivo truncado: la última línea queda incompleta y sin salto de línea
  const trunc = t.almacen.objetos.get('export_batch/viajes/viajes_2025-02.csv').cuerpo.toString('utf8');
  assert.ok(!trunc.endsWith('\n'));
  const ult = lineas(Buffer.from(trunc)).pop();
  assert.equal(ult.length, 17);
  const completo = leer('staging/viajes_2025-02.csv').trim().split('\n');
  assert.equal(lineas(Buffer.from(trunc)).length, completo.length, 'misma cantidad de líneas');
  assert.ok(completo[completo.length - 1].startsWith(ult));

  // Archivo legado: separador ; y encabezados en mayúsculas, con los mismos datos
  const leg = lineas(t.almacen.objetos.get('export_batch/viajes/viajes_2025-03.csv').cuerpo);
  assert.equal(leg[0], ENCABEZADO.toUpperCase().replace(/,/g, ';'));
  assert.equal(leg.slice(1).join('\n'), leer('staging/viajes_2025-03.csv').split('\n').slice(1).join('\n').replace(/,/g, ';'));

  // Archivo agregado
  const ag = lineas(t.almacen.objetos.get('export_batch/viajes/viajes_agregados.csv').cuerpo).filter(Boolean);
  assert.equal(ag[0], ENCABEZADO);
  assert.equal(ag.length, 2);
});

test('exportar maestros en CSV y en Parquet', async () => {
  const m = await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'maestros', formato: 'csv' } });
  assert.equal(m.json.total, 2);
  assert.equal(t.almacen.objetos.get('export_batch/estaciones/estaciones.csv').cuerpo.toString('utf8'), leer('maestros/estaciones.csv'));
  const pe = lineas(t.almacen.objetos.get('export_batch/parametros_estacion/parametros_estacion.csv').cuerpo);
  assert.equal(pe[0], 'id_estacion,salidas_hora_punta,llegadas_hora_punta,umbral_vacia,umbral_llena');

  const r = await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'maestros', formato: 'parquet' } });
  assert.equal(r.status, 201, r.texto);
  const obj = t.almacen.objetos.get('export_batch/parquet/estaciones/estaciones.parquet');
  assert.equal(obj.cuerpo.subarray(0, 4).toString(), 'PAR1');
  const tmp = path.join(os.tmpdir(), `lectura-${Date.now()}.parquet`);
  fs.writeFileSync(tmp, obj.cuerpo);
  const lector = await parquet.ParquetReader.openFile(tmp);
  assert.equal(Number(lector.getRowCount()), N_EST);
  const fila = await lector.getCursor().next();
  assert.equal(typeof fila.capacidad, 'number');
  assert.equal(typeof fila.latitud, 'number');
  assert.equal(typeof fila.nombre_estacion, 'string');
  await lector.close();
  fs.rmSync(tmp, { force: true });
});

test('exportar todo el lote y revisar el historial', async () => {
  t.almacen.objetos.clear();
  const r = await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'todo' } });
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.total, 6); // 3 meses, el agregado y 2 maestros
  const h = await t.llamar('GET', '/batch/exportaciones', { clave: null });
  assert.ok(h.json.length > 0 && h.json.every((x) => x.s3_uri.startsWith('s3://bucket-de-prueba/export_batch/')));
  assert.equal((await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'ventas' } })).status, 400);
  assert.equal((await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'viajes', formato: 'xml' } })).status, 400);
});

test('restablecer: elimina lo agregado en la base y en S3', async () => {
  const r = await t.llamar('DELETE', '/batch/agregados');
  assert.equal(r.status, 200);
  assert.equal(r.json.viajesEliminados, 1);
  assert.ok(!t.almacen.objetos.has('export_batch/viajes/viajes_agregados.csv'));
  const res = await t.llamar('GET', '/batch/resumen', { clave: null });
  assert.equal(res.json.viajes, N01 + N02 + N03);
  assert.equal(res.json.viajes_agregados, 0);
});

test('la semilla es idempotente: reiniciar no duplica datos', async () => {
  const { sembrar } = require('../src/services/seed');
  const { silencio } = require('./helpers');
  await sembrar(t.pool, DATOS_DIR, silencio);
  const res = await t.llamar('GET', '/batch/resumen', { clave: null });
  assert.equal(res.json.viajes, N01 + N02 + N03);
  assert.equal(res.json.estaciones, N_EST);
});

test('valores de control: los tamaños coinciden con los archivos que realmente se exportan', async () => {
  const c = await t.llamar('GET', '/batch/controles', { clave: '' });
  assert.equal(c.status, 200);
  assert.equal(c.json.periodo, 2025);
  assert.deepEqual(c.json.meses, ['2025-01', '2025-02', '2025-03']);
  assert.deepEqual(Object.keys(c.json).sort(), ['archivos', 'meses', 'periodo', 'version_controles'], 'la instancia no entrega las respuestas del parcial');
  assert.equal((await t.llamar('GET', '/sistema/info', { clave: '' })).json.periodoDatos, 2025);
  const ex = await t.llamar('POST', '/batch/exportar', { cuerpo: { dataset: 'todo', formato: 'csv' } });
  assert.equal(ex.status, 201);
  let comparados = 0;
  for (const [nombre, v] of Object.entries(c.json.archivos)) {
    const obj = [...t.almacen.objetos.entries()].find(([k]) => k.endsWith('/' + nombre));
    assert.ok(obj, `no se exportó ${nombre}`);
    assert.equal(v.bytes, obj[1].cuerpo.length, `bytes de ${nombre}`);
    assert.equal(v.lineas, [...obj[1].cuerpo].filter((b) => b === 10).length, `líneas de ${nombre}`);
    comparados++;
  }
  assert.equal(comparados, 3);
  const feb = [...t.almacen.objetos.entries()].find(([k]) => k.endsWith('viajes_2025-02.csv'))[1].cuerpo;
  assert.notEqual(feb[feb.length - 1], 10);
});
