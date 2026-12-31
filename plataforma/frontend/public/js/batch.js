/* Página de procesamiento batch: caso Citi Bike (Jersey City y Hoboken), evaluación parcial 2 */
(function () {
  'use strict';
  const { el, $, api, accion, aviso, fmtNum, fmtUtc, cajaUri, tablaVacia, seccionSuperset } = window.Centro;

  const DATASETS = [
    ['viajes', 'Viajes'], ['estaciones', 'Estaciones'], ['parametros_estacion', 'Parámetros de estación'], ['estado_inicial', 'Estado inicial'],
  ];
  let datasetActual = 'viajes';

  // ------------------------------------------------------------------ indicadores y archivos
  async function cargarResumen() {
    const r = await api('/batch/resumen');
    $('#k-viajes').textContent = fmtNum(r.viajes);
    $('#k-estaciones').textContent = fmtNum(r.estaciones);
    $('#k-anclajes').textContent = fmtNum(r.anclajes);
    $('#k-agregados').textContent = fmtNum(r.viajes_agregados);
    $('#k-jc').textContent = fmtNum(r.estaciones_jersey_city);
    $('#k-hb').textContent = fmtNum(r.estaciones_hoboken);
  }

  async function cargarArchivos() {
    const filas = await api('/batch/archivos');
    const tb = $('#tb-archivos');
    if (!filas.length) return tablaVacia(tb, 3, 'No hay datos cargados. Pide al docente que revise el registro del generador de datos.');
    tb.replaceChildren(...filas.map((f) => el('tr', null,
      el('td', { class: 'mono', texto: f.archivo }),
      el('td', null, el('span', { class: 'etiqueta ' + (f.agregado ? 'amarilla' : ''), texto: 'Viajes' + (f.agregado ? ' (agregados)' : '') })),
      el('td', { class: 'num', texto: fmtNum(f.filas) }))));
  }

  // ------------------------------------------------------------------ últimos registros
  function pintarSelector() {
    $('#selector').replaceChildren(...DATASETS.map(([id, nombre]) => el('button', {
      type: 'button', 'aria-pressed': String(id === datasetActual), texto: nombre,
      onclick: () => { datasetActual = id; pintarSelector(); cargarUltimos(); },
    })));
  }

  async function cargarUltimos() {
    const d = await api(`/batch/ultimos?dataset=${datasetActual}&limite=10`);
    $('#th-ultimos').replaceChildren(el('tr', null, ...d.columnas.map((c) => el('th', { texto: c }))));
    const tb = $('#tb-ultimos');
    if (!d.filas.length) return tablaVacia(tb, d.columnas.length, 'No hay registros en este conjunto de datos.');
    tb.replaceChildren(...d.filas.map((f) => el('tr', null, ...d.columnas.map((c) => {
      const v = f[c];
      return el('td', { class: typeof v === 'number' ? 'num' : '', texto: v === null || v === undefined ? '' : String(v) });
    }))));
  }

  async function cargarHistorial() {
    const filas = await api('/batch/exportaciones');
    const tb = $('#tb-historial');
    if (!filas.length) return tablaVacia(tb, 5, 'Todavía no has exportado nada.');
    tb.replaceChildren(...filas.map((f) => el('tr', null,
      el('td', { texto: fmtUtc(f.creado_en) }),
      el('td', { class: 'mono', texto: f.archivo }),
      el('td', null, el('span', { class: 'etiqueta', texto: f.formato.toUpperCase() })),
      el('td', { class: 'num', texto: fmtNum(f.filas) }),
      el('td', { class: 'mono', texto: f.s3_uri }))));
  }

  async function refrescar() {
    await Promise.allSettled([cargarResumen(), cargarArchivos(), cargarUltimos(), cargarHistorial()]);
  }

  // ------------------------------------------------------------------ exportar
  async function exportar(dataset, formato) {
    const r = await api('/batch/exportar', { metodo: 'POST', cuerpo: { dataset, formato }, auth: true });
    $('#resultado-export').replaceChildren(
      el('p', { class: 'pequeno', texto: `${r.total} archivo(s) exportados, ${fmtNum(r.filas)} filas en total.` }),
      ...r.archivos.map((a) => cajaUri(a.s3_uri)));
    aviso(`Exportación lista: ${r.total} archivo(s) en S3`, 'ok');
    await Promise.allSettled([cargarHistorial()]);
  }

  $('#btn-todo').addEventListener('click', (ev) => accion(ev.currentTarget, () => exportar('todo', 'csv')));
  for (const b of document.querySelectorAll('[data-exp]')) {
    b.addEventListener('click', (ev) => accion(ev.currentTarget, () => exportar(b.dataset.exp, b.dataset.formato || 'csv')));
  }

  // ------------------------------------------------------------------ formulario
  async function cargarCatalogo() {
    const c = await api('/batch/catalogo');
    for (const id of ['#j-inicio', '#j-termino']) {
      $(id).replaceChildren(...c.estaciones.map((e) => el('option', { value: e.id, texto: `${e.id} · ${e.nombre} (${e.ciudad})` })));
    }
    if (c.estaciones.length > 1) $('#j-termino').selectedIndex = 1;
  }

  $('#frm-viaje').addEventListener('submit', (ev) => {
    ev.preventDefault();
    accion(ev.currentTarget.querySelector('button[type="submit"]'), async () => {
      const cuerpo = {
        id_estacion_inicio: $('#j-inicio').value, id_estacion_termino: $('#j-termino').value, rideable_type: $('#j-tipo').value,
        member_casual: $('#j-usuario').value, duracion_min: Number($('#j-duracion').value),
      };
      if ($('#j-inicio-fecha').value) cuerpo.started_at = $('#j-inicio-fecha').value.replace('T', ' ');
      const r = await api('/batch/viajes', { metodo: 'POST', cuerpo, auth: true });
      aviso(`Viaje agregado: ${r.ride_id}`, 'ok');
      datasetActual = 'viajes';
      pintarSelector();
      await refrescar();
    });
  });

  $('#btn-restablecer').addEventListener('click', (ev) => accion(ev.currentTarget, async () => {
    if (!window.confirm('Se eliminarán los viajes que agregaste. El lote original se conserva. ¿Continuar?')) return;
    const r = await api('/batch/agregados', { metodo: 'DELETE', auth: true });
    aviso(`Eliminados ${r.viajesEliminados} viajes agregados`, 'ok');
    await refrescar();
  }));

  // ------------------------------------------------------------------ valores de control del entorno
  function tablaControl(cabecera, filas, derecha) {
    const alinear = (i) => (derecha && derecha.includes(i) ? { class: 'der' } : null);
    return el('div', { class: 'tabla-wrap libre' }, el('table', null,
      el('thead', null, el('tr', null, ...cabecera.map((c, i) => el('th', alinear(i), c)))),
      el('tbody', null, ...filas.map((f) => el('tr', null, ...f.map((v, i) => el('td', alinear(i), typeof v === 'number' ? fmtNum(v) : String(v))))))));
  }
  function bloqueControl(titulo, ayuda, ...contenido) {
    return el('details', { class: 'control' }, el('summary', { texto: titulo }), ayuda ? el('p', { class: 'pequeno', texto: ayuda }) : null, ...contenido);
  }
  async function cargarControles() {
    const cont = $('#ctl-contenido');
    let c;
    try {
      c = await api('/batch/controles');
    } catch (err) {
      cont.replaceChildren(el('p', { class: 'pequeno', texto: 'Los valores de control no están disponibles en este entorno.' }));
      return;
    }
    document.querySelectorAll('.periodo-datos').forEach((n) => { n.textContent = String(c.periodo); });
    const archivos = Object.entries(c.archivos);
    cont.replaceChildren(
      bloqueControl('1. Archivos que exporta tu Centro de datos', 'Tamaño en bytes y cantidad de líneas (como las cuenta wc -l) de cada archivo exportado. Algunos archivos salen en un formato distinto al estándar, por eso sus tamaños son los de lo que recibes. Si un archivo de tu zona raw no coincide, vuelve a exportarlo y a copiarlo.',
        tablaControl(['Archivo', 'Bytes', 'Líneas'], archivos.map(([n, v]) => [n, v.bytes, v.lineas]), [1, 2]),
        el('p', { class: 'pequeno', texto: `Total: ${fmtNum(archivos.reduce((a, [, v]) => a + v.bytes, 0))} bytes en ${fmtNum(archivos.length)} archivos de viajes.` })));
  }
  pintarSelector();
  seccionSuperset($('#bloque-superset'));
  cargarCatalogo().catch(() => {});
  cargarControles();
  refrescar();
})();
