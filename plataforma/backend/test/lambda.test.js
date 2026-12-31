'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { procesarMensaje, aMensaje } = require('../src/services/mensajes');

const LAMBDA_DIR = path.join(__dirname, '..', '..', 'frontend', 'public', 'insumos', 'streaming');
const SID = '782dd21c-d751-50fd-baa5-0ffb8a6c5c89';

const viaje = (m = {}) => ({
  tipo_evento: 'viaje_iniciado', station_id: SID, ride_id: '6B10405DA9D9A760', rideable_type: 'electric_bike',
  member_casual: 'member', started_at: '2026-05-04T12:05:32.350Z', ingesta_utc: '2026-05-04T12:05:32.900Z', ...m,
});
const estado = (m = {}) => ({
  tipo_evento: 'estado_estacion', station_id: SID, num_bikes_available: 12, num_ebikes_available: 7, num_docks_available: 48,
  is_renting: 1, is_returning: 1, last_reported: 1777896332, ingesta_utc: '2026-05-04T12:05:33.100Z', ...m,
});

test('reglas de la Lambda en JavaScript (las mismas que lambda_function.py)', () => {
  const v = procesarMensaje(viaje());
  assert.equal(v.minuto_utc, '2026-05-04 12:05');
  assert.equal(v.evento_utc, '2026-05-04T12:05:32.350000+00:00');
  assert.equal(v.num_bikes_available, null);
  const s = procesarMensaje(estado());
  assert.equal(s.evento_utc, '2026-05-04T12:05:32+00:00');
  assert.equal(s.num_docks_available, 48);
  assert.equal(procesarMensaje(estado({ num_bikes_available: '3', num_ebikes_available: '0' })).num_bikes_available, 3);
  for (const malo of [viaje({ rideable_type: 'scooter' }), viaje({ member_casual: 'otro' }), viaje({ ride_id: 'abc' }), viaje({ ride_id: null }),
    viaje({ station_id: 'HB102' }), viaje({ started_at: '2026-05-04T12:00:00' }), viaje({ started_at: 'no' }),
    estado({ num_bikes_available: -1 }), estado({ num_ebikes_available: 13 }), estado({ num_docks_available: 1.5 }),
    estado({ is_renting: true }), estado({ is_returning: 2 }), estado({ last_reported: 0 }), estado({ last_reported: 1e13 }),
    estado({ num_bikes_available: null }), { tipo_evento: 'otro', station_id: SID }]) {
    assert.throws(() => procesarMensaje(malo), Error, JSON.stringify(malo));
  }
});

test('aMensaje: estado de estación con last_reported en segundos epoch y viaje con started_at en ISO', () => {
  const s = aMensaje({ tipo_evento: 'estado_estacion', station_id: SID, num_bikes_available: 1, num_ebikes_available: 0, num_docks_available: 5, is_renting: 1, is_returning: 1, evento_utc: '2026-05-04T12:05:32.999Z' });
  assert.equal(s.last_reported, 1777896332);
  const v = aMensaje({ tipo_evento: 'viaje_iniciado', station_id: SID, ride_id: 'X', rideable_type: 'classic_bike', member_casual: 'casual', evento_utc: '2026-05-04T12:05:32.350Z' });
  assert.equal(v.started_at, '2026-05-04T12:05:32.350Z');
});

// Comprueba que lambda_function.py (la que reciben los estudiantes) y el exportador de la aplicación
// producen exactamente el mismo resultado. Se omite si no hay Python disponible.
test('lambda_function.py y la aplicación procesan igual los mismos mensajes', (ctx) => {
  const python = ['python', 'python3'].find((p) => spawnSync(p, ['--version']).status === 0);
  if (!python) return ctx.skip('Python no está disponible');
  const casos = [
    viaje(), viaje({ rideable_type: 'scooter' }), viaje({ ride_id: null }), viaje({ started_at: '2026-05-04T12:05:32Z' }),
    viaje({ started_at: '2026-05-04T08:05:32.5-04:00' }), viaje({ started_at: '2026-05-04T12:05:32' }), viaje({ member_casual: 'casual', rideable_type: 'classic_bike' }),
    viaje({ station_id: 'no-es-uuid' }), viaje({ started_at: undefined }), viaje({ station_id: '1844599666569043966' }), viaje({ station_id: '12345' }),
    estado(), estado({ num_bikes_available: 0, num_ebikes_available: 0 }), estado({ num_bikes_available: -1 }), estado({ num_ebikes_available: 20 }),
    estado({ num_docks_available: '9' }), estado({ num_docks_available: 2.5 }), estado({ is_renting: 0 }), estado({ is_renting: true }),
    estado({ last_reported: 0 }), estado({ last_reported: 1e13 }), estado({ last_reported: '1777896332' }), estado({ num_ebikes_available: undefined }),
    { tipo_evento: 'otro' }, { tipo_evento: 'estado_estacion' },
  ];
  const registros = casos.map((c, i) => ({ recordId: `r${i}`, data: Buffer.from(JSON.stringify(c) + '\n').toString('base64') }));
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(LAMBDA_DIR)})
import lambda_function
ev = json.load(sys.stdin)
out = lambda_function.lambda_handler(ev, None)
print(json.dumps(out))
`;
  const r = spawnSync(python, ['-c', script], { input: JSON.stringify({ records: registros }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const salida = JSON.parse(r.stdout.trim().split('\n').pop()).records;
  casos.forEach((c, i) => {
    let esperado = null;
    try { esperado = procesarMensaje(c); } catch (_) { /* rechazado */ }
    const py = salida[i];
    if (esperado === null) assert.equal(py.result, 'ProcessingFailed', `caso ${i}: ${JSON.stringify(c)}`);
    else {
      assert.equal(py.result, 'Ok', `caso ${i}: ${JSON.stringify(c)}`);
      assert.deepEqual(JSON.parse(Buffer.from(py.data, 'base64').toString()), esperado, `caso ${i}`);
    }
  });
});

test('prueba_firehose.json da los resultados que indica la guía', (ctx) => {
  const python = ['python', 'python3'].find((p) => spawnSync(p, ['--version']).status === 0);
  if (!python) return ctx.skip('Python no está disponible');
  const evento = fs.readFileSync(path.join(LAMBDA_DIR, 'prueba_firehose.json'), 'utf8');
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(LAMBDA_DIR)})
import lambda_function
print(json.dumps(lambda_function.lambda_handler(json.load(sys.stdin), None)))
`;
  const r = spawnSync(python, ['-c', script], { input: evento, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const res = Object.fromEntries(JSON.parse(r.stdout.trim().split('\n').pop()).records.map((x) => [x.recordId, x.result]));
  assert.deepEqual(res, { r1: 'Ok', r2: 'ProcessingFailed', r3: 'Ok', r4: 'Ok', r5: 'ProcessingFailed' });
});
