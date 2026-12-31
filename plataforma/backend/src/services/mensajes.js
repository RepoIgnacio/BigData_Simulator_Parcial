'use strict';
/**
 * Forma de los eventos de streaming en cada etapa del recorrido:
 *   evento de la base  ->  mensaje "raw" (lo que se envía a Kinesis)  ->  línea "procesada" (la salida de la Lambda)
 * Los estados de estación usan los nombres del feed GBFS station_status (last_reported en segundos epoch).
 * La función procesarMensaje replica las reglas de lambda_function.py, la que reciben los estudiantes.
 */
const { RE_STATION_ID, TIPOS_BICICLETA, TIPOS_USUARIO, TIPOS_EVENTO } = require('../validators');

const RE_RIDE_ID = /^[0-9A-F]{16}$/;
const MAX_EPOCH = 253402300799; // 9999-12-31 23:59:59 UTC, el máximo que acepta Python
const isoZ = (v) => new Date(v).toISOString();

/** Evento de la base a mensaje raw. */
function aMensaje(e) {
  const m = { tipo_evento: e.tipo_evento, station_id: e.station_id ?? null };
  if (e.tipo_evento === 'viaje_iniciado') {
    Object.assign(m, {
      ride_id: e.ride_id ?? null, rideable_type: e.rideable_type ?? null, member_casual: e.member_casual ?? null,
      started_at: isoZ(e.evento_utc),
    });
  } else {
    Object.assign(m, {
      num_bikes_available: e.num_bikes_available ?? null, num_ebikes_available: e.num_ebikes_available ?? null,
      num_docks_available: e.num_docks_available ?? null, is_renting: e.is_renting ?? null, is_returning: e.is_returning ?? null,
      last_reported: Math.floor(new Date(e.evento_utc).getTime() / 1000),
    });
  }
  m.ingesta_utc = e.ingesta_utc ? isoZ(e.ingesta_utc) : isoZ(Date.now());
  return m;
}

function entero(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  throw new Error('no es un entero');
}

const pad = (n) => String(n).padStart(2, '0');

/** Isoformat de Python: sin fracción si los microsegundos son 0 y con 6 dígitos si no. */
function isoPython(d) {
  const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  const ms = d.getUTCMilliseconds();
  return `${base}${ms ? `.${String(ms).padStart(3, '0')}000` : ''}+00:00`;
}

/** Aplica las reglas de la Lambda. Devuelve el objeto procesado o lanza un Error si el registro se rechaza. */
function procesarMensaje(m) {
  if (!m || typeof m !== 'object') throw new Error('mensaje inválido');
  const tipo = m.tipo_evento;
  if (!TIPOS_EVENTO.includes(tipo)) throw new Error('tipo_evento no permitido');
  if (typeof m.station_id !== 'string' || !RE_STATION_ID.test(m.station_id)) throw new Error('station_id inválido');
  const salida = {
    tipo_evento: tipo, station_id: m.station_id, ride_id: null, rideable_type: null, member_casual: null,
    num_bikes_available: null, num_ebikes_available: null, num_docks_available: null, is_renting: null, is_returning: null,
  };
  let fecha;
  if (tipo === 'viaje_iniciado') {
    if (typeof m.ride_id !== 'string' || !RE_RIDE_ID.test(m.ride_id)) throw new Error('ride_id inválido');
    if (!TIPOS_BICICLETA.includes(m.rideable_type)) throw new Error('rideable_type inválido');
    if (!TIPOS_USUARIO.includes(m.member_casual)) throw new Error('member_casual inválido');
    fecha = new Date(m.started_at);
    if (typeof m.started_at !== 'string' || Number.isNaN(fecha.getTime()) || !/(Z|[+-]\d{2}:?\d{2})$/.test(m.started_at)) {
      throw new Error('fecha inválida o sin zona horaria');
    }
    Object.assign(salida, { ride_id: m.ride_id, rideable_type: m.rideable_type, member_casual: m.member_casual });
  } else {
    const bicis = entero(m.num_bikes_available);
    const elec = entero(m.num_ebikes_available);
    const anclajes = entero(m.num_docks_available);
    if (bicis < 0 || elec < 0 || anclajes < 0) throw new Error('cantidad negativa');
    if (elec > bicis) throw new Error('más eléctricas que bicicletas');
    const renta = entero(m.is_renting);
    const devuelve = entero(m.is_returning);
    if (![0, 1].includes(renta) || ![0, 1].includes(devuelve)) throw new Error('is_renting o is_returning inválido');
    const t = entero(m.last_reported);
    if (t <= 0 || t > MAX_EPOCH) throw new Error('last_reported inválido');
    fecha = new Date(t * 1000);
    Object.assign(salida, {
      num_bikes_available: bicis, num_ebikes_available: elec, num_docks_available: anclajes, is_renting: renta, is_returning: devuelve,
    });
  }
  const f = `${fecha.getUTCFullYear()}-${pad(fecha.getUTCMonth() + 1)}-${pad(fecha.getUTCDate())}`;
  const h = `${pad(fecha.getUTCHours())}:${pad(fecha.getUTCMinutes())}:${pad(fecha.getUTCSeconds())}`;
  Object.assign(salida, { fecha_utc: f, hora_utc: h, minuto_utc: `${f} ${h.slice(0, 5)}`, evento_utc: isoPython(fecha), ingesta_utc: m.ingesta_utc ?? null });
  return salida;
}

module.exports = { aMensaje, procesarMensaje, isoPython };
