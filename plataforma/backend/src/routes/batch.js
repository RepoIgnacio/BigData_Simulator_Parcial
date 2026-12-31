'use strict';
const express = require('express');
const { AppError, asyncHandler } = require('../errors');
const { validarViajeAgregado } = require('../validators');
const repos = require('../services/repos');
const exportaciones = require('../services/exportaciones');
const controles = require('../services/controles');

const DATASETS = ['viajes', ...Object.keys(exportaciones.MAESTROS)];

function limite(valor) {
  const n = parseInt(valor, 10);
  return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 10;
}

module.exports = function rutasBatch({ pool, config, almacen, requerirClave }) {
  const r = express.Router();

  r.get('/batch/resumen', asyncHandler(async (req, res) => {
    const [conteos, ultimas] = await Promise.all([repos.resumenBatch(pool), repos.ultimasExportaciones(pool, DATASETS, 1)]);
    res.json({ ...conteos, ultimaExportacion: ultimas[0] || null });
  }));

  // Lista para el formulario: estaciones válidas
  r.get('/batch/catalogo', asyncHandler(async (req, res) => {
    const e = await pool.query('SELECT id_estacion AS id, nombre_estacion AS nombre, ciudad FROM estaciones ORDER BY id_estacion');
    res.json({ estaciones: e.rows });
  }));

  // Valores de control del entorno: lo que el estudiante debe obtener con los datos de su periodo
  r.get('/batch/controles', asyncHandler(async (req, res) => {
    res.json(await controles.obtener({ pool, config }));
  }));

  r.get('/batch/archivos', asyncHandler(async (req, res) => {
    res.json(await repos.archivos(pool));
  }));

  // Últimos registros de cualquier tabla del lote: viajes y los maestros
  r.get('/batch/ultimos', asyncHandler(async (req, res) => {
    const out = await repos.ultimos(pool, String(req.query.dataset || 'viajes'), limite(req.query.limite));
    if (!out) throw new AppError(400, `dataset debe ser uno de: ${Object.keys(repos.TABLAS).join(', ')}`);
    res.json(out);
  }));

  // Agregar un viaje a la base fuente. Se exporta en viajes_agregados.csv
  r.post('/batch/viajes', requerirClave, asyncHandler(async (req, res) => {
    const v = validarViajeAgregado(req.body);
    if (!v.ok) throw new AppError(400, 'Datos del viaje no válidos', v.errores);
    const inicio = await repos.estacion(pool, v.valor.id_estacion_inicio);
    if (!inicio) throw new AppError(400, `La estación ${v.valor.id_estacion_inicio} no existe en el maestro`);
    const termino = await repos.estacion(pool, v.valor.id_estacion_termino);
    if (!termino) throw new AppError(400, `La estación ${v.valor.id_estacion_termino} no existe en el maestro`);
    res.status(201).json(await repos.agregarViaje(pool, v.valor, inicio, termino));
  }));

  // Vuelve al lote original: borra lo agregado por los estudiantes (y su archivo en S3, si se puede eliminar)
  r.delete('/batch/agregados', requerirClave, asyncHandler(async (req, res) => {
    const out = await repos.eliminarAgregados(pool);
    await almacen.eliminar(`export_batch/viajes/${repos.ARCHIVO_VIAJES_AGREGADOS}`);
    res.json(out);
  }));

  r.post('/batch/exportar', requerirClave, asyncHandler(async (req, res) => {
    const { dataset = 'todo', formato = 'csv' } = req.body || {};
    res.status(201).json(await exportaciones.exportarBatch({ pool, almacen }, { dataset, formato }));
  }));

  r.get('/batch/exportaciones', asyncHandler(async (req, res) => {
    res.json(await repos.ultimasExportaciones(pool, DATASETS, 15));
  }));

  return r;
};
