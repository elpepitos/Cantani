// Prueba del relleno del karaoke: las palabras tienen que irse encendiendo una tras otra
// mientras suena la línea, que es lo único que de verdad importa de este modo.
//
// Esta prueba existe porque las de antes solo miraban que el bucle de dibujo siguiera vivo.
// El bucle lleva un try/catch para no congelarse, así que un error dentro de él dejaba el
// relleno MUERTO (ninguna palabra se encendía nunca) y aun así todas las pruebas pasaban.
// Aquí se usa un reloj falso que avanza como el del navegador, porque la posición de la
// canción se predice con Date.now(): sin reloj que avance, no se puede probar nada de tiempo.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RelojReal = Date;
let reloj = 1700000000000;      // reloj falso: manda en Date.now() y en performance.now()
const T0 = reloj;

function crearElemento(tag) {
  const el = {
    tagName: tag, children: [], dataset: {}, _text: '', _html: '', _cls: '',
    style: {
      _props: {},
      setProperty(k, v) { this._props[k] = v; },
      removeProperty(k) { delete this._props[k]; },
      getPropertyValue(k) { return this._props[k] || ''; },
      cssText: ''
    },
    classList: {
      _s: new Set(),
      add(...c) { c.forEach((x) => this._s.add(x)); },
      remove(...c) { c.forEach((x) => this._s.delete(x)); },
      toggle(c, v) { v ? this.add(c) : this.remove(c); },
      contains(c) { return this._s.has(c); }
    },
    // como en un navegador: className y classList son la misma cosa
    get className() { return this._cls; },
    set className(v) { this._cls = String(v); this.classList._s = new Set(String(v).split(/\s+/).filter(Boolean)); },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener() {}, getBoundingClientRect() { return { width: 800, height: 200, top: 0, left: 0 }; },
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; }, getAttribute(k) { return this[k]; },
    insertBefore(c) { this.children.unshift(c); return c; }, remove() {}, cloneNode() { return crearElemento(this.tagName); },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = v; this.children = []; },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); this.children = []; },
    get firstChild() { return this.children[0] || null; }
  };
  Object.defineProperty(el, 'offsetHeight', { get: () => 40 });
  Object.defineProperty(el, 'offsetWidth', { get: () => 300 });
  return el;
}

const AJUSTES = {
  karaoke: true, lightMode: false, fillStyle: 'suave', karaokeModelo: 'nuevo', linesVisible: 5,
  fontSize: 30, glow: 8, syncOffsetMs: 0, fillLeadMs: 0, fillScalePct: 100, float: true, blurFar: false,
  hAlign: 'center', vPos: 'bottom', shadow: 0.5, animSpeed: 650, dimOpacity: 0.38,
  activeColor: '#ff2bd6', dimColor: '#ffffff', hideWhenPaused: true
};

function montar() {
  const porId = {};
  ['stage', 'lines', 'msg', 'toast'].forEach((id) => { porId[id] = crearElemento('div'); });
  const doc = {
    body: crearElemento('body'), documentElement: crearElemento('html'),
    createElement: crearElemento, createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    getElementById: (id) => porId[id] || null,
    querySelector: (s) => porId[String(s).replace(/^#/, '')] || crearElemento('div'),
    querySelectorAll: () => [], addEventListener() {}, hidden: false
  };
  let raf = [];
  const manejadores = {};
  const errores = [];
  const win = {
    document: doc,
    performance: { now: () => reloj - T0 },
    Date: class extends RelojReal { static now() { return reloj; } },
    requestAnimationFrame: (fn) => { raf.push(fn); return raf.length; },
    cancelAnimationFrame() {}, setTimeout, clearTimeout, setInterval, clearInterval, console,
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
    getComputedStyle: () => ({ getPropertyValue: () => '16px', fontSize: '16px' }),
    addEventListener() {},
    api: {
      onTrack: (cb) => { manejadores.track = cb; }, onTiming: (cb) => { manejadores.timing = cb; },
      onSettings: (cb) => { manejadores.settings = cb; }, onOffset: (cb) => { manejadores.offset = cb; },
      onToast: () => {}, onFills: () => {}, onRetime: (cb) => { manejadores.retime = cb; },
      onLive: (cb) => { manejadores.live = cb; },
      onCalibrate: () => {}, onCalibrateFirst: () => {}, setOffset: () => {}, evalKaraoke: () => {},
      overlayAlive: () => {}, overlayError: (m) => { errores.push(String(m)); },
      getSettings: async () => AJUSTES
    }
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of ['src/overlay/timing.js', 'src/overlay/overlay.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
  }
  // avanza el reloj como el navegador y dibuja los fotogramas que toquen
  const avanzar = (ms) => {
    for (let t = 0; t < ms; t += 16) {
      reloj += 16;
      const fns = raf; raf = [];
      fns.forEach((fn) => fn(reloj - T0));
    }
  };
  const rellenos = () => {
    const linea = porId.lines.children.find((e) => e.classList.contains('active'));
    if (!linea || !linea.children[0]) return null;
    return linea.children[0].children
      .filter((c) => c.classList && c.classList.contains('w'))
      .map((w) => {
        const v = w.style.getPropertyValue('--wp');
        return { texto: w.children[0] ? w.children[0]._text : '?', wp: v === '' ? 0 : Number(v) };
      });
  };
  return { win, doc, porId, manejadores, errores, avanzar, rellenos };
}

async function escenario(nombre, extra) {
  Object.assign(AJUSTES, extra);
  const { manejadores, errores, avanzar, rellenos } = montar();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(manejadores.settings && manejadores.track && manejadores.timing, 'el overlay se registró');

  manejadores.settings(AJUSTES);
  // Letra corriente: solo tiempo por línea. Es el caso de casi todas las canciones.
  const LETRA = [
    { t: 1000, text: 'uno dos tres cuatro cinco' },
    { t: 5000, text: 'seis siete ocho nueve' },
    { t: 9000, text: 'diez once doce' }
  ];
  manejadores.track({ active: true, title: 'a', artist: 'b', lyricsState: 'found', lyrics: LETRA });
  avanzar(32);

  // Suena la canción: la posición y el reloj avanzan juntos, como de verdad
  let pos = 900;
  const fotos = [];
  manejadores.timing({ playing: true, positionMs: pos, sampledAt: reloj });
  for (let paso = 0; paso < 36; paso++) {
    avanzar(250);
    pos += 250;
    manejadores.timing({ playing: true, positionMs: pos, sampledAt: reloj });
    fotos.push({ pos, r: rellenos() });
  }

  // 1) Un error dentro del fotograma deja el relleno muerto aunque el bucle siga vivo.
  assert.deepStrictEqual(errores, [], 'el bucle de dibujo no puede soltar ningún error');

  const enPos = (p) => (fotos.find((f) => f.pos >= p) || {}).r;

  // 2) A mitad de la primera línea: las primeras palabras encendidas y las últimas todavía no.
  //    Esto es "la palabra se ilumina cuando el cantante la dice".
  const medio = enPos(2900);
  assert.ok(medio && medio.length === 5, 'la línea activa tiene sus 5 palabras');
  assert.ok(medio[0].wp > 0.9, `la primera palabra ya debería estar encendida a mitad de línea (iba por ${medio[0].wp})`);
  assert.ok(medio[4].wp < 0.2, `la última palabra todavía no debería estar encendida (iba por ${medio[4].wp})`);

  // 3) Al final de la línea están todas encendidas
  const fin = enPos(4700);
  assert.ok(fin && fin.every((w) => w.wp > 0.85), 'al acabar la línea están todas las palabras encendidas: ' + JSON.stringify(fin));

  // 4) Se encienden EN ORDEN, nunca al revés ni todas de golpe
  for (const f of fotos) {
    if (!f.r) continue;
    for (let i = 1; i < f.r.length; i++) {
      assert.ok(f.r[i].wp <= f.r[i - 1].wp + 0.001,
        `las palabras se encienden en orden (en ${f.pos} ms: ${JSON.stringify(f.r)})`);
    }
  }

  // 5) La segunda línea también se rellena (no solo la primera)
  const seg = fotos.filter((f) => f.pos >= 6800 && f.pos <= 7400).map((f) => f.r).find(Boolean);
  assert.ok(seg && seg[0].wp > 0.5, 'la segunda línea también se va rellenando: ' + JSON.stringify(seg));

  console.log('  ' + nombre + ': las palabras se encienden una tras otra, en orden y sin errores');
}

(async () => {
  // El modo ligero viene activado de fábrica: dibuja a la mitad de fotogramas, hay que probarlo igual.
  await escenario('modo normal', { lightMode: false });
  await escenario('modo ligero', { lightMode: true });
  await escenario('relleno palabra a palabra', { lightMode: true, fillStyle: 'palabra' });
  console.log('karaoke: relleno comprobado en los 3 modos');
})().catch((e) => { console.error(e); process.exit(1); });
