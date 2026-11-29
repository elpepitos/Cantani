/**
 * Modo inteligente (en pruebas, desactivado por defecto).
 *
 * Escucha el audio del sistema mientras suena una canción, detecta en qué momentos canta alguien y empareja
 * esos tramos con las líneas de la letra. Con eso RECOLOCA cada línea donde de verdad se canta (no un simple
 * desplazamiento: también sirve cuando la letra es de otra grabación, con otro ritmo) y mide cuánto dura cada
 * línea, que es lo que usa el relleno karaoke.
 *
 * Reglas: nunca pisa un ajuste hecho a mano; todo lo que aplica queda a prueba y se deshace solo si las
 * mediciones siguientes lo contradicen; y lo que confirma se guarda para las próximas veces que suene.
 */
const fs = require('fs');
const path = require('path');
const { median } = require('./onset');
const { voiceSegments, matchLines, retime, lineCurve } = require('./align');
const { LiveFollower } = require('./live');

const MAX_CAPTURE_MS = 12 * 60 * 1000;   // tope de seguridad por canción
const RETRY_AFTER_MS = 7 * 24 * 3600 * 1000;
const SOFT_TRIES = 3;                    // un resultado no concluyente se reintenta las próximas veces que suene
const MIN_HOPS = 1250;                   // ~25 s de audio antes del primer intento
const STEP_HOPS = 350;                   // se vuelve a intentar cada ~7 s de audio nuevo
const CONFIRM_TOL_MS = 300;              // dos medidas que coinciden dentro de esto se confirman
const DOUBT_TOL_MS = 400;                // si se separan más que esto dos veces, se deshace

class SmartManager {
  /**
   * electron: { BrowserWindow, session, desktopCapturer, ipcMain }
   * opts: { dir, log(msg), hasManual(key), getOffset(key), enabled(), retime(key, lista) }
   */
  constructor(electron, opts) {
    this.e = electron; this.o = opts;
    this.file = path.join(opts.dir, 'smart-retime-v5.json');
    this.db = this._load(this.file);
    this.win = null;
    this.s = null;
    this.note = ''; this.status = 'inactivo';
    this.live = new LiveFollower();
    this.handlerSet = false;
    const ipc = electron.ipcMain;
    ipc.on('smart:hops', (ev, d) => this._onHops(ev, d));
    ipc.on('smart:ready', (ev) => { if (this._mine(ev)) this.status = 'escuchando'; });
    ipc.on('smart:stage', (ev, p) => {
      if (!this._mine(ev)) return;
      this.stage = String(p || '');
      if (this.probing) this.probing.pasos.push(this.stage);
      this.o.log('modo inteligente (captura): ' + this.stage);
    });
    ipc.on('smart:error', (ev, m) => {
      if (!this._mine(ev)) return;
      this.o.log('modo inteligente: ' + m);
      this.status = 'error: ' + m; this.probeError = m;
      if (this.probing) this.probing.fin({ ok: false, error: m, pasos: this.probing.pasos, ultimo: this.probing.pasos[this.probing.pasos.length - 1] || 'no llegó a pedir permiso' });
      this._close(); this.s = null;
    });
  }

  _load(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; } }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.db)); } catch { /* sin permisos */ } }
  _mine(ev) { return this.win && !this.win.isDestroyed() && ev.sender === this.win.webContents; }

  describe() {
    return [this.o.enabled() ? 'activado' : 'desactivado', this.status, this.note].filter(Boolean).join(' · ');
  }

  /** Canción nueva: aplica lo que ya se sabe de ella y decide si hace falta escuchar. */
  onTrackStart(key) {
    this._finish();
    this.currentKey = key || null;
    this.note = '';
    if (!this.o.enabled() || !key) { this.status = this.o.enabled() ? 'sin canción' : 'inactivo'; return; }
    const prev = this.db[key];
    const manual = this.o.hasManual(key);
    if (prev && prev.applied && prev.list && prev.list.length && !manual) {
      this.o.retime(key, prev.list);                       // ya medida otra vez: se aplica al momento
      this.note = `letra recolocada: ${prev.list.length} líneas${prev.escala ? ` (ritmo ${prev.escala})` : ''}`;
    }
    // La captura sigue siempre (el karaoke en vivo la necesita); analizar el desfase es aparte
    const firm = prev && prev.applied === true;
    const yaMedida = firm && Date.now() - prev.at < RETRY_AFTER_MS;
    const agotado = prev && !firm && (prev.fails || 1) >= SOFT_TRIES;
    const analizar = !manual && !yaMedida && !agotado;
    this.s = { key, startedAt: Date.now(), hops: [], log: [], lines: null, applied: null, confirms: 0, doubts: 0, lastN: 0, done: false, lastPos: null, at: 0, analizar };
    this.status = 'arrancando captura';
    if (this.o.notify) this.o.notify('Modo inteligente: escuchando esta canción…');
    this._openWindow();
  }

  /** Letras listas (ya sin la intro que no se canta). */
  onLyrics(key, lines) {
    const prev = this.db[key];
    if (prev && prev.applied && prev.list && prev.list.length && this.o.enabled() && !this.o.hasManual(key)) this.o.retime(key, prev.list);
    if (this.s && this.s.key === key) { this.s.lines = lines || []; this.live.setLines(lines || []); }
  }

  /** Posición de la canción en cada lectura: convierte la hora de cada medida en posición de la canción. */
  onPosition(now, posMs, playing) {
    const s = this.s;
    if (!s || s.done) return;
    // La misma canción empezada otra vez (no hay cambio de pista): se reinicia el análisis
    if (s.lastPos != null && posMs < 3000 && s.lastPos - posMs > 15000) {
      const key = s.key, lines = s.lines;
      this.onTrackStart(key);
      if (this.s && lines) this.onLyrics(key, lines);
      return;
    }
    s.lastPos = posMs;
    s.log.push({ t: now, c: posMs - now, pl: !!playing });
    if (s.log.length > 6000) s.log.shift();
    if (now - s.startedAt > MAX_CAPTURE_MS) this._finish();
  }

  stop() { this._finish(); this.live.reset(); }

  /** Avance del karaoke medido en vivo para la línea que empieza en `lineT`, o null si no se puede asegurar. */
  liveProgress(lineT, gapMs) {
    if (!this.o.enabled() || !this.s) return null;
    return this.live.progress(lineT, gapMs);
  }

  /**
   * Comprueba en unos segundos si Windows nos está dando el audio del sistema y a qué nivel.
   * Sirve para saber de una vez si el modo inteligente puede trabajar en este ordenador.
   */
  probe(ms = 14000) {
    return new Promise((resolve) => {
      if (this.probing) { resolve({ ok: false, error: 'ya hay una comprobación en marcha' }); return; }
      const abierta = !!(this.win && !this.win.isDestroyed());
      const fin = (r) => {
        if (!this.probing) return;
        clearTimeout(this.probing.timer);
        this.probing = null;
        if (!abierta && !this.s) this._close();
        resolve(r);
      };
      this.probing = { niveles: [], pasos: [], fin, timer: setTimeout(() => {
        const n = this.probing ? this.probing.niveles : [];
        const pasos = this.probing ? this.probing.pasos : [];
        if (!n.length) { fin({ ok: false, error: this.probeError || 'no llegó audio', pasos, ultimo: pasos[pasos.length - 1] || 'ni siquiera arrancó la ventana' }); return; }
        const dbv = median(n.map((x) => x.v)), dba = median(n.map((x) => x.a));
        fin({ ok: true, muestras: n.length, voz: Math.round(dbv * 10) / 10, total: Math.round(dba * 10) / 10, silencio: dba < -55, pasos });
      }, ms) };
      this.probeError = null;
      if (!abierta) {
        this.probeOnly = true;
        this._openWindowForce();
      }
    });
  }

  /** Abre la ventana de captura aunque no haya sesión (solo para la comprobación). */
  _openWindowForce() { const s = this.s; this.s = this.s || { probe: true }; this._openWindow(); if (!s && this.s && this.s.probe) this.s = null; }

  /** Datos medidos (para depurar con audio real): nivel de voz y nivel total, más los tiempos de la letra. */
  dump() {
    // Siempre de la canción que suena AHORA: si no hay datos de ella, se dice por qué
    // (antes devolvía la última canción escuchada, que podía ser otra).
    const actual = [this.s, this.last].find((x) => x && x.key && x.key === this.currentKey);
    if (!actual) {
      return { error: this.currentKey
        ? `No hay audio grabado de la canción que suena. Motivo: ${this.describe()}. Enciende el modo inteligente y deja sonar la canción desde el principio.`
        : 'No hay ninguna canción sonando.' };
    }
    const s = actual;
    if (!s.hops || s.hops.length < 50) return { error: 'Todavía hay muy poco audio de esta canción: déjala sonar al menos medio minuto.' };
    const hops = this._toHops(s);
    if (!hops.length) return { error: 'Aún no se pudo situar el audio dentro de la canción: déjala sonar un poco más.' };
    return {
      key: s.key, offsetMs: this.o.getOffset(s.key), hopMs: 20, estado: this.describe(),
      lines: (s.lines || []).map((l) => ({ t: l.t, n: (l.text || '').length })),   // solo tiempos y longitud, sin la letra
      p: hops.map((h) => Math.round(h.p)),
      v: hops.map((h) => Math.round(2000 * Math.log10(h.v + 1e-5)) / 100),         // dB con 2 decimales
      a: hops.map((h) => Math.round(2000 * Math.log10(h.a + 1e-5)) / 100)
    };
  }

  // ---- interno ----
  _openWindow() {
    const { BrowserWindow, session } = this.e;
    if (!this.s) return;
    if (!this.handlerSet) {
      this.handlerSet = true;
      session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
        try {
          // Se concede pantalla + audio del sistema: sin una fuente de vídeo, Windows puede quedarse
          // sin contestar (ni permiso ni error). La pista de vídeo se tira enseguida en la ventana.
          const src = await this.e.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
          cb({ video: src[0], audio: 'loopback' });
        } catch (err) { this.o.log('modo inteligente: no se pudo preparar la captura: ' + err.message); cb({}); }
      });
    }
    try {
      this.win = new BrowserWindow({
        show: false, width: 200, height: 100, skipTaskbar: true,
        webPreferences: { preload: path.join(__dirname, 'preload-capture.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
      });
      this.win.removeMenu();
      this.win.loadFile(path.join(__dirname, 'capture.html'));
      this.win.on('closed', () => { this.win = null; });
    } catch (err) { this.o.log('modo inteligente: ' + err.message); this.status = 'no se pudo abrir la captura'; this.s = null; }
  }

  _close() {
    if (this.win && !this.win.isDestroyed()) { try { this.win.destroy(); } catch { /* ya cerrada */ } }
    this.win = null;
  }

  _onHops(ev, d) {
    if (this.probing && d && Array.isArray(d.v) && d.v.length) {
      const db = (x) => 20 * Math.log10(x + 1e-5);
      for (let i = 0; i < d.v.length; i++) this.probing.niveles.push({ v: db(d.v[i]), a: db(d.a[i]) });
    }
    const s = this.s;
    if (!s || s.done || !this._mine(ev) || !d || !Array.isArray(d.v)) return;
    const n = d.v.length;
    const nuevos = [];
    for (let i = 0; i < n; i++) { const h = { t: d.at - (n - 1 - i) * 20 - 20, v: d.v[i], a: d.a[i] }; s.hops.push(h); nuevos.push(h); }
    const vivos = [];
    for (const h of nuevos) { const c = this._cAt(s.log, h.t); if (c != null && h.t + c >= 0) vivos.push({ p: h.t + c, v: h.v }); }
    if (vivos.length) this.live.onHops(vivos);
    this._analyze();
  }

  /** Desfase constante (posición de la canción - hora de pared) cerca de la hora t, solo con lecturas en reproducción. */
  _cAt(log, t) {
    let lo = 0, hi = log.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (log[m].t < t) lo = m + 1; else hi = m; }
    const v = [];
    for (let i = lo - 1; i >= 0 && t - log[i].t <= 1500; i--) if (log[i].pl) v.push(log[i].c);
    for (let i = lo; i < log.length && log[i].t - t <= 1500; i++) if (log[i].pl) v.push(log[i].c);
    return v.length >= 3 ? median(v) : null;
  }

  _toHops(s) {
    const out = [];
    for (const h of s.hops) {
      const c = this._cAt(s.log, h.t);
      if (c == null) continue;
      const p = h.t + c;
      if (p >= 0) out.push({ p, v: h.v, a: h.a });
    }
    return out;
  }

  _giveUpAlign() {
    const s = this.s;
    if (!s || !s.needAlign) return;
    s.needAlign = false; s.needOffset = false;
    const was = this.db[s.key];
    this.db[s.key] = { at: Date.now(), applied: false, fails: ((was && was.fails) || 0) + 1, reason: 'no se pudo alinear' };
    this._save(this.file, this.db);
    if (!this.offsetNote) this.offsetNote = 'sin cambios (no se pudo alinear)';
  }

  _decide(s, rec, note) {
    s.needOffset = false; s.needAlign = false;
    const was = this.db[s.key];
    const firm = rec.applied === true || rec.reason === 'ya va bien';
    this.db[s.key] = { at: Date.now(), ...rec, fails: firm ? 0 : ((was && was.fails) || 0) + 1 };
    this._save(this.file, this.db);
    this.offsetNote = note;
    this.status = s.needFills ? 'aprendiendo el relleno' : 'terminado';
  }


  /** Analiza lo escuchado: detecta los tramos de voz, los empareja con la letra y recoloca las líneas. */
  _analyze() {
    const s = this.s;
    if (!s || s.done || !s.lines || !s.lines.length || !s.analizar) return;
    if (s.hops.length < MIN_HOPS || s.hops.length - s.at < STEP_HOPS || s.log.length < 8) return;
    s.at = s.hops.length;
    const hops = this._toHops(s);
    if (hops.length < MIN_HOPS) return;
    const segs = voiceSegments(hops);
    const res = matchLines(segs, s.lines);
    this.o.log(`modo inteligente: tramos ${segs.length} · ${JSON.stringify({ off: res.offsetMs, cob: res.coverage, sep: res.sep, res: res.residualMs, esc: res.escala, no: res.reason })}`);
    if (!res.apply) { this.note = `buscando… (${res.reason || 'sin datos'})`; return; }
    const list = retime(res, s.lines);
    // Para cada línea medida, cómo avanza la voz dentro de ella (el relleno karaoke la seguirá)
    const porT = new Map(res.matched.map((x) => [x.t, x]));
    for (const it of list) {
      const mt = porT.get(it.t);
      if (!mt || mt.dentro) continue;
      const c = lineCurve(hops, mt.s, mt.e);
      if (c) it.curve = c;
    }
    if (list.length < 8) { this.note = 'buscando… (pocas líneas)'; return; }
    const medidas = list.filter((x) => x.medido).length;

    if (!s.applied) {                                  // primera vez: se aplica a prueba
      s.applied = { list, res };
      this.o.retime(s.key, list);
      this.note = `probando: ${medidas} líneas medidas${res.escala ? ` (ritmo ${res.escala})` : ''}`;
      this.status = 'comprobando el ajuste';
      return;
    }
    // comprobación: la nueva medida debe decir casi lo mismo que la aplicada
    const antes = new Map(s.applied.list.map((x) => [x.t, x.t2]));
    const difs = list.filter((x) => antes.has(x.t)).map((x) => Math.abs(x.t2 - antes.get(x.t)));
    const dif = difs.length ? median(difs) : Infinity;
    if (dif <= CONFIRM_TOL_MS) {
      s.confirms++; s.doubts = 0;
      s.applied = { list, res };                       // la nueva suele cubrir más líneas
      this.o.retime(s.key, list);
      this.note = `${medidas} líneas medidas${res.escala ? ` (ritmo ${res.escala})` : ''} · comprobado ${Math.min(s.confirms, 2)}/2`;
      if (s.confirms >= 2) {
        this.db[s.key] = { at: Date.now(), applied: true, list, escala: res.escala || null, coverage: res.coverage, fails: 0 };
        this._save();
        this.status = 'ajustada';
      }
      return;
    }
    if (dif > DOUBT_TOL_MS) {
      s.doubts++;
      this.note = `comprobando… (la nueva medida cambia ${Math.round(dif)} ms)`;
      if (s.doubts >= 2) {
        this.o.retime(s.key, []);                      // se deshace: la letra vuelve a sus tiempos originales
        s.applied = null; s.done = true;
        const was = this.db[s.key];
        this.db[s.key] = { at: Date.now(), applied: false, fails: ((was && was.fails) || 0) + 1, reason: 'medidas contradictorias' };
        this._save();
        this.status = 'deshecho';
        this.note = 'las medidas no coincidían: letra original';
        this._close();
      }
    }
  }

  _finish() {
    const s = this.s;
    this.s = null;
    if (s && s.hops && s.hops.length > 50) this.last = s;   // se conserva para poder guardar los datos después
    if (s && !s.done) {
      s.done = true;
      if (s.applied && s.confirms < 2) {                     // se acabó la canción antes de confirmarlo: se guarda como no firme
        this.db[s.key] = { at: Date.now(), applied: true, list: s.applied.list, escala: (s.applied.res || {}).escala || null, coverage: (s.applied.res || {}).coverage, fails: 0, sinConfirmar: true };
        this._save();
      } else if (!s.applied) {
        const was = this.db[s.key];
        if (!was || !was.applied) { this.db[s.key] = { at: Date.now(), applied: false, fails: ((was && was.fails) || 0) + 1, reason: 'no se pudo medir' }; this._save(); }
      }
      this.status = 'terminado';
    }
    this._close();
  }
}

module.exports = { SmartManager };
