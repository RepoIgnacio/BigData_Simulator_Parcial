'use strict';
const crypto = require('crypto');
const express = require('express');
const { AppError, asyncHandler } = require('../errors');
const { validarEvento } = require('../validators');
const repos = require('../services/repos');
const exportaciones = require('../services/exportaciones');
const { aMensaje } = require('../services/mensajes');

function limite(valor, max = 100) {
  const n = parseInt(valor, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : 10;
}

function idDe(req) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new AppError(400, 'id no válido');
  return id;
}

/** ride_id para los viajes creados a mano que no lo traen: 16 caracteres hexadecimales, como los del sistema. */
function rideIdManual() {
  return crypto.randomBytes(8).toString('hex').toUpperCase();
}

/** Completa lo que el sistema siempre envía: ride_id de los viajes e is_renting / is_returning de los estados. */
function completar(datos) {
  if (datos.tipo_evento === 'viaje_iniciado' && !datos.ride_id) datos.ride_id = rideIdManual();
  if (datos.tipo_evento === 'estado_estacion') {
    if (datos.is_renting === undefined) datos.is_renting = 1;
    if (datos.is_returning === undefined) datos.is_returning = 1;
  }
  return datos;
}

module.exports = function rutasStreaming({ pool, almacen, fuente, kinesis, requerirClave }) {
  const r = express.Router();

  async function publicarSiCorresponde(eventos, solicitado) {
    const publicar = solicitado === undefined ? fuente.publicarKinesis : !!solicitado;
    if (!publicar) return { publicado: false };
    const conIngesta = eventos.map((e) => ({ ...e, ingesta_utc: new Date().toISOString() }));
    const res = await fuente.publicarEventos(conIngesta);
    return { publicado: res.fallidos === 0, confirmados: res.confirmados.length, fallidos: res.fallidos, error: res.ultimoError, stream: fuente.stream };
  }

  r.get('/streaming/eventos', asyncHandler(async (req, res) => {
    res.json(await repos.ultimosEventos(pool, limite(req.query.limite)));
  }));

  // El productor de CloudShell lee de aquí y envía a Kinesis. Devuelve mensajes con la forma que espera la Lambda.
  r.get('/streaming/feed', asyncHandler(async (req, res) => {
    const despues = req.query.despues === 'ultimo' ? await repos.ultimoIdEvento(pool) : Math.max(0, parseInt(req.query.despues, 10) || 0);
    const eventos = await repos.feed(pool, despues, limite(req.query.limite || 200, 500));
    res.json({
      ultimoId: eventos.length ? eventos[eventos.length - 1].id : despues,
      fuente: fuente.estado().modo,
      eventos: eventos.map((e) => ({ id: e.id, mensaje: aMensaje(e) })),
    });
  }));

  r.get('/streaming/eventos/:id', asyncHandler(async (req, res) => {
    const e = await repos.obtenerEvento(pool, idDe(req));
    if (!e) throw new AppError(404, 'Evento no encontrado');
    res.json(e);
  }));

  r.post('/streaming/eventos', requerirClave, asyncHandler(async (req, res) => {
    const v = validarEvento(req.body);
    if (!v.ok) throw new AppError(400, 'Datos del evento no válidos', v.errores);
    const datos = completar({ ...v.valor, origen: 'manual' });
    const [evento] = await repos.insertarEventos(pool, [datos]);
    const kin = await publicarSiCorresponde([evento], req.body.publicar);
    res.status(201).json({ evento: (await repos.obtenerEvento(pool, evento.id)) || evento, kinesis: kin });
  }));

  r.put('/streaming/eventos/:id', requerirClave, asyncHandler(async (req, res) => {
    const id = idDe(req);
    const v = validarEvento(req.body, { parcial: true });
    if (!v.ok) throw new AppError(400, 'Datos del evento no válidos', v.errores);
    const actualizado = await repos.actualizarEvento(pool, id, v.valor);
    if (!actualizado) throw new AppError(404, 'Evento no encontrado');
    const kin = await publicarSiCorresponde([actualizado], req.body.publicar);
    res.json({ evento: (await repos.obtenerEvento(pool, id)) || actualizado, kinesis: kin });
  }));

  r.delete('/streaming/eventos/:id', requerirClave, asyncHandler(async (req, res) => {
    if (!(await repos.eliminarEvento(pool, idDe(req)))) throw new AppError(404, 'Evento no encontrado');
    res.json({ eliminado: true });
  }));

  r.delete('/streaming/eventos', requerirClave, asyncHandler(async (req, res) => {
    res.json({ eliminados: await repos.vaciarEventos(pool) });
  }));

  // Endpoint para que Lambda, un script o cualquier servicio envíe eventos a la aplicación
  r.post('/streaming/eventos/lote', requerirClave, asyncHandler(async (req, res) => {
    const lista = Array.isArray(req.body) ? req.body : req.body && req.body.eventos;
    if (!Array.isArray(lista) || lista.length === 0) throw new AppError(400, "Se espera un arreglo 'eventos' con al menos un evento");
    if (lista.length > 500) throw new AppError(413, 'El máximo es de 500 eventos por solicitud');
    const validos = [];
    const errores = [];
    lista.forEach((e, i) => {
      const v = validarEvento(e);
      if (v.ok) validos.push(completar({ ...v.valor, origen: 'api' }));
      else errores.push({ indice: i, errores: v.errores });
    });
    const guardados = validos.length ? await repos.insertarEventos(pool, validos) : [];
    const kin = guardados.length ? await publicarSiCorresponde(guardados, req.body && req.body.publicar) : { publicado: false };
    res.status(errores.length && !guardados.length ? 400 : 201).json({ recibidos: lista.length, guardados: guardados.length, rechazados: errores.length, errores: errores.slice(0, 20), kinesis: kin });
  }));

  r.get('/streaming/resumen', asyncHandler(async (req, res) => {
    res.json(await repos.resumenStreaming(pool));
  }));

  r.get('/streaming/estaciones-criticas', asyncHandler(async (req, res) => {
    const q = await pool.query(
      `SELECT id_estacion, nombre_estacion, ciudad, capacidad, bicicletas, anclajes_libres, umbral_vacia, umbral_llena, estado
       FROM v_estaciones_criticas ORDER BY bicicletas, id_estacion LIMIT $1`, [limite(req.query.limite, 100)]);
    res.json(q.rows);
  }));

  // Estaciones del maestro con su station_id: sirve para crear eventos a mano
  r.get('/streaming/estaciones', asyncHandler(async (req, res) => {
    const q = await pool.query('SELECT id_estacion, station_id, nombre_estacion, capacidad FROM estaciones ORDER BY id_estacion');
    res.json(q.rows);
  }));

  r.get('/streaming/estado', (req, res) => res.json(fuente.estado()));

  r.post('/streaming/fuente', requerirClave, asyncHandler(async (req, res) => {
    res.json(await fuente.configurar(req.body || {}));
  }));

  // Vuelve las estaciones a las bicicletas con que termina el histórico batch
  r.post('/streaming/reiniciar', requerirClave, asyncHandler(async (req, res) => {
    const eliminados = await repos.vaciarEventos(pool);
    await fuente.reiniciarEstaciones();
    res.json({ eventosEliminados: eliminados, estacionesRestablecidas: true });
  }));

  r.get('/streaming/kinesis', requerirClave, asyncHandler(async (req, res) => {
    res.json(await kinesis.estado({ stream: fuente.stream, region: fuente.region }));
  }));

  r.post('/streaming/exportar', requerirClave, asyncHandler(async (req, res) => {
    const { formato = 'procesado' } = req.body || {};
    res.status(201).json(await exportaciones.exportarEventos({ pool, almacen }, { formato }));
  }));

  r.get('/streaming/exportaciones', asyncHandler(async (req, res) => {
    res.json(await repos.ultimasExportaciones(pool, ['eventos'], 10));
  }));

  return r;
};
