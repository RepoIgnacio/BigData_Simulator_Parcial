/* Página de procesamiento streaming: caso Citi Bike (Jersey City y Hoboken), evaluación parcial 3 */
(function () {
  'use strict';
  const { el, $, api, accion, aviso, fmtNum, fmtUtc, cajaUri, tablaVacia, bloqueCodigo, seccionSuperset, mensajeDeError } = window.Centro;

  const MODOS = { detenido: 'Detenida', simulador: 'Simulador' };
  const ETIQUETA_ESTADO = { 'Vacía': 'roja', 'Por vaciarse': 'amarilla', 'Llena': 'morada', 'Por llenarse': '' };
  let formularioCargado = false;
  let ocupado = false;
  let porStationId = new Map();

  // ------------------------------------------------------------------ estado
  function pintarEstado(est, res) {
    $('#s-modo').textContent = MODOS[est.modo] || est.modo;
    $('#s-total').textContent = fmtNum(res.total);
    $('#s-tipos').textContent = `${fmtNum(res.viajes)} · ${fmtNum(res.estados)}`;
    $('#s-publicados').textContent = fmtNum(res.publicados);
    $('#s-vaciarse').textContent = fmtNum(res.porVaciarse);
    $('#s-llenarse').textContent = fmtNum(res.porLlenarse);
    $('#s-simulacion').textContent = `${fmtNum(est.contadores.sinBicicleta)} · ${fmtNum(est.contadores.rebalanceos)}`;
    $('#s-ultimo').textContent = res.ultimoEvento ? fmtUtc(res.ultimoEvento) : 'sin eventos';
    const avisos = [];
    if (est.ultimoError) avisos.push(el('div', { class: 'nota peligro' }, el('strong', { texto: 'Fuente: ' }), est.ultimoError));
    if (est.ultimoErrorKinesis) {
      avisos.push(el('div', { class: 'nota peligro' }, el('strong', { texto: 'Kinesis: ' }), est.ultimoErrorKinesis,
        el('br'), el('span', { class: 'pequeno', texto: 'Revisa que el flujo exista y esté Activo, que el nombre y la región coincidan, y que el rol del laboratorio permita escribir. Si el permiso está bloqueado, informa al docente sin modificar IAM.' })));
    }
    $('#aviso-error').replaceChildren(...avisos);
    if (!formularioCargado) cargarFormulario(est);
  }

  function cargarFormulario(est) {
    $('#c-modo').value = est.modo;
    $('#c-vpm').value = est.viajesPorMinuto;
    $('#c-demora').value = est.demoraRebalanceo;
    $('#c-escenario').value = est.escenario;
    $('#c-defectos').checked = est.defectos;
    $('#c-publicar').checked = est.publicarKinesis;
    $('#c-stream').value = est.stream;
    $('#c-region').value = est.region;
    formularioCargado = true;
  }

  // ------------------------------------------------------------------ tabla de eventos
  const celda = (v, num) => el('td', { class: num ? 'num' : '', texto: v === null || v === undefined ? '—' : String(v) });
  const estacionDe = (sid) => {
    const e = porStationId.get(sid);
    return e ? el('span', { title: `${e.nombre_estacion} · ${sid}`, texto: e.id_estacion }) : el('span', { class: 'negativo', title: sid || '', texto: 'desconocida' });
  };

  function pintarEventos(filas) {
    const tb = $('#tb-eventos');
    if (!filas.length) return tablaVacia(tb, 13, 'Aún no hay eventos. Inicia el simulador o crea uno a mano.');
    tb.replaceChildren(...filas.map((e) => {
      const viaje = e.tipo_evento === 'viaje_iniciado';
      const neg = (v) => v !== null && v < 0;
      const tipoRaro = viaje && !['classic_bike', 'electric_bike'].includes(e.rideable_type);
      return el('tr', null,
        celda(e.id, true),
        el('td', null, el('span', { class: 'etiqueta ' + (viaje ? '' : 'morada'), texto: viaje ? 'viaje' : 'estado' })),
        el('td', null, estacionDe(e.station_id)),
        el('td', { class: 'mono', texto: e.ride_id || '—' }),
        el('td', { class: tipoRaro ? 'negativo' : '', texto: e.rideable_type || '—' }),
        celda(e.member_casual),
        el('td', { class: 'num' + (neg(e.num_bikes_available) ? ' negativo' : ''), texto: e.num_bikes_available === null ? '—' : String(e.num_bikes_available) }),
        el('td', { class: 'num' + (e.num_ebikes_available !== null && e.num_ebikes_available > e.num_bikes_available ? ' negativo' : ''), texto: e.num_ebikes_available === null ? '—' : String(e.num_ebikes_available) }),
        celda(e.num_docks_available, true),
        el('td', { class: 'mono', texto: e.evento_utc.slice(11, 23) }),
        el('td', null, el('span', { class: 'etiqueta ' + (e.origen === 'manual' ? 'amarilla' : ''), texto: e.origen })),
        el('td', null, e.publicado ? el('span', { class: 'etiqueta verde', texto: 'publicado' }) : el('span', { class: 'pequeno', texto: 'no' })),
        el('td', null,
          el('button', { type: 'button', class: 'secundario chico', texto: 'Editar', 'aria-label': `Editar evento ${e.id}`, onclick: () => abrirEdicion(e) }), ' ',
          el('button', { type: 'button', class: 'peligro chico', texto: 'Eliminar', 'aria-label': `Eliminar evento ${e.id}`, onclick: (ev) => eliminar(ev.currentTarget, e) })));
    }));
  }

  function pintarCritico(filas) {
    const tb = $('#tb-critico');
    if (!filas.length) return tablaVacia(tb, 8, 'Ninguna estación fuera de sus umbrales todavía.');
    tb.replaceChildren(...filas.map((f) => el('tr', null,
      celda(f.id_estacion), celda(f.nombre_estacion), celda(f.ciudad), celda(f.bicicletas, true), celda(f.anclajes_libres, true),
      celda(f.umbral_vacia, true), celda(f.umbral_llena, true),
      el('td', null, el('span', { class: 'etiqueta ' + (ETIQUETA_ESTADO[f.estado] ?? ''), texto: f.estado })))));
  }

  function pintarHistorial(filas) {
    const tb = $('#tb-historial');
    if (!filas || !filas.length) return tablaVacia(tb, 4, 'Todavía no has exportado nada.');
    tb.replaceChildren(...filas.map((f) => el('tr', null,
      el('td', { texto: fmtUtc(f.creado_en) }),
      el('td', null, el('span', { class: 'etiqueta', texto: f.formato === 'raw' ? 'ORIGINAL' : 'PROCESADO' })),
      el('td', { class: 'num', texto: fmtNum(f.filas) }),
      el('td', { class: 'mono', texto: f.s3_uri }))));
  }

  async function refrescar() {
    if (ocupado) return;
    ocupado = true;
    try {
      const [est, res, evs, crit] = await Promise.all([api('/streaming/estado'), api('/streaming/resumen'), api('/streaming/eventos?limite=10'), api('/streaming/estaciones-criticas?limite=15')]);
      pintarEstado(est, res);
      pintarEventos(evs);
      pintarCritico(crit);
      pintarHistorial(res.ultimasExportaciones);
    } catch (err) {
      $('#s-modo').textContent = 'Sin respuesta';
    } finally {
      ocupado = false;
    }
  }

  // ------------------------------------------------------------------ fuente
  $('#frm-fuente').addEventListener('submit', (ev) => {
    ev.preventDefault();
    accion(ev.currentTarget.querySelector('button[type="submit"]'), async () => {
      const est = await api('/streaming/fuente', {
        metodo: 'POST', auth: true,
        cuerpo: {
          modo: $('#c-modo').value, viajesPorMinuto: Number($('#c-vpm').value), demoraRebalanceo: Number($('#c-demora').value),
          escenario: $('#c-escenario').value, defectos: $('#c-defectos').checked, publicarKinesis: $('#c-publicar').checked,
          stream: $('#c-stream').value.trim(), region: $('#c-region').value.trim(),
        },
      });
      aviso(`Configuración aplicada. Fuente: ${MODOS[est.modo]}.`, 'ok');
      formularioCargado = false;
      await refrescar();
    });
  });

  $('#btn-kinesis').addEventListener('click', (ev) => accion(ev.currentTarget, async () => {
    const r = await api('/streaming/kinesis', { auth: true });
    const caja = $('#resultado-kinesis');
    if (r.existe) caja.replaceChildren(el('div', { class: r.estado === 'ACTIVE' ? 'nota ok' : 'nota' }, `El flujo existe. Estado: ${r.estado}. Shards abiertos: ${r.shards}.`));
    else caja.replaceChildren(el('div', { class: 'nota peligro' }, 'No se pudo acceder al flujo: ', r.error,
      el('br'), el('span', { class: 'pequeno', texto: 'Si el error es ResourceNotFoundException, crea el flujo en Kinesis o corrige el nombre y la región.' })));
  }));

  $('#btn-reiniciar').addEventListener('click', (ev) => accion(ev.currentTarget, async () => {
    if (!window.confirm('Se borrarán todos los eventos y las estaciones volverán a las bicicletas con que terminó el histórico. ¿Continuar?')) return;
    const r = await api('/streaming/reiniciar', { metodo: 'POST', auth: true });
    aviso(`Reiniciado: ${fmtNum(r.eventosEliminados)} eventos eliminados y estaciones restablecidas`, 'ok');
    await refrescar();
  }));

  // ------------------------------------------------------------------ CRUD
  const aIsoUtc = (valor) => (valor ? (valor.length === 16 ? valor + ':00' : valor) + 'Z' : undefined);
  const numOVacio = (sel) => ($(sel).value === '' ? '' : Number($(sel).value));

  function ajustarFormulario() {
    const tipo = $('#e-tipo').value;
    for (const d of document.querySelectorAll('#frm-evento [data-solo]')) {
      d.hidden = d.dataset.solo !== tipo;
      for (const i of d.querySelectorAll('input')) i.required = !d.hidden && i.id !== 'e-tipo-bici';
    }
  }
  $('#e-tipo').addEventListener('change', ajustarFormulario);

  function avisarKinesis(r, base) {
    if (r.kinesis && r.kinesis.publicado) aviso(`${base} y publicado en Kinesis (${r.kinesis.stream}).`, 'ok');
    else if (r.kinesis && r.kinesis.error) aviso(`${base}, pero Kinesis falló: ${r.kinesis.error}`, 'error');
    else aviso(`${base}.`, 'ok');
  }

  $('#frm-evento').addEventListener('submit', (ev) => {
    ev.preventDefault();
    accion(ev.currentTarget.querySelector('button[type="submit"]'), async () => {
      const tipo = $('#e-tipo').value;
      const cuerpo = { tipo_evento: tipo, station_id: $('#e-estacion').value };
      if (tipo === 'estado_estacion') {
        cuerpo.num_bikes_available = Number($('#e-bicis').value);
        cuerpo.num_ebikes_available = Number($('#e-elec').value);
        cuerpo.num_docks_available = Number($('#e-anclajes').value);
      } else {
        cuerpo.rideable_type = $('#e-tipo-bici').value.trim();
        cuerpo.member_casual = $('#e-usuario').value;
      }
      const hora = aIsoUtc($('#e-hora').value);
      if (hora) cuerpo.evento_utc = hora;
      if ($('#e-publicar').checked) cuerpo.publicar = true;
      const r = await api('/streaming/eventos', { metodo: 'POST', cuerpo, auth: true });
      avisarKinesis(r, `Evento ${r.evento.id} creado`);
      await refrescar();
    });
  });

  function abrirEdicion(e) {
    const viaje = e.tipo_evento === 'viaje_iniciado';
    $('#ed-id').value = e.id;
    $('#ed-tipo').value = e.tipo_evento;
    $('#ed-estado').hidden = viaje;
    $('#ed-viaje').hidden = !viaje;
    $('#ed-bicis').value = e.num_bikes_available ?? '';
    $('#ed-elec').value = e.num_ebikes_available ?? '';
    $('#ed-anclajes').value = e.num_docks_available ?? '';
    $('#ed-tipo-bici').value = e.rideable_type || '';
    $('#ed-usuario').value = e.member_casual || '';
    $('#ed-hora').value = e.evento_utc.slice(0, 19);
    $('#ed-publicar').checked = false;
    $('#dlg-editar').showModal();
  }
  $('#ed-cancelar').addEventListener('click', () => $('#dlg-editar').close());

  $('#frm-editar').addEventListener('submit', (ev) => {
    ev.preventDefault();
    accion(ev.currentTarget.querySelector('button[type="submit"]'), async () => {
      const id = $('#ed-id').value;
      const viaje = $('#ed-tipo').value === 'viaje_iniciado';
      const cuerpo = { evento_utc: aIsoUtc($('#ed-hora').value) };
      if (viaje) {
        cuerpo.rideable_type = $('#ed-tipo-bici').value.trim();
        cuerpo.member_casual = $('#ed-usuario').value.trim();
      } else {
        cuerpo.num_bikes_available = numOVacio('#ed-bicis');
        cuerpo.num_ebikes_available = numOVacio('#ed-elec');
        cuerpo.num_docks_available = numOVacio('#ed-anclajes');
      }
      if ($('#ed-publicar').checked) cuerpo.publicar = true;
      try {
        const r = await api(`/streaming/eventos/${id}`, { metodo: 'PUT', cuerpo, auth: true });
        $('#dlg-editar').close();
        avisarKinesis(r, `Evento ${id} actualizado`);
        await refrescar();
      } catch (err) {
        const m = mensajeDeError(err);
        if (m) aviso(m, 'error');
      }
    });
  });

  async function eliminar(boton, e) {
    const est = porStationId.get(e.station_id);
    if (!window.confirm(`¿Eliminar el evento ${e.id} (${e.tipo_evento}, ${est ? est.id_estacion : 'estación desconocida'})?`)) return;
    await accion(boton, async () => {
      await api(`/streaming/eventos/${e.id}`, { metodo: 'DELETE', auth: true });
      aviso(`Evento ${e.id} eliminado`, 'ok');
      await refrescar();
    });
  }

  // ------------------------------------------------------------------ exportar
  async function exportar(formato) {
    const r = await api('/streaming/exportar', { metodo: 'POST', cuerpo: { formato }, auth: true });
    const rechazados = r.rechazados ? ` (${fmtNum(r.rechazados)} descartados por las reglas de la Lambda)` : '';
    $('#resultado-export').replaceChildren(cajaUri(r.s3_uri), el('p', { class: 'pequeno', texto: `${fmtNum(r.filas)} eventos exportados${rechazados}.` }));
    aviso('Exportación lista en S3', 'ok');
    await refrescar();
  }
  $('#btn-exp-proc').addEventListener('click', (ev) => accion(ev.currentTarget, () => exportar('procesado')));
  $('#btn-exp-raw').addEventListener('click', (ev) => accion(ev.currentTarget, () => exportar('raw')));

  // ------------------------------------------------------------------ archivos, productor e integración
  const ARCHIVOS = [
    ['productor_citibike.py', 'Productor para CloudShell: lee los eventos de este centro de datos y los envía a Kinesis.'],
    ['lambda_function.py', 'Función Lambda que valida y transforma cada evento.'],
    ['prueba_firehose.json', 'Evento de prueba para la Lambda: cinco registros, algunos inválidos a propósito.'],
    ['crear_tabla_procesados.sql', 'Tabla de Athena sobre los eventos que entrega Firehose, con sus particiones.'],
    ['control.sql', 'Consulta de control de la entrega en Athena.'],
    ['consulta_viajes.sql', 'Viajes por minuto, uno por ride_id, cruzando con el maestro de estaciones.'],
    ['consulta_estaciones.sql', 'Estaciones vacías, por vaciarse, llenas o por llenarse, cruzando con los parámetros del parcial 2.'],
  ];

  function pintarArchivos() {
    $('#descargas').replaceChildren(...ARCHIVOS.map(([nombre, desc]) => el('div', { class: 'descarga' },
      el('span', { class: 'nombre', texto: nombre }), el('span', { class: 'desc', texto: desc }),
      el('a', { class: 'boton secundario chico', href: `insumos/streaming/${nombre}`, download: nombre, texto: 'Descargar' }))));
    const origen = location.origin;
    const cmd = `source ~/venv_bigdata/bin/activate
python ~/productor_citibike.py --prueba --segundos 20 --fuente ${origen}
python ~/productor_citibike.py --stream citibike-stream --region us-east-1 --segundos 300 --fuente ${origen}`;
    $('#bloque-productor').replaceChildren(
      el('p', { class: 'pequeno', texto: 'La primera orden solo muestra los eventos (modo prueba). La segunda los envía a tu flujo de Kinesis. La fuente debe estar iniciada y la dirección debe ser alcanzable desde CloudShell (por eso usa la IP pública de esta instancia).' }),
      bloqueCodigo(cmd));
  }

  function pintarIntegracion() {
    const url = `${location.origin}/api/streaming/eventos/lote`;
    const ejemplo = estacionEjemplo();
    const curl = `curl -X POST ${url} \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: TU_CLAVE" \\
  -d '{"eventos":[{"tipo_evento":"estado_estacion","station_id":"${ejemplo}","num_bikes_available":0,"num_ebikes_available":0,"num_docks_available":20}]}'`;
    $('#bloque-integracion').replaceChildren(
      el('div', { class: 'cuadricula c2' },
        el('div', null, el('h3', { texto: 'Endpoints' }),
          el('div', { class: 'tabla-wrap libre' }, el('table', null,
            el('thead', null, el('tr', null, el('th', { texto: 'Método' }), el('th', { texto: 'Ruta' }), el('th', { texto: 'Uso' }))),
            el('tbody', null, [
              ['GET', '/api/streaming/feed?despues=N', 'Eventos nuevos (los lee el productor)'],
              ['GET', '/api/streaming/eventos', 'Últimos eventos'],
              ['GET', '/api/streaming/estaciones', 'Estaciones con su station_id'],
              ['POST', '/api/streaming/eventos', 'Crear un evento'],
              ['PUT', '/api/streaming/eventos/{id}', 'Editar un evento'],
              ['DELETE', '/api/streaming/eventos/{id}', 'Eliminar un evento'],
              ['POST', '/api/streaming/eventos/lote', 'Enviar hasta 500 eventos'],
            ].map(([m, r, u]) => el('tr', null, el('td', { texto: m }), el('td', { class: 'mono', texto: r }), el('td', { texto: u })))))),
          el('p', { class: 'pequeno', texto: 'Los eventos usan los nombres de campo de GBFS: station_id, num_bikes_available, num_ebikes_available, num_docks_available y last_reported (o evento_utc). Los viajes llevan rideable_type y member_casual.' })),
        el('div', null, el('h3', { texto: 'Ejemplo con curl' }), bloqueCodigo(curl))));
  }

  function estacionEjemplo() {
    const e = porStationId.size ? [...porStationId.values()].find((x) => x.id_estacion === 'HB102') || [...porStationId.values()][0] : null;
    return e ? e.station_id : 'STATION_ID';
  }

  async function cargarEstaciones() {
    const lista = await api('/streaming/estaciones');
    porStationId = new Map(lista.map((e) => [e.station_id, e]));
    $('#e-estacion').replaceChildren(...lista.map((e) => el('option', { value: e.station_id, texto: `${e.id_estacion} · ${e.nombre_estacion} (${e.capacidad} anclajes)` })));
    pintarIntegracion();
  }

  pintarArchivos();
  pintarIntegracion();
  ajustarFormulario();
  seccionSuperset($('#bloque-superset'));
  cargarEstaciones().catch(() => {}).finally(refrescar);
  setInterval(() => { if ($('#auto').checked) refrescar(); }, 2000);
  $('#btn-refrescar').addEventListener('click', (ev) => accion(ev.currentTarget, refrescar));
})();
