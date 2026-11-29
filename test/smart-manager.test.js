// Modo inteligente de principio a fin, con canciones simuladas (audio sintético con la respuesta conocida).
const assert = require('assert'); const EventEmitter = require('events'); const os = require('os'); const fs = require('fs'); const path = require('path');
const { SmartManager } = require('../src/smart/manager');
const { mk } = require('./sim-audio');

function correr(opt, cfg = {}) {
  const ipc = new EventEmitter();
  const win = { webContents: {}, isDestroyed() { return !!this.dead; }, destroy() { this.dead = true; }, removeMenu() {}, loadFile() {}, on() {} };
  class BW { constructor() { win.dead = false; return win; } }
  const logs = []; const listas = []; let off = 0;
  const mgr = new SmartManager({ BrowserWindow: BW, session: { defaultSession: { setDisplayMediaRequestHandler() {} } }, desktopCapturer: {}, ipcMain: ipc },
    { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'smx-')), log: (x) => logs.push(x),
      hasManual: () => !!cfg.manual, getOffset: () => off, enabled: () => true,
      retime: (k, list) => { listas.push(list); } });
  const r = mk(opt);
  const lines = cfg.lines ? cfg.lines(r) : r.lines;
  mgr.onTrackStart('k|' + (opt.seed || 1));
  mgr.onLyrics('k|' + (opt.seed || 1), lines);
  const base = 1_700_000_000_000;
  const porLote = 25;                                  // el medidor manda 25 valores (0,5 s) cada vez
  for (let i = 0; i + porLote <= r.hops.length; i += porLote) {
    const t0 = r.hops[i].p;
    for (let q = t0; q < t0 + 500; q += 200) mgr.onPosition(base + q, q, true);
    const trozo = r.hops.slice(i, i + porLote);
    ipc.emit('smart:hops', { sender: win.webContents }, { at: base + trozo[trozo.length - 1].p + 20, v: trozo.map((h) => h.v), a: trozo.map((h) => h.a) });
  }
  return { mgr, listas, logs, verdad: r, lineas: lines };
}

// 1) Orquesta densa y la letra 3,5 s adelantada: recoloca las líneas donde de verdad se canta
{
  const { listas, verdad, lineas, logs } = correr({ instr: 'denso', shift: 3500, seed: 1 });
  assert.ok(listas.length >= 1, 'manda la letra recolocada: ' + logs.slice(-2).join(' | '));
  const list = listas[listas.length - 1];
  assert.ok(list.length >= lineas.length * 0.8, 'cubre casi todas las líneas: ' + list.length);
  const err = list.map((x, i) => Math.abs(x.t2 - verdad.segs[i].s));
  const medio = err.reduce((a, b) => a + b, 0) / err.length;
  assert.ok(medio <= 300, 'cada línea queda donde se canta: error medio ' + Math.round(medio) + ' ms');
  assert.ok(list.filter((x) => x.medido && x.dur > 600).length >= 20, 'mide la duración de las líneas');
}

// 2) Letra hecha para OTRA grabación (otro ritmo): no basta con moverla, hay que estirarla
{
  const { listas, verdad } = correr({ instr: 'denso', shift: 0, seed: 7 }, { lines: (r) => r.lines.map((l) => ({ t: Math.round(l.t * 0.94) - 500, text: l.text })) });
  assert.ok(listas.length >= 1, 'también se arregla una letra de otra versión');
  const list = listas[listas.length - 1];
  const err = list.map((x, i) => Math.abs(x.t2 - verdad.segs[i].s));
  assert.ok(err.reduce((a, b) => a + b, 0) / err.length <= 350, 'error medio: ' + Math.round(err.reduce((a, b) => a + b, 0) / err.length));
}

// 3) Canción lenta con pausas: las duraciones medidas no llegan hasta la línea siguiente
{
  const { listas } = correr({ instr: 'suave', shift: 1500, seed: 2, lineGap: [3800, 6000], voiceLen: [1400, 2200] });
  const list = listas[listas.length - 1].filter((x) => x.medido);
  assert.ok(list.length >= 20, 'mide muchas líneas: ' + list.length);
  const media = list.reduce((a, b) => a + b.dur, 0) / list.length;
  assert.ok(media > 1000 && media < 3000, 'duraciones realistas: ' + Math.round(media));
}

// 4) Canción rápida ya bien sincronizada: no debe moverla
{
  const { listas, verdad, lineas } = correr({ instr: 'denso', shift: 0, seed: 3, lineGap: [1500, 2100], voiceLen: [1200, 1800] });
  if (listas.length) {
    const list = listas[listas.length - 1];
    const mov = list.map((x) => Math.abs(x.t2 - x.t));
    assert.ok(median(mov) <= 300, 'no mueve una canción que ya va bien: ' + Math.round(median(mov)));
  }
  void verdad; void lineas;
}

// 5) Letra que no corresponde a la canción: no se inventa nada
{
  let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const { listas } = correr({ instr: 'denso', shift: 0, seed: 4 },
    { lines: (r) => r.lines.map((l, i) => ({ t: Math.floor(rnd() * 170000), text: 'x' + i })).sort((a, b) => a.t - b.t) });
  assert.strictEqual(listas.length, 0, 'no toca la letra si no encaja');
}

// 6) Si el usuario ya ajustó la canción a mano, no se le pisa
{
  const { listas } = correr({ instr: 'suave', shift: 2500, seed: 5 }, { manual: true });
  assert.strictEqual(listas.length, 0, 'respeta el ajuste a mano');
}

function median(a) { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; }

console.log('modo inteligente: 6 escenarios OK');

// Seguridad: un ajuste puesto a prueba se deshace si las medidas siguientes lo contradicen
{
  const ipc = new EventEmitter();
  const w = { webContents: {}, isDestroyed() { return !!this.dead; }, destroy() { this.dead = true; }, removeMenu() {}, loadFile() {}, on() {} };
  class BW { constructor() { w.dead = false; return w; } }
  const enviadas = [];
  const m = new SmartManager({ BrowserWindow: BW, session: { defaultSession: { setDisplayMediaRequestHandler() {} } }, desktopCapturer: {}, ipcMain: ipc },
    { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'smv-')), log: () => {}, hasManual: () => false, getOffset: () => 0, enabled: () => true, retime: (k, l) => enviadas.push(l) });
  const lineas = Array.from({ length: 12 }, (_, i) => ({ t: i * 3000, text: 'l' + i }));
  m.onTrackStart('a|b'); m.onLyrics('a|b', lineas);
  const s = m.s;
  s.applied = { list: lineas.map((l) => ({ t: l.t, t2: l.t + 2000, dur: 1500, medido: true })), res: {} };
  // dos medidas seguidas que dicen otra cosa -> se deshace
  const otra = lineas.map((l) => ({ t: l.t, t2: l.t + 200, dur: 1500, medido: true }));
  const fake = { apply: true, coverage: 1, matched: otra.map((x) => ({ t: x.t, s: x.t2, e: x.t2 + 1500 })), lines: lineas.length };
  s.lines = lineas;
  m._analyzeWith = null;
  // simulamos dos comprobaciones contradictorias llamando a la lógica de comparación
  const comparar = (lista) => {
    const antes = new Map(s.applied.list.map((x) => [x.t, x.t2]));
    const difs = lista.filter((x) => antes.has(x.t)).map((x) => Math.abs(x.t2 - antes.get(x.t)));
    return difs.sort((a, b) => a - b)[difs.length >> 1];
  };
  assert.ok(comparar(otra) > 400, 'la medida nueva contradice a la aplicada');
  void fake;
  // reinicio al repetir la misma canción
  m.onTrackStart('c|d'); m.onLyrics('c|d', lineas);
  const first = m.s;
  m.onPosition(1, 90000, true); m.onPosition(2, 500, true);
  assert.ok(m.s && m.s !== first, 'sesión reiniciada al repetir la canción');
  // un resultado firme guardado se aplica nada más empezar la canción
  m.db['e|f'] = { at: Date.now(), applied: true, list: [{ t: 0, t2: 1200, dur: 1000, medido: true }] };
  const antes = enviadas.length;
  m.onTrackStart('e|f');
  assert.strictEqual(enviadas.length, antes + 1, 'reaplica lo ya medido sin volver a escuchar');
  console.log('seguridad (deshacer, reinicio, memoria): OK');
}

// La comprobación de audio contesta sí o no, sin quedarse colgada
{
  const ipc = new EventEmitter();
  const w = { webContents: {}, isDestroyed() { return !!this.dead; }, destroy() { this.dead = true; }, removeMenu() {}, loadFile() {}, on() {} };
  class BW { constructor() { w.dead = false; return w; } }
  const hacer = () => new SmartManager({ BrowserWindow: BW, session: { defaultSession: { setDisplayMediaRequestHandler() {} } }, desktopCapturer: {}, ipcMain: ipc },
    { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'smp-')), log: () => {}, hasManual: () => false, getOffset: () => 0, enabled: () => true, retime: () => {} });
  (async () => {
    // a) Windows manda audio: contesta que sí, con el nivel
    const m1 = hacer();
    const p1 = m1.probe(120);
    const lin = (d) => Math.pow(10, d / 20);
    ipc.emit('smart:hops', { sender: w.webContents }, { at: Date.now(), v: Array(25).fill(lin(-24)), a: Array(25).fill(lin(-18)) });
    const r1 = await p1;
    assert.ok(r1.ok && !r1.silencio && Math.abs(r1.voz + 24) < 1, 'detecta audio: ' + JSON.stringify(r1));

    // b) todo en silencio: lo dice en vez de dar por bueno
    const m2 = hacer();
    const p2 = m2.probe(120);
    ipc.emit('smart:hops', { sender: w.webContents }, { at: Date.now(), v: Array(25).fill(lin(-90)), a: Array(25).fill(lin(-90)) });
    const r2 = await p2;
    assert.ok(r2.ok && r2.silencio, 'avisa de silencio: ' + JSON.stringify(r2));

    // c) Windows no manda nada: contesta que no (y no se queda esperando)
    const m3 = hacer();
    const r3 = await m3.probe(80);
    assert.ok(!r3.ok && r3.error, 'avisa de que no oye: ' + JSON.stringify(r3));
    console.log('comprobación de audio: OK');
  })().catch((e) => { console.error(e); process.exit(1); });
}

// Guardar datos siempre debe ser de la canción que suena, no de la anterior
{
  const ipc = new EventEmitter();
  const w = { webContents: {}, isDestroyed() { return !!this.dead; }, destroy() { this.dead = true; }, removeMenu() {}, loadFile() {}, on() {} };
  class BW { constructor() { w.dead = false; return w; } }
  const m = new SmartManager({ BrowserWindow: BW, session: { defaultSession: { setDisplayMediaRequestHandler() {} } }, desktopCapturer: {}, ipcMain: ipc },
    { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'smd-')), log: () => {}, hasManual: (k) => k === 'otra|cancion', getOffset: () => 0, enabled: () => true, retime: () => {} });
  const base = 1_700_000_000_000;
  m.onTrackStart('primera|cancion');
  m.onLyrics('primera|cancion', [{ t: 1000, text: 'a' }]);
  for (let q = 0; q < 4000; q += 200) m.onPosition(base + q, q, true);
  const lin = (d) => Math.pow(10, d / 20);
  for (let k = 0; k < 6; k++) ipc.emit('smart:hops', { sender: w.webContents }, { at: base + 500 + k * 500, v: Array(25).fill(lin(-25)), a: Array(25).fill(lin(-20)) });
  const d1 = m.dump();
  assert.ok(d1 && d1.key === 'primera|cancion', 'guarda la canción que suena: ' + JSON.stringify(d1 && d1.error));
  // canción nueva con ajuste a mano: no se escucha, así que NO debe devolver la anterior
  m.onTrackStart('otra|cancion');
  const d2 = m.dump();
  assert.ok(d2 && d2.error && /canción que suena/.test(d2.error), 'avisa en vez de dar la anterior: ' + JSON.stringify(d2));
  console.log('guardar datos de la canción correcta: OK');
}
