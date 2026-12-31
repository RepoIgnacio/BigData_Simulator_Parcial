'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { levantarApi, esperar } = require('./helpers');
const { procesarMensaje } = require('../src/services/mensajes');
const { RE_STATION_ID } = require('../src/validators');

let t;
let estaciones;
test.before(async () => {
  t = await levantarApi();
  estaciones = (await t.llamar('GET', '/streaming/estaciones', { clave: null })).json;
});
test.after(async () => { await t.cerrar(); });

const est = (id) => estaciones.find((e) => e.id_estacion === id);
const estado = (extra = {}) => ({ tipo_evento: 'estado_estacion', station_id: est('HB102').station_id, num_bikes_available: 10, num_ebikes_available: 6, num_docks_available: 50, ...extra });
const viaje = (extra = {}) => ({ tipo_evento: 'viaje_iniciado', station_id: est('JC115').station_id, rideable_type: 'electric_bike', member_casual: 'member', ...extra });

/** Generador de números pseudoaleatorios con semilla (mulberry32), para simulaciones repetibles. */
function rngSemilla(s) {
  return () => {
    s |= 0; s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

test('el maestro trae el station_id de GBFS de cada estación', () => {
  assert.ok(estaciones.length > 50);
  assert.ok(estaciones.every((e) => RE_STATION_ID.test(e.station_id) && e.capacidad > 0));
});

test('CRUD de eventos con clave; los últimos 10 reflejan cada cambio', async () => {
  await t.llamar('DELETE', '/streaming/eventos');
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: estado(), clave: null })).status, 401);
  const c = await t.llamar('POST', '/streaming/eventos', { cuerpo: viaje() });
  assert.equal(c.status, 201, c.texto);
  assert.match(c.json.evento.ride_id, /^[0-9A-F]{16}$/);
  const e = await t.llamar('POST', '/streaming/eventos', { cuerpo: estado({ last_reported: 1767225600 }) });
  assert.equal(e.json.evento.evento_utc, '2026-01-01T00:00:00.000Z');
  assert.equal(e.json.evento.is_renting, 1);
  const u = await t.llamar('PUT', `/streaming/eventos/${e.json.evento.id}`, { cuerpo: { num_bikes_available: 0 } });
  assert.equal(u.json.evento.num_bikes_available, 0);
  const ult = await t.llamar('GET', '/streaming/eventos?limite=10', { clave: null });
  assert.deepEqual(ult.json.map((x) => x.tipo_evento), ['estado_estacion', 'viaje_iniciado']);
  assert.equal((await t.llamar('DELETE', `/streaming/eventos/${c.json.evento.id}`)).status, 200);
  assert.equal((await t.llamar('GET', `/streaming/eventos/${c.json.evento.id}`, { clave: null })).status, 404);
});

test('acepta eventos inválidos a propósito, pero rechaza tipos de dato imposibles', async () => {
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: estado({ num_bikes_available: -4 }) })).status, 201);
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: viaje({ rideable_type: 'scooter' }) })).status, 201);
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: estado({ num_bikes_available: 'muchas' }) })).status, 400);
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: { ...estado(), tipo_evento: 'venta_pos' } })).status, 400);
  assert.equal((await t.llamar('POST', '/streaming/eventos', { cuerpo: estado({ num_docks_available: undefined }) })).status, 400);
});

test('con publicación activada, crear y editar publican con la forma del mensaje', async () => {
  t.kinesis.publicaciones.length = 0;
  const r = await t.llamar('POST', '/streaming/eventos', { cuerpo: { ...estado(), publicar: true } });
  assert.equal(r.json.kinesis.publicado, true);
  assert.equal(t.kinesis.publicaciones.length, 1);
  assert.equal(r.json.evento.publicado, true);
  const u = await t.llamar('PUT', `/streaming/eventos/${r.json.evento.id}`, { cuerpo: { num_bikes_available: 3, publicar: true } });
  assert.equal(u.json.kinesis.publicado, true);
  assert.equal(t.kinesis.publicaciones[1].eventos[0].num_bikes_available, 3);
});

test('feed: devuelve mensajes nuevos en orden, con los nombres de GBFS que espera la Lambda', async () => {
  await t.llamar('DELETE', '/streaming/eventos');
  const ini = await t.llamar('GET', '/streaming/feed?despues=ultimo', { clave: null });
  await t.llamar('POST', '/streaming/eventos', { cuerpo: viaje() });
  await t.llamar('POST', '/streaming/eventos', { cuerpo: estado() });
  const f = await t.llamar('GET', `/streaming/feed?despues=${ini.json.ultimoId}`, { clave: null });
  assert.equal(f.json.eventos.length, 2);
  const [v, s] = f.json.eventos.map((x) => x.mensaje);
  assert.deepEqual(Object.keys(v), ['tipo_evento', 'station_id', 'ride_id', 'rideable_type', 'member_casual', 'started_at', 'ingesta_utc']);
  assert.deepEqual(Object.keys(s), ['tipo_evento', 'station_id', 'num_bikes_available', 'num_ebikes_available', 'num_docks_available', 'is_renting', 'is_returning', 'last_reported', 'ingesta_utc']);
  assert.equal(typeof s.last_reported, 'number');
  assert.equal(procesarMensaje(s).num_docks_available, 50);
  assert.equal(procesarMensaje(v).rideable_type, 'electric_bike');
  const g = await t.llamar('GET', `/streaming/feed?despues=${f.json.ultimoId}`, { clave: null });
  assert.equal(g.json.eventos.length, 0);
});

test('endpoint por lote guarda y rechaza por evento', async () => {
  const r = await t.llamar('POST', '/streaming/eventos/lote', { cuerpo: { eventos: [estado(), viaje(), { tipo_evento: 'otro' }] } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.json.recibidos, r.json.guardados, r.json.rechazados], [3, 2, 1]);
  assert.equal((await t.llamar('POST', '/streaming/eventos/lote', { cuerpo: { eventos: [] } })).status, 400);
});

test('las vistas depuran repetidos y datos inválidos, y detectan estaciones vacías y llenas', async () => {
  await t.llamar('DELETE', '/streaming/eventos');
  const hb = est('HB102');
  const jc = est('JC115');
  const desconocida = '00000000-0000-4000-8000-000000000000';
  const lote = [
    viaje({ ride_id: 'AAAAAAAAAAAAAAAA' }), viaje({ ride_id: 'AAAAAAAAAAAAAAAA' }),        // repetido
    viaje({ ride_id: 'BBBBBBBBBBBBBBBB', rideable_type: 'scooter' }),                       // tipo no válido
    viaje({ ride_id: 'CCCCCCCCCCCCCCCC', station_id: desconocida }),                        // fuera del maestro
    viaje({ ride_id: 'DDDDDDDDDDDDDDDD', member_casual: 'casual', rideable_type: 'classic_bike' }),
    estado({ station_id: hb.station_id, num_bikes_available: 0, num_ebikes_available: 0, num_docks_available: hb.capacidad }),
    estado({ station_id: jc.station_id, num_bikes_available: jc.capacidad, num_ebikes_available: 2, num_docks_available: 0 }),
    estado({ station_id: jc.station_id, num_bikes_available: -1, num_ebikes_available: 0, num_docks_available: 0, evento_utc: new Date(Date.now() + 60000).toISOString() }),
  ];
  assert.equal((await t.llamar('POST', '/streaming/eventos/lote', { cuerpo: { eventos: lote } })).json.guardados, lote.length);
  const v = await t.pool.query('SELECT ride_id, id_estacion, member_casual FROM v_viajes_depurados ORDER BY ride_id');
  assert.deepEqual(v.rows.map((x) => x.ride_id), ['AAAAAAAAAAAAAAAA', 'DDDDDDDDDDDDDDDD']);
  assert.equal(v.rows[0].id_estacion, 'JC115');
  const m = await t.pool.query('SELECT sum(viajes)::int AS n FROM v_viajes_por_minuto');
  assert.equal(m.rows[0].n, 2);
  const c = await t.llamar('GET', '/streaming/estaciones-criticas', { clave: null });
  assert.deepEqual(c.json.map((x) => [x.id_estacion, x.estado]), [['HB102', 'Vacía'], ['JC115', 'Llena']]);
  const r = await t.llamar('GET', '/streaming/resumen', { clave: null });
  assert.deepEqual([r.json.viajes, r.json.estados, r.json.vacias, r.json.porLlenarse], [5, 3, 1, 1]);
});

test('simulador: los viajes mueven bicicletas entre estaciones y se conservan', async () => {
  await t.llamar('POST', '/streaming/reiniciar');
  const f = t.fuente;
  f.rng = rngSemilla(7);
  await f._cargarEstado();
  const total = () => f._est.reduce((a, s) => a + s.clas + s.elec, 0);
  const inicial = total();
  f.viajesPorMinuto = 600;
  let ahora = Date.now();
  const eventos = [];
  for (let i = 0; i < 400; i++) {
    ahora += 500;
    eventos.push(...f._generar(ahora).eventos);
  }
  const viajes = eventos.filter((e) => e.tipo_evento === 'viaje_iniciado');
  assert.ok(viajes.length > 1500, `viajes: ${viajes.length}`);
  assert.equal(total() + f._viajes.length, inicial, 'ninguna bicicleta aparece ni desaparece');
  for (const s of f._est) assert.ok(s.clas >= 0 && s.elec >= 0 && s.clas + s.elec <= s.cap, s.id);
  const elec = viajes.filter((e) => e.rideable_type === 'electric_bike').length / viajes.length;
  const miembros = viajes.filter((e) => e.member_casual === 'member').length / viajes.length;
  assert.ok(elec > 0.45 && elec < 0.8, `eléctricas ${elec}`);
  assert.ok(miembros > 0.75 && miembros < 0.9, `miembros ${miembros}`);
  for (const e of eventos.filter((x) => x.tipo_evento === 'estado_estacion')) {
    assert.ok(e.num_bikes_available >= 0 && e.num_ebikes_available <= e.num_bikes_available);
  }
});

test('simulador en hora punta: las residenciales se vacían y llegan los rebalanceos', async () => {
  await t.llamar('POST', '/streaming/reiniciar');
  const f = t.fuente;
  f.rng = rngSemilla(11);
  f.escenario = 'hora_punta';
  f.demoraRebalanceo = 5;
  await f._cargarEstado();
  f.viajesPorMinuto = 600;
  let ahora = Date.now();
  for (let i = 0; i < 600; i++) {
    ahora += 500;
    f._generar(ahora);
  }
  assert.ok(f.contadores.rebalanceos > 0, 'hubo rebalanceos');
  assert.ok(f._est.some((s) => s.clas + s.elec === 0) || f.contadores.sinBicicleta > 0, 'alguna estación quedó sin bicicletas');
  f.escenario = 'normal';
});

test('simulador real: arranca con la foto de toda la red, genera, publica y se detiene', async () => {
  await t.llamar('POST', '/streaming/reiniciar');
  t.kinesis.publicaciones.length = 0;
  const r = await t.llamar('POST', '/streaming/fuente', { cuerpo: { modo: 'simulador', viajesPorMinuto: 600, publicarKinesis: true, defectos: false } });
  assert.equal(r.status, 200, r.texto);
  await esperar(1600);
  await t.llamar('POST', '/streaming/fuente', { cuerpo: { modo: 'detenido', publicarKinesis: false } });
  const s = await t.llamar('GET', '/streaming/resumen', { clave: null });
  assert.ok(s.json.estados >= estaciones.length, 'foto inicial de todas las estaciones');
  assert.ok(s.json.viajes > 0);
  assert.equal(s.json.publicados, s.json.total);
  const ea = await t.pool.query('SELECT sum(bicicletas_clasicas + bicicletas_electricas)::int AS n FROM estado_actual');
  const ei = await t.pool.query('SELECT sum(bicicletas_clasicas + bicicletas_electricas)::int AS n FROM estado_inicial');
  assert.ok(ea.rows[0].n < ei.rows[0].n, 'hay bicicletas en viaje');
});

test('reiniciar: borra los eventos y devuelve las bicicletas iniciales', async () => {
  const r = await t.llamar('POST', '/streaming/reiniciar');
  assert.equal(r.status, 200);
  const d = await t.pool.query(
    `SELECT count(*)::int AS n FROM estado_actual a JOIN estado_inicial i USING (id_estacion)
     WHERE a.bicicletas_clasicas <> i.bicicletas_clasicas OR a.bicicletas_electricas <> i.bicicletas_electricas`);
  assert.equal(d.rows[0].n, 0);
  assert.equal((await t.llamar('GET', '/streaming/resumen', { clave: null })).json.total, 0);
});

test('simulador con defectos: aparecen lecturas inválidas, estaciones desconocidas, tipos raros y viajes repetidos', async () => {
  await t.llamar('POST', '/streaming/reiniciar');
  const f = t.fuente;
  f.rng = rngSemilla(3);
  f.defectos = true;
  await f._cargarEstado();
  f.viajesPorMinuto = 600;
  let ahora = Date.now();
  const eventos = [];
  for (let i = 0; i < 300; i++) {
    ahora += 500;
    eventos.push(...f._generar(ahora).eventos);
  }
  f.defectos = false;
  const sids = new Set(estaciones.map((e) => e.station_id));
  const estados = eventos.filter((e) => e.tipo_evento === 'estado_estacion');
  const viajes = eventos.filter((e) => e.tipo_evento === 'viaje_iniciado');
  assert.ok(estados.some((e) => e.num_bikes_available === -1));
  assert.ok(estados.some((e) => e.num_ebikes_available > e.num_bikes_available));
  assert.ok(estados.some((e) => !sids.has(e.station_id)));
  assert.ok(viajes.some((e) => e.rideable_type === 'scooter'));
  assert.ok(viajes.length > new Set(viajes.map((e) => e.ride_id)).size, 'viajes repetidos');
});

test('exportar eventos: "raw" conserva todo y "procesado" aplica las reglas de la Lambda', async () => {
  await t.llamar('DELETE', '/streaming/eventos');
  await t.llamar('POST', '/streaming/eventos/lote', { cuerpo: { eventos: [viaje(), viaje({ rideable_type: 'scooter' }), estado(), estado({ num_bikes_available: -1 })] } });
  const raw = await t.llamar('POST', '/streaming/exportar', { cuerpo: { formato: 'raw' } });
  assert.equal(raw.status, 201, raw.texto);
  assert.equal(raw.json.filas, 4);
  assert.ok(t.almacen.objetos.has('export_streaming/raw/eventos_citibike.jsonl'));
  const pro = await t.llamar('POST', '/streaming/exportar', { cuerpo: { formato: 'procesado' } });
  assert.deepEqual([pro.json.filas, pro.json.rechazados], [2, 2]);
  const linea = JSON.parse(t.almacen.objetos.get('export_streaming/procesado/procesados.jsonl').cuerpo.toString('utf8').split('\n')[1]);
  assert.ok('minuto_utc' in linea && 'fecha_utc' in linea);
});

test('configuración inválida del simulador y datos para Superset', async () => {
  assert.equal((await t.llamar('POST', '/streaming/fuente', { cuerpo: { escenario: 'promo' } })).status, 400);
  assert.equal((await t.llamar('POST', '/streaming/fuente', { cuerpo: { viajesPorMinuto: 0 } })).status, 400);
  assert.equal((await t.llamar('POST', '/streaming/fuente', { cuerpo: { demoraRebalanceo: 1 } })).status, 400);
  const s = await t.llamar('GET', '/sistema/superset');
  assert.equal(s.status, 200, s.texto);
  assert.ok(s.json.vistas.includes('v_estaciones_criticas'));
  assert.ok(s.json.tablas.includes('viajes_fuente'));
});
