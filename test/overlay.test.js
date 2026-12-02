// Arranca el overlay de verdad con un DOM mínimo y le da unos fotogramas.
// Esta prueba existe porque un error dentro del bucle de dibujo congela las letras sin avisar.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function domFalso() {
  const crear = (tag) => {
    const el = {
      tagName: tag, children: [],
      style: {
        _props: {},
        setProperty(k, v) { this._props[k] = v; },
        removeProperty(k) { delete this._props[k]; },
        getPropertyValue(k) { return this._props[k] || ''; },
        cssText: ''
      },
      classList: { _s: new Set(), add(...c) { c.forEach((x) => this._s.add(x)); }, remove(...c) { c.forEach((x) => this._s.delete(x)); }, toggle(c, v) { v ? this.add(c) : this.remove(c); }, contains(c) { return this._s.has(c); } },
      dataset: {}, _text: '', _html: '',
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); },
      querySelector() { return null; }, querySelectorAll() { return []; },
      addEventListener() {}, getBoundingClientRect() { return { width: 800, height: 200, top: 0, left: 0 }; },
      setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; }, getAttribute(k) { return this[k]; },
      insertBefore(c) { this.children.unshift(c); return c; }, remove() {}, cloneNode() { return crear(this.tagName); },
      get innerHTML() { return this._html; }, set innerHTML(v) { this._html = v; this.children = []; },
      // como en un navegador: asignar textContent borra los hijos
      get textContent() { return this._text; }, set textContent(v) { this._text = String(v); this.children = []; },
      get firstChild() { return this.children[0] || null; }
    };
    Object.defineProperty(el, 'offsetHeight', { get: () => 40 });
    Object.defineProperty(el, 'offsetWidth', { get: () => 300 });
    return el;
  };
  const porId = {};
  ['stage', 'lines', 'msg', 'toast'].forEach((id) => { porId[id] = crear('div'); });
  const doc = {
    body: crear('body'), documentElement: crear('html'),
    createElement: crear, createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    getElementById: (id) => porId[id] || null,
    querySelector: (s) => porId[String(s).replace(/^#/, '')] || crear('div'),
    querySelectorAll: () => [], addEventListener() {}, hidden: false
  };
  return { doc, porId };
}

const { doc, porId } = domFalso();
let raf = [];
const manejadores = {};
const win = {
  document: doc, performance: { now: () => Date.now() },
  requestAnimationFrame: (fn) => { raf.push(fn); return raf.length; },
  cancelAnimationFrame() {}, setTimeout, clearTimeout, setInterval, clearInterval, console,
  innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
  getComputedStyle: () => ({ getPropertyValue: () => '16px', fontSize: '16px' }),
  addEventListener() {},
  api: {
    onTrack: (cb) => { manejadores.track = cb; }, onTiming: (cb) => { manejadores.timing = cb; },
    onSettings: (cb) => { manejadores.settings = cb; }, onOffset: (cb) => { manejadores.offset = cb; },
    onToast: () => {}, onFills: () => {}, onRetime: (cb) => { manejadores.retime = cb; }, onLive: (cb) => { manejadores.live = cb; },
    onCalibrate: () => {}, onCalibrateFirst: () => {}, setOffset: () => {}, evalKaraoke: () => {},
    overlayAlive: () => { win.__latidos = (win.__latidos || 0) + 1; }, overlayError: (m) => { win.__errores = (win.__errores || 0) + 1; (win.__errMsgs = win.__errMsgs || []).push(String(m)); },
    getSettings: async () => ({ karaoke: true, lightMode: false, fillStyle: 'suave', karaokeModelo: 'nuevo', linesVisible: 3, fontSize: 30, glow: 8, syncOffsetMs: 0, fillLeadMs: 0, fillScalePct: 100, float: true, blurFar: false, hAlign: 'center', vPos: 'bottom', shadow: 50, smooth: 650 })
  }
};
win.window = win;
const ctx = vm.createContext(win);
for (const f of ['src/overlay/timing.js', 'src/overlay/overlay.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
}
(async () => {
const correr = (n) => { for (let i = 0; i < n; i++) { const fns = raf; raf = []; fns.forEach((fn) => fn(Date.now())); } };

await new Promise((r) => setTimeout(r, 10));   // el overlay arranca tras pedir los ajustes
assert.ok(manejadores.track && manejadores.timing && manejadores.settings, 'el overlay se registró');
manejadores.settings({ karaoke: true, lightMode: false, fillStyle: 'suave', karaokeModelo: 'nuevo', linesVisible: 3, fontSize: 30, glow: 8, syncOffsetMs: 0 });

// a) letra normal (solo tiempos por línea)
manejadores.track({ active: true, title: 'x', artist: 'y', lyricsState: 'found', lyrics: [
  { t: 1000, text: 'primera linea de prueba' }, { t: 4000, text: 'segunda linea de prueba' }, { t: 7000, text: 'tercera linea' }] });
correr(3);
for (const p of [1200, 2000, 3000, 4200, 5000, 6000]) { manejadores.timing({ playing: true, positionMs: p, sampledAt: Date.now() }); correr(4); }
assert.ok(raf.length > 0, 'el bucle de dibujo sigue vivo con letra normal');
// y la línea que toca debe quedar marcada como activa (la letra blanca)
{
  const stage = porId.lines;
  const activas = () => stage.children.filter((e) => e.classList.contains('active'));
  manejadores.timing({ playing: true, positionMs: 1500, sampledAt: Date.now() }); correr(4);
  assert.strictEqual(activas().length, 1, 'hay exactamente una línea activa a los 1,5 s');
  manejadores.timing({ playing: true, positionMs: 4500, sampledAt: Date.now() }); correr(4);
  assert.strictEqual(activas().length, 1, 'sigue habiendo una activa al pasar a la segunda línea');
  const rellenos = activas()[0].children.length;
  assert.ok(rellenos > 0, 'la línea activa tiene palabras dibujadas');
}

// b) letra CON tiempos por palabra: es el camino que activa la autoevaluación
manejadores.track({ active: true, title: 'z', artist: 'y', lyricsState: 'found', lyrics: [
  { t: 1000, text: 'uno dos tres', words: [{ t: 1000, d: 300, text: 'uno ' }, { t: 1400, d: 300, text: 'dos ' }, { t: 1900, d: 400, text: 'tres' }] },
  { t: 4000, text: 'cuatro cinco seis', words: [{ t: 4000, d: 300, text: 'cuatro ' }, { t: 4500, d: 300, text: 'cinco ' }, { t: 5000, d: 400, text: 'seis' }] },
  { t: 7000, text: 'siete ocho', words: [{ t: 7000, d: 300, text: 'siete ' }, { t: 7500, d: 400, text: 'ocho' }] }] });
correr(3);
for (const p of [1100, 1500, 2000, 4100, 4600, 5200, 7100]) {
  manejadores.timing({ playing: true, positionMs: p, sampledAt: Date.now() });
  if (manejadores.live) manejadores.live({ t: p < 4000 ? 1000 : (p < 7000 ? 4000 : 7000), frac: 0.4, at: Date.now() });
  correr(4);
}
assert.ok(raf.length > 0, 'el bucle de dibujo sigue vivo con letra por palabra');
// Hasta aquí todo ha sido reproducción normal: no puede haber saltado ni un error.
// (el bucle lleva try/catch, así que sin esta comprobación un fallo pasa desapercibido)
assert.deepStrictEqual(win.__errMsgs || [], [], 'reproducción normal sin errores en el bucle');
// c) aunque algo falle dentro de un fotograma, el bucle NO puede detenerse
{
  const antes = raf.length;
  manejadores.live({ get frac() { throw new Error('fallo simulado'); }, t: 1000, at: Date.now() });
  manejadores.timing({ playing: true, positionMs: 2000, sampledAt: Date.now() });
  correr(6);
  assert.ok(raf.length > 0, 'el bucle sigue vivo tras un error dentro del fotograma');
  void antes;
}
// d) el latido debe llegar también cuando las letras están ocultas (si no, el vigilante recarga en bucle)
{
  porId.stage.classList.add('hidden');
  win.__latidos = 0;
  await new Promise((r) => setTimeout(r, 2100));   // el latido se manda como mucho cada 2 s
  manejadores.timing({ playing: true, positionMs: 9000, sampledAt: Date.now() });
  correr(8);
  assert.ok((win.__latidos || 0) > 0, 'manda señal de vida aunque las letras estén ocultas');
  porId.stage.classList.remove('hidden');
}
// e) con la letra RECOLOCADA por el modo inteligente, la línea activa debe seguir marcándose
{
  const stage = porId.lines;
  const activas = () => stage.children.filter((e) => e.classList.contains('active'));
  manejadores.track({ active: true, title: 'r', artist: 'y', lyricsState: 'found', lyrics: [
    { t: 1000, text: 'una linea' }, { t: 4000, text: 'otra linea' }, { t: 7000, text: 'tercera linea' }] });
  correr(3);
  manejadores.retime({ list: [{ t: 1000, t2: 1500, dur: 1200, medido: true }, { t: 4000, t2: 4600, dur: 1500, medido: true }, { t: 7000, t2: 7200, dur: 900, medido: true }] });
  correr(3);
  manejadores.timing({ playing: true, positionMs: 5000, sampledAt: Date.now() });
  correr(5);
  assert.strictEqual(activas().length, 1, 'con letra recolocada sigue habiendo una línea activa');
  // y si la recolocación llega con datos inservibles, no debe dejar la letra sin activar
  manejadores.retime({ list: [{ t: 1000, t2: NaN, dur: 0 }, { t: 4000, t2: undefined, dur: 0 }] });
  correr(3);
  manejadores.timing({ playing: true, positionMs: 5200, sampledAt: Date.now() });
  correr(5);
  assert.strictEqual(activas().length, 1, 'una recolocación con datos corruptos no apaga la línea activa');
}
// f) la parte ya cantada tiene que notarse distinta de la que falta, incluso si alguien pone
// el mismo color en "Color activo" y "Color resto" (o deja los dos en blanco, que es lo de fábrica):
// antes solo se bajaba la opacidad del mismo color, así que las dos partes quedaban casi iguales.
{
  const parse = (css) => {
    const h = /^#?([0-9a-f]{6})$/i.exec((css || '').trim());
    if (h) { const n = parseInt(h[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css || '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  for (const color of ['#ffffff', '#ff2bd6']) {
    manejadores.settings({ karaoke: true, lightMode: false, fillStyle: 'suave', karaokeModelo: 'nuevo', linesVisible: 3, fontSize: 30, glow: 8, syncOffsetMs: 0, activeColor: color, dimColor: color });
    correr(2);
    const activo = parse(doc.documentElement.style.getPropertyValue('--active'))
      , sinCantar = parse(doc.documentElement.style.getPropertyValue('--unfilled'));
    assert.ok(sinCantar, `--unfilled se definió con color ${color}`);
    const brilloActivo = activo ? (activo[0] + activo[1] + activo[2]) / 3 : 255;
    const brilloSinCantar = (sinCantar[0] + sinCantar[1] + sinCantar[2]) / 3;
    assert.ok(brilloSinCantar < brilloActivo - 60, `lo no cantado (${sinCantar}) debe verse claramente más oscuro que lo ya cantado, con color ${color}`);
  }
}
console.log('overlay: arranca, dibuja, marca la línea activa y aguanta errores');
})().catch((e) => { console.error(e); process.exit(1); });
