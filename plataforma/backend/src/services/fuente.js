'use strict';
const repos = require('./repos');
const { AppError } = require('../errors');

const TICK_MS = 500;
const PROB_ELECTRICA = 0.65; // proporción de viajes en bicicleta eléctrica en el histórico
const PROB_MIEMBRO = 0.83;   // proporción de viajes de miembros en el histórico

/** Cantidad de eventos de un intervalo con tasa lambda (Poisson, método de Knuth). */
function poisson(lambda, rng) {
  if (lambda <= 0) return 0;
  const limite = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= rng();
  } while (p > limite);
  return k - 1;
}

/** Elige un índice según pesos acumulados (búsqueda binaria). */
function elegir(acum, rng) {
  const u = rng() * acum[acum.length - 1];
  let lo = 0;
  let hi = acum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (acum[mid] >= u) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Fuente de eventos de streaming del caso Citi Bike (Jersey City y Hoboken).
 * Simula viajes que salen de una estación y llegan a otra, a partir de las bicicletas con que termina el histórico.
 * Cada viaje produce un evento viaje_iniciado y estados de estación (formato GBFS station_status) en el origen y,
 * al terminar, en el destino. Cuando una estación queda bajo su umbral, un camión la rebalancea tras una demora.
 * Guarda los eventos en PostgreSQL y, si está activado, los publica en Kinesis. Los estudiantes también pueden
 * leerlos por la API (feed) y enviarlos ellos mismos a Kinesis.
 */
class FuenteStreaming {
  constructor({ pool, config, kinesis, rng = Math.random, log = console }) {
    this.pool = pool;
    this.config = config;
    this.kinesis = kinesis;
    this.rng = rng;
    this.log = log;

    this.modo = 'detenido';
    this.viajesPorMinuto = 60;
    this.defectos = false;
    this.escenario = 'normal';
    this.demoraRebalanceo = 60;
    this.publicarKinesis = false;
    this.stream = config.kinesisStreamDefault;
    this.region = config.aws.region;

    this.contadores = { generados: 0, viajes: 0, estados: 0, sinBicicleta: 0, rebalanceos: 0, publicados: 0, fallidosKinesis: 0 };
    this.ultimoError = null;
    this.ultimoErrorKinesis = null;
    this.iniciadoEn = null;

    this._timer = null;
    this._ocupado = false;
    this._est = [];
    this._origen = [];
    this._destino = [];
    this._viajes = [];
    this._rebalanceos = new Map();
    this._ultimoViaje = null;
    this._ultimoRecorte = Date.now();
  }

  estado() {
    return {
      modo: this.modo,
      viajesPorMinuto: this.viajesPorMinuto,
      defectos: this.defectos,
      escenario: this.escenario,
      demoraRebalanceo: this.demoraRebalanceo,
      publicarKinesis: this.publicarKinesis,
      stream: this.stream,
      region: this.region,
      iniciadoEn: this.iniciadoEn,
      viajesEnCurso: this._viajes.length,
      contadores: { ...this.contadores },
      ultimoError: this.ultimoError,
      ultimoErrorKinesis: this.ultimoErrorKinesis,
    };
  }

  async configurar(c) {
    if (c.modo !== undefined && !['detenido', 'simulador'].includes(c.modo)) throw new AppError(400, 'modo debe ser detenido o simulador');
    if (c.escenario !== undefined && !['normal', 'hora_punta'].includes(c.escenario)) throw new AppError(400, 'escenario debe ser normal o hora_punta');
    if (c.viajesPorMinuto !== undefined) {
      const n = Number(c.viajesPorMinuto);
      if (!Number.isFinite(n) || n < 1 || n > 600) throw new AppError(400, 'viajesPorMinuto debe estar entre 1 y 600');
      this.viajesPorMinuto = n;
    }
    if (c.demoraRebalanceo !== undefined) {
      const n = Number(c.demoraRebalanceo);
      if (!Number.isFinite(n) || n < 5 || n > 600) throw new AppError(400, 'demoraRebalanceo debe estar entre 5 y 600 segundos');
      this.demoraRebalanceo = n;
    }
    if (c.stream !== undefined) {
      if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(String(c.stream))) throw new AppError(400, 'stream tiene caracteres no permitidos');
      this.stream = String(c.stream);
    }
    if (c.region !== undefined) {
      if (!/^[a-z]{2}-[a-z]+-\d$/.test(String(c.region))) throw new AppError(400, 'region no tiene el formato esperado (us-east-1)');
      this.region = String(c.region);
    }
    for (const k of ['defectos', 'publicarKinesis']) {
      if (c[k] !== undefined) this[k] = !!c[k];
    }
    const cambioEscenario = c.escenario !== undefined && c.escenario !== this.escenario;
    if (c.escenario !== undefined) this.escenario = c.escenario;
    await repos.guardarConfig(this.pool, 'streaming', {
      stream: this.stream, region: this.region, publicarKinesis: this.publicarKinesis, viajesPorMinuto: this.viajesPorMinuto,
      defectos: this.defectos, escenario: this.escenario, demoraRebalanceo: this.demoraRebalanceo,
    });
    if (c.modo !== undefined && c.modo !== this.modo) await this._cambiarModo(c.modo);
    else if (cambioEscenario && this.modo === 'simulador') this._aplicarEscenario();
    return this.estado();
  }

  /** Recupera la configuración guardada. No reanuda la simulación para no gastar presupuesto sin que lo pidan. */
  async cargarConfiguracion() {
    const g = await repos.leerConfig(this.pool, 'streaming', null);
    if (!g) return;
    if (g.stream) this.stream = g.stream;
    if (g.region) this.region = g.region;
    if (typeof g.publicarKinesis === 'boolean') this.publicarKinesis = g.publicarKinesis;
    if (g.viajesPorMinuto) this.viajesPorMinuto = g.viajesPorMinuto;
    if (typeof g.defectos === 'boolean') this.defectos = g.defectos;
    if (g.escenario) this.escenario = g.escenario;
    if (g.demoraRebalanceo) this.demoraRebalanceo = g.demoraRebalanceo;
  }

  // ------------------------------------------------------------------ estado de las estaciones
  async _cargarEstado() {
    const r = await this.pool.query(
      `SELECT e.id_estacion, e.station_id, e.capacidad, e.latitud, e.longitud,
              p.salidas_hora_punta::float AS sal, p.llegadas_hora_punta::float AS lleg, p.umbral_vacia, p.umbral_llena,
              COALESCE(a.bicicletas_clasicas, 0) AS clas, COALESCE(a.bicicletas_electricas, 0) AS elec
       FROM estaciones e
       JOIN parametros_estacion p ON p.id_estacion = e.id_estacion
       LEFT JOIN estado_actual a ON a.id_estacion = e.id_estacion
       ORDER BY e.id_estacion`
    );
    if (!r.rows.length) throw new AppError(409, 'No hay estaciones cargadas: el simulador no puede iniciar.');
    this._est = r.rows.map((x) => ({
      id: x.id_estacion, sid: x.station_id, cap: x.capacidad, lat: x.latitud, lon: x.longitud,
      sal: Math.max(0.05, x.sal), lleg: Math.max(0.05, x.lleg), vacia: x.umbral_vacia, llena: x.umbral_llena,
      clas: x.clas, elec: x.elec,
    }));
    this._viajes = [];
    this._rebalanceos.clear();
    this._aplicarEscenario();
  }

  /**
   * Pesos de origen y destino. En hora punta las estaciones que pierden bicicletas en el histórico (más salidas que
   * llegadas) son origen de muchos más viajes, y las que ganan son destino: las residenciales se vacían.
   */
  _aplicarEscenario() {
    const punta = this.escenario === 'hora_punta';
    let a = 0;
    let b = 0;
    this._origen = this._est.map((s) => (a += s.sal * (punta && s.lleg < s.sal ? 4 : 1)));
    this._destino = this._est.map((s) => (b += s.lleg * (punta && s.lleg > s.sal ? 4 : 1)));
  }

  async reiniciarEstaciones() {
    await this.pool.query(
      `INSERT INTO estado_actual (id_estacion, bicicletas_clasicas, bicicletas_electricas)
       SELECT id_estacion, bicicletas_clasicas, bicicletas_electricas FROM estado_inicial
       ON CONFLICT (id_estacion) DO UPDATE SET bicicletas_clasicas = EXCLUDED.bicicletas_clasicas,
         bicicletas_electricas = EXCLUDED.bicicletas_electricas, actualizado_en = now()`
    );
    if (this.modo === 'simulador') await this._cargarEstado();
  }

  // ------------------------------------------------------------------ ciclo de vida
  async _cambiarModo(nuevo) {
    this._detener();
    this.modo = nuevo;
    if (nuevo === 'detenido') return;
    try {
      await this._cargarEstado();
    } catch (err) {
      this.modo = 'detenido';
      throw err;
    }
    this.iniciadoEn = new Date().toISOString();
    this.ultimoError = null;
    // Foto inicial de toda la red, como la primera lectura de station_status
    const ts = new Date().toISOString();
    await this.guardarYPublicar(this._est.map((s) => this._estadoEstacion(s, ts, false)));
    this._timer = setInterval(() => this._tick().catch((e) => this._registrarError(e)), TICK_MS);
  }

  _detener() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this._viajes = [];
    this._rebalanceos.clear();
  }

  async detener() {
    this._detener();
    this.modo = 'detenido';
  }

  _registrarError(err) {
    this.ultimoError = err.message;
    this.log.error('Fuente de streaming:', err.message);
  }

  // ------------------------------------------------------------------ generación de eventos
  _hex16() {
    let s = '';
    for (let i = 0; i < 16; i++) s += '0123456789ABCDEF'[Math.floor(this.rng() * 16)];
    return s;
  }

  _uuidDesconocido() {
    const h = '0123456789abcdef';
    const t = (n) => Array.from({ length: n }, () => h[Math.floor(this.rng() * 16)]).join('');
    return `${t(8)}-${t(4)}-${t(4)}-${t(4)}-${t(12)}`;
  }

  /** Estado de una estación con los nombres de GBFS station_status. Con defectos, a veces llega una lectura inválida. */
  _estadoEstacion(s, ts, conDefectos = this.defectos) {
    const bicis = s.clas + s.elec;
    const e = {
      tipo_evento: 'estado_estacion', station_id: s.sid, num_bikes_available: bicis, num_ebikes_available: s.elec,
      num_docks_available: Math.max(0, s.cap - bicis), is_renting: 1, is_returning: 1, evento_utc: ts, ingesta_utc: ts, origen: 'simulado',
    };
    if (conDefectos) {
      const d = this.rng();
      if (d < 0.02) e.num_bikes_available = -1;                        // la Lambda la rechaza
      else if (d < 0.03) e.num_ebikes_available = bicis + 2;           // más eléctricas que bicicletas: la Lambda la rechaza
      else if (d < 0.04) e.station_id = this._uuidDesconocido();       // pasa la Lambda; no cruza con el maestro de estaciones
    }
    return e;
  }

  _hayAnclaje(s) {
    return s.clas + s.elec < s.cap;
  }

  /** Estación más cercana con anclajes libres (cuando el destino está lleno). */
  _alternativa(s) {
    let mejor = null;
    let dist = Infinity;
    for (const x of this._est) {
      if (x === s || !this._hayAnclaje(x)) continue;
      const d = (x.lat - s.lat) ** 2 + (x.lon - s.lon) ** 2;
      if (d < dist) {
        dist = d;
        mejor = x;
      }
    }
    return mejor;
  }

  _rebalancear(i, ts, eventos, cambiados) {
    const s = this._est[i];
    if (s.clas + s.elec > s.vacia) return; // ya se recuperó sola
    let donante = null;
    for (const x of this._est) {
      if (x !== s && x.clas + x.elec - x.vacia > 2 && (!donante || x.clas + x.elec - x.llena > donante.clas + donante.elec - donante.llena)) donante = x;
    }
    if (!donante) return;
    const objetivo = Math.ceil(s.cap / 2);
    let q = Math.min(objetivo - (s.clas + s.elec), donante.clas + donante.elec - donante.vacia - 1, s.cap - s.clas - s.elec);
    if (q <= 0) return;
    this.contadores.rebalanceos += 1;
    while (q-- > 0) {
      if (donante.clas > 0) {
        donante.clas -= 1;
        s.clas += 1;
      } else {
        donante.elec -= 1;
        s.elec += 1;
      }
    }
    eventos.push(this._estadoEstacion(donante, ts), this._estadoEstacion(s, ts));
    cambiados.add(donante).add(s);
  }

  _generar(ahora) {
    const ts = new Date(ahora).toISOString();
    const eventos = [];
    const cambiados = new Set();

    // Viajes que terminan: la bicicleta queda en el destino o, si está lleno, en la estación libre más cercana
    const siguen = [];
    for (const v of this._viajes) {
      if (v.llega > ahora) {
        siguen.push(v);
        continue;
      }
      const d = this._hayAnclaje(v.destino) ? v.destino : this._alternativa(v.destino);
      if (!d) {
        siguen.push({ ...v, llega: ahora + 5000 });
        continue;
      }
      if (v.electrica) d.elec += 1;
      else d.clas += 1;
      eventos.push(this._estadoEstacion(d, ts));
      cambiados.add(d);
    }
    this._viajes = siguen;

    // Rebalanceos que llegan
    for (const [i, due] of [...this._rebalanceos.entries()]) {
      if (due <= ahora) {
        this._rebalanceos.delete(i);
        this._rebalancear(i, ts, eventos, cambiados);
      }
    }

    // Viajes que comienzan
    let n = poisson(this.viajesPorMinuto * (TICK_MS / 60000), this.rng);
    while (n-- > 0) {
      const io = elegir(this._origen, this.rng);
      const s = this._est[io];
      if (s.clas + s.elec === 0) {
        this.contadores.sinBicicleta += 1; // alguien quiso arrendar y no había bicicleta
        continue;
      }
      const electrica = s.elec > 0 && (s.clas === 0 || this.rng() < PROB_ELECTRICA);
      if (electrica) s.elec -= 1;
      else s.clas -= 1;
      let id = elegir(this._destino, this.rng);
      if (id === io && this.rng() > 0.03) id = elegir(this._destino, this.rng);
      const viaje = {
        tipo_evento: 'viaje_iniciado', station_id: s.sid, ride_id: this._hex16(),
        rideable_type: electrica ? 'electric_bike' : 'classic_bike', member_casual: this.rng() < PROB_MIEMBRO ? 'member' : 'casual',
        evento_utc: ts, ingesta_utc: ts, origen: 'simulado',
      };
      if (this.defectos) {
        const d = this.rng();
        if (d < 0.015) viaje.rideable_type = 'scooter';                                    // la Lambda lo rechaza
        else if (d < 0.045 && this._ultimoViaje) eventos.push({ ...this._ultimoViaje, ingesta_utc: ts }); // el mismo viaje llega dos veces
      }
      this._ultimoViaje = viaje;
      eventos.push(viaje, this._estadoEstacion(s, ts));
      cambiados.add(s);
      // Tiempo acelerado: un viaje de la red dura entre 20 segundos y 2 minutos de simulación
      this._viajes.push({ destino: this._est[id], electrica, llega: ahora + 20000 + Math.floor(this.rng() * 100000) });
      if (s.clas + s.elec <= s.vacia && !this._rebalanceos.has(io)) this._rebalanceos.set(io, ahora + this.demoraRebalanceo * 1000);
    }
    return { eventos, cambiados };
  }

  async _persistirEstado(cambiados) {
    if (!cambiados.size) return;
    const ids = [];
    const c = [];
    const e = [];
    for (const s of cambiados) {
      ids.push(s.id);
      c.push(s.clas);
      e.push(s.elec);
    }
    await this.pool.query(
      `UPDATE estado_actual a SET bicicletas_clasicas = v.c, bicicletas_electricas = v.e, actualizado_en = now()
       FROM unnest($1::text[], $2::int[], $3::int[]) AS v(id, c, e)
       WHERE a.id_estacion = v.id`,
      [ids, c, e]
    );
  }

  async _tick() {
    if (this._ocupado) return; // evita solapar ciclos si la base está lenta
    this._ocupado = true;
    try {
      const { eventos, cambiados } = this._generar(Date.now());
      if (eventos.length) await this.guardarYPublicar(eventos);
      await this._persistirEstado(cambiados);
      if (Date.now() - this._ultimoRecorte > 60000) {
        this._ultimoRecorte = Date.now();
        await repos.recortarEventos(this.pool, this.config.maxEventos);
      }
    } finally {
      this._ocupado = false;
    }
  }

  /** Guarda eventos en la base y, si corresponde, los publica en Kinesis. */
  async guardarYPublicar(eventos, { publicar } = {}) {
    const guardados = await repos.insertarEventos(this.pool, eventos);
    this.contadores.generados += guardados.length;
    this.contadores.viajes += guardados.filter((e) => e.tipo_evento === 'viaje_iniciado').length;
    this.contadores.estados += guardados.filter((e) => e.tipo_evento === 'estado_estacion').length;
    const debePublicar = publicar === undefined ? this.publicarKinesis : publicar;
    if (debePublicar) await this.publicarEventos(guardados);
    return guardados;
  }

  /** Publica en Kinesis y marca como publicados los confirmados. No lanza error: lo deja en el estado. */
  async publicarEventos(eventos) {
    const r = await this.kinesis.publicar({ stream: this.stream, region: this.region, eventos });
    this.contadores.publicados += r.confirmados.length;
    this.contadores.fallidosKinesis += r.fallidos;
    this.ultimoErrorKinesis = r.fallidos ? r.ultimoError : null;
    await repos.marcarPublicados(this.pool, r.confirmados);
    return r;
  }
}

module.exports = { FuenteStreaming, poisson };
