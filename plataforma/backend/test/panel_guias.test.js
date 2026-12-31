'use strict';
// En el parcial el panel «Valores de control de tu entorno» solo muestra el bloque 1 (archivos exportados): el resto de las
// cifras está en la pauta del docente (herramientas locales), porque es lo que se evalúa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', '..', 'frontend', 'public');
const JS = fs.readFileSync(path.join(PUB, 'js', 'batch.js'), 'utf8');

test('el panel solo muestra el bloque 1: las cifras de limpieza y de negocio son parte de la evaluación', () => {
  assert.ok(JS.includes("'1. Archivos que exporta tu Centro de datos'"));
  for (const respuesta of ['Enero paso a paso', 'Resultados de negocio', 'estaciones que más bicicletas pierden', 'pasos_enero', 'top10_salidas', 'perfil_viajes_enero']) {
    assert.ok(!JS.includes(respuesta), `el panel no debe mostrar «${respuesta}»`);
  }
});

test('la página de streaming ofrece todos los archivos del parcial 3 y existen', () => {
  const st = fs.readFileSync(path.join(PUB, 'js', 'streaming.js'), 'utf8');
  const nombres = [...st.matchAll(/\['([a-z_]+\.(?:py|json|sql))'/g)].map((m) => m[1]);
  assert.deepEqual(nombres.sort(), ['consulta_estaciones.sql', 'consulta_viajes.sql', 'control.sql', 'crear_tabla_procesados.sql',
    'lambda_function.py', 'productor_citibike.py', 'prueba_firehose.json']);
  for (const n of nombres) assert.ok(fs.existsSync(path.join(PUB, 'insumos', 'streaming', n)), n);
});

test('las páginas del parcial no conservan textos del caso semanal', () => {
  for (const f of ['index.html', 'batch.html', 'streaming.html', 'js/batch.js', 'js/streaming.js', 'js/bloqueo.js']) {
    const t = fs.readFileSync(path.join(PUB, f), 'utf8');
    for (const palabra of ['Cordillera', 'retail', 'venta_pos', 'stock-critico', 'SKU-', 'tienda']) {
      assert.ok(!t.includes(palabra) || (palabra === 'Cordillera' && f === 'index.html'), `${f} contiene «${palabra}»`);
    }
  }
});
