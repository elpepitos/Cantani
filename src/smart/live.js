/**
 * Seguidor de voz EN VIVO.
 *
 * Mientras suena la canción, mide a cada momento si hay voz y hace avanzar el relleno del karaoke
 * al ritmo real del cantante: si se para a mitad de verso, el relleno se para; si corre, corre.
 * Funciona desde la primera escucha, no necesita analizar la canción entera ni guardar nada,
 * y se calibra solo con las primeras líneas (no hay nada que configurar).
 *
 * Si en algún momento no está seguro, devuelve null y el karaoke usa la estimación de siempre.
 */
const DB = (x) => 20 * Math.log10(x + 1e-5);
const pctl = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

class LiveFollower {
  constructor(opt = {}) {
    this.o = {
      ventanaMs: 25000,      // cuánto audio reciente se usa para decidir qué es voz y qué no
      hopMs: 20,
      thrLo: 0.2, thrHi: 0.85, thrMix: 0.45,
      ratioInicial: 0.85,    // proporción del hueco que se suele cantar, hasta medirla en esta canción
      minMuestras: 150,      // 3 s de audio antes de fiarse
      ...opt
    };
    this.reset();
  }

  reset() {
    this.niveles = [];       // [{p, db}] audio reciente, en posición de la canción
    this._thr = null; this._thrAt = null;
    this.lines = [];
    this.idx = -1;           // línea en curso
    this.cantadoMs = 0;      // tiempo con voz acumulado en la línea en curso
    this.ultimoP = null;
    this.ratios = [];        // (tiempo cantado / hueco) de las líneas ya pasadas
    this.frac = 0;
  }

  /** Tiempos de las líneas (ya recolocados si hiciera falta), ordenados. */
  setLines(lines) {
    this.lines = (lines || []).filter((l) => l && l.text).map((l) => l.t);
    this.idx = -1; this.cantadoMs = 0; this.ratios = []; this.frac = 0;
  }

  /** Nuevas medidas de audio, ya convertidas a posición de la canción: [{p, v}] */
  onHops(hops) {
    if (!hops || !hops.length) return;
    for (const h of hops) this.niveles.push({ p: h.p, db: DB(h.v) });
    const corte = this.niveles[this.niveles.length - 1].p - this.o.ventanaMs;
    while (this.niveles.length > 200 && this.niveles[0].p < corte) this.niveles.shift();
    const thr = this.umbral();
    if (thr == null) return;
    for (const h of hops) {
      const pos = h.p;
      if (this.ultimoP != null && pos <= this.ultimoP) continue;
      const i = this.lineaEn(pos);
      if (i !== this.idx) { this.cerrarLinea(); this.idx = i; this.cantadoMs = 0; this.frac = 0; }
      if (i >= 0 && DB(h.v) > thr) this.cantadoMs += this.o.hopMs;
      this.ultimoP = pos;
    }
  }

  /**
   * Umbral de voz adaptado al audio reciente; null si todavía hay poco.
   * Se recalcula como mucho una vez por segundo: hacerlo en cada medida ordenaba miles de valores
   * 50 veces por segundo y eso sí se notaba en equipos justos.
   */
  umbral() {
    if (this.niveles.length < this.o.minMuestras) return null;
    const ultimo = this.niveles[this.niveles.length - 1].p;
    if (this._thrAt != null && Math.abs(ultimo - this._thrAt) < 1000) return this._thr;
    const db = this.niveles.map((x) => x.db).sort((a, b) => a - b);
    const en = (q) => db[Math.min(db.length - 1, Math.floor(q * db.length))];
    const lo = en(this.o.thrLo), hi = en(this.o.thrHi);
    this._thrAt = ultimo;
    this._thr = (hi - lo < 4) ? null : lo + (hi - lo) * this.o.thrMix;   // nivel plano: no se distingue voz
    return this._thr;
  }

  lineaEn(pos) {
    const L = this.lines;
    let lo = 0, hi = L.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (L[m] <= pos) lo = m + 1; else hi = m; }
    return lo - 1;
  }

  /** Al cambiar de línea se guarda qué proporción del hueco se cantó: así se calibra sola. */
  cerrarLinea() {
    const i = this.idx;
    if (i < 0 || i >= this.lines.length - 1) return;
    const hueco = this.lines[i + 1] - this.lines[i];
    if (hueco < 600 || hueco > 12000) return;
    const r = this.cantadoMs / hueco;
    if (r > 0.15 && r < 1.05) { this.ratios.push(r); if (this.ratios.length > 12) this.ratios.shift(); }
  }

  /** Proporción del hueco que se canta en esta canción (se aprende sobre la marcha). */
  ratio() { return this.ratios.length >= 3 ? median(this.ratios) : this.o.ratioInicial; }

  /**
   * Avance del relleno para la línea que empieza en `lineT`, o null si no se puede asegurar.
   * No retrocede nunca dentro de una misma línea.
   */
  progress(lineT, gapMs) {
    if (this.idx < 0 || this.lines[this.idx] !== lineT) return null;
    if (this.umbral() == null || !(gapMs > 0)) return null;
    const objetivo = gapMs * this.ratio();
    if (objetivo < 300) return null;
    const f = Math.max(0, Math.min(1, this.cantadoMs / objetivo));
    this.frac = Math.max(this.frac, f);
    return this.frac;
  }

  /** Al empezar una línea nueva el avance vuelve a cero. */
  nuevaLinea() { this.frac = 0; }
}

module.exports = { LiveFollower };
