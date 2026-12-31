'use strict';

const RE_ESTACION = /^(JC|HB)\d{3}$/;
// Identificador de estación de GBFS: un UUID o, en algunas estaciones nuevas, un número largo
const RE_STATION_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9]{6,20})$/;
const TIPOS_BICICLETA = ['classic_bike', 'electric_bike'];
const TIPOS_USUARIO = ['member', 'casual'];
const TIPOS_EVENTO = ['viaje_iniciado', 'estado_estacion'];

const vacio = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function entero(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

function texto(v, { max = 60 } = {}) {
  const t = String(v).trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

const pad = (n) => String(n).padStart(2, '0');
/** Fecha y hora como las entrega el sistema fuente: AAAA-MM-DD HH:MM:SS */
function formatoFuente(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function fechaLocal(v) {
  const s = String(v).trim();
  return new Date(s.replace(' ', 'T') + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? '' : 'Z'));
}

/**
 * Valida un viaje que agrega el estudiante a la base batch.
 * La existencia de las estaciones se comprueba aparte, contra el maestro.
 */
function validarViajeAgregado(o) {
  const errores = [];
  const v = {};
  const e = o && typeof o === 'object' ? o : {};
  for (const campo of ['id_estacion_inicio', 'id_estacion_termino']) {
    if (vacio(e[campo]) || !RE_ESTACION.test(String(e[campo]).trim())) errores.push(`${campo} debe tener el formato JC001 o HB101`);
    else v[campo] = String(e[campo]).trim();
  }
  const tipo = vacio(e.rideable_type) ? 'classic_bike' : String(e.rideable_type).trim();
  if (!TIPOS_BICICLETA.includes(tipo)) errores.push(`rideable_type debe ser uno de: ${TIPOS_BICICLETA.join(', ')}`);
  else v.rideable_type = tipo;
  const usuario = vacio(e.member_casual) ? 'member' : String(e.member_casual).trim();
  if (!TIPOS_USUARIO.includes(usuario)) errores.push(`member_casual debe ser uno de: ${TIPOS_USUARIO.join(', ')}`);
  else v.member_casual = usuario;
  const dur = vacio(e.duracion_min) ? NaN : entero(e.duracion_min);
  if (Number.isNaN(dur) || dur < 1 || dur > 1440) errores.push('duracion_min debe ser un entero entre 1 y 1440');
  else v.duracion_min = dur;
  if (!vacio(e.started_at)) {
    const f = fechaLocal(e.started_at);
    if (Number.isNaN(f.getTime())) errores.push('started_at no es una fecha válida');
    else v.inicio = f;
  } else {
    v.inicio = new Date();
  }
  return errores.length ? { ok: false, errores } : { ok: true, valor: v };
}

/**
 * Valida un evento de streaming (viaje_iniciado o estado_estacion).
 * Solo exige los tipos de dato: una cantidad negativa, un tipo de bicicleta desconocido o una estación que no existe
 * se aceptan a propósito, para que los estudiantes comprueben que su Lambda o sus consultas los descartan.
 */
function validarEvento(entrada, { parcial = false } = {}) {
  const errores = [];
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const v = {};

  if (!parcial || e.tipo_evento !== undefined) {
    if (!TIPOS_EVENTO.includes(e.tipo_evento)) errores.push(`tipo_evento debe ser uno de: ${TIPOS_EVENTO.join(', ')}`);
    else v.tipo_evento = e.tipo_evento;
  }
  if (e.station_id !== undefined || !parcial) {
    const t = vacio(e.station_id) ? null : texto(e.station_id, { max: 40 });
    if (t === null) errores.push('station_id es obligatorio (hasta 40 caracteres)');
    else v.station_id = t;
  }
  for (const campo of ['num_bikes_available', 'num_ebikes_available', 'num_docks_available', 'is_renting', 'is_returning']) {
    if (e[campo] !== undefined) {
      if (vacio(e[campo])) v[campo] = null;
      else {
        const n = typeof e[campo] === 'boolean' ? Number(e[campo]) : entero(e[campo]);
        if (Number.isNaN(n) || Math.abs(n) > 100000) errores.push(`${campo} debe ser un número entero`);
        else v[campo] = n;
      }
    }
  }
  for (const campo of ['ride_id', 'rideable_type', 'member_casual']) {
    if (e[campo] !== undefined) {
      if (vacio(e[campo])) v[campo] = null;
      else {
        const t = texto(e[campo], { max: 40 });
        if (t === null) errores.push(`${campo} es demasiado largo`);
        else v[campo] = t;
      }
    }
  }
  if (!parcial && v.tipo_evento === 'estado_estacion') {
    for (const campo of ['num_bikes_available', 'num_docks_available']) {
      if (v[campo] === undefined || v[campo] === null) errores.push(`${campo} es obligatorio en un estado de estación`);
    }
  }
  // Se acepta evento_utc o los nombres de GBFS: last_reported (segundos epoch) y started_at
  let ts = e.evento_utc !== undefined ? e.evento_utc : e.started_at !== undefined ? e.started_at : e.last_reported;
  if (typeof ts === 'number' || (typeof ts === 'string' && /^\d{9,10}$/.test(ts))) ts = Number(ts) * 1000;
  if (ts !== undefined && !vacio(ts)) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) errores.push('evento_utc debe ser una fecha ISO válida');
    else v.evento_utc = d.toISOString();
  } else if (!parcial) {
    v.evento_utc = new Date().toISOString();
  }
  return errores.length ? { ok: false, errores } : { ok: true, valor: v };
}

module.exports = {
  RE_ESTACION, RE_STATION_ID, TIPOS_BICICLETA, TIPOS_USUARIO, TIPOS_EVENTO,
  validarViajeAgregado, validarEvento, formatoFuente, entero,
};
