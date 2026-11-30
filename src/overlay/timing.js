// Cálculos de tiempo del relleno karaoke. Sin DOM: se puede probar con Node.
(function (root) {
  const VOWEL_GROUP = /[aeiouyáéíóúüàèìòùâêîôûäëïö]+/gi;

  /** Sílabas aproximadas de una palabra (grupos de vocales; mínimo 1). */
  function syllables(word) {
    const letters = String(word).replace(/[^\p{L}]/gu, '');
    if (!letters) return 1;
    const groups = letters.match(VOWEL_GROUP);
    return Math.max(1, groups ? groups.length : 1);
  }

  /** Pausa (en "sílabas equivalentes") que el cantante hace después de esta palabra. */
  function pauseUnits(token) {
    const t = String(token).replace(/[)"'»”’\]]+$/u, '');
    if (/[.!?…]$/.test(t)) return 1.8;
    if (/[,;:]$/.test(t)) return 0.9;
    if (/[—–-]$/.test(t)) return 0.6;
    return 0;
  }

  /** Modelo de una línea: cada palabra con su tramo [start, start+len] y su pausa posterior. */
  // Palabras de apoyo (artículos, preposiciones, pronombres átonos): se cantan más rápido que el resto
  const ATONAS = new Set(('el la los las un una unos unas de del al a ante bajo con contra desde en entre hacia hasta para por segun sin so sobre tras y e o u ni que se me te lo le les nos os su sus mi mis tu tus es son fue era ' +
    'the a an of to in on at for and or but is are was were be been it its i you he she we they my your his her').split(' '));

  function lineModel(text) {
    const parts = String(text || '').split(/\s+/).filter(Boolean);
    let total = 0;
    const tokens = parts.map((p, i) => {
      const limpia = p.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      let len = syllables(p);
      if (P().atonas && len === 1 && ATONAS.has(limpia)) len = 0.7;   // se pasa por encima de ellas al cantar
      if (i === parts.length - 1) len += P().sostener;                // la última sílaba se suele sostener
      const pause = i < parts.length - 1 ? pauseUnits(p) : 0;   // la pausa final no cuenta
      const tok = { text: p, start: total, len, pause };
      total += len + pause;
      return tok;
    });
    return { tokens, total };
  }

  /** Progreso (0..1) de una palabra cuando la línea lleva `done` unidades cantadas. */
  /**
   * Avance del relleno dentro de una palabra.
   * Con tiempos estimados (sin datos por palabra) no sabemos dónde va el cantante DENTRO de la palabra,
   * así que arrastrar el borde despacio enseña un error que no podemos evitar. `rampa` hace que la palabra
   * se llene en la primera parte de su tiempo y luego se quede llena: se ve intencionado y aguanta
   * mucho mejor los desajustes de una o dos décimas.
   */
  function wordProgress(tok, done, rampa = 1) {
    const p = (done - tok.start) / tok.len;
    return Math.min(1, Math.max(0, p / Math.max(0.05, rampa)));
  }

  // Dos modelos de karaoke. "clasico" es el comportamiento de siempre; "nuevo" trae los cambios
  // pensados para canciones lentas. Se puede cambiar en Ajustes y comparar al momento.
  let MODELO = 'clasico';
  const PARAMS = {
    clasico: { paceMax: 420, pctl: 0.5, estirar: 1.4, vecinos: 1.5, atonas: false, sostener: 0, hueco: 0.95, tope: 1.0 },
    // "nuevo": la línea dura más de lo que decía la estimación por sílabas. Se llena casi todo el hueco
    // hasta la línea siguiente, salvo que el hueco sea enorme (un instrumental después de cantar).
    // "nuevo": la velocidad de canto se mide SOLO en las líneas que se cantan seguidas (donde el hueco
    // es de verdad lo que dura cantarlas) y luego se aplica a todas. Así una canción lenta no arrastra
    // el relleno ni una rápida lo acelera: el error dejaba de ser del reparto y pasaba a ser del hueco.
    // "nuevo": medido sobre 495 líneas reales de canciones con tiempo por palabra. Lo que mejor predice
    // dónde va la voz es, simplemente, repartir las sílabas a lo largo del hueco hasta la línea siguiente
    // (el 90 % del hueco). Los refinamientos que probé (sílaba final sostenida, palabras átonas, ritmo por
    // zonas) no mejoraban el error, así que no están: añadían complicación sin ganancia.
    nuevo: { paceMax: 420, pctl: 0.45, estirar: 1.4, vecinos: 2.5, atonas: false, sostener: 0, hueco: 0.9, tope: 1.8, ritmoSeguido: true }
  };
  const P = () => PARAMS[MODELO] || PARAMS.clasico;
  function setModel(m) { MODELO = (m === 'nuevo') ? 'nuevo' : 'clasico'; }

  const PACE_MIN = 140, PACE_MAX_ABS = 460;
  const pctl = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

  /**
   * Velocidad típica de canto, en ms por unidad. Se toma un percentil bajo de los huecos entre líneas:
   * los huecos incluyen las pausas en que no se canta, así que la mediana hace el relleno demasiado lento.
   */
  /** Velocidad medida solo en las líneas cantadas de corrido (hueco pequeño): ahí el hueco sí es la duración. */
  function tightPace(lines, models) {
    const r = [];
    for (let i = 0; i < lines.length - 1; i++) {
      const u = models[i] && models[i].total;
      const gap = lines[i + 1].t - lines[i].t;
      if (!u || !(gap > 0) || gap > 3200) continue;          // huecos grandes: ahí hay pausa, no informan
      r.push(gap / u);
    }
    if (r.length < 3) return null;
    r.sort((a, b) => a - b);
    return Math.min(PACE_MAX_ABS, Math.max(PACE_MIN, pctl(r, 0.5)));
  }

  function songPace(lines, models) {
    const ratios = [];
    for (let i = 0; i < lines.length - 1; i++) {
      const m = models[i];
      if (!m || m.total < 3 || lines[i].words) continue;
      const gap = lines[i + 1].t - lines[i].t;
      if (gap > 0 && gap <= 7000) ratios.push(gap / m.total);
    }
    if (ratios.length < 3) return 260;
    ratios.sort((a, b) => a - b);
    return Math.min(P().paceMax, Math.max(PACE_MIN, pctl(ratios, P().pctl)));
  }

  /**
   * Ritmo por zona de la canción: estrofas y estribillos no se cantan igual de rápido.
   * Para cada línea toma las vecinas (±3) que se cantan de corrido (sin pausa larga detrás)
   * y usa su mediana; si no hay suficientes, la velocidad global.
   */
  function localPaces(lines, models, globalPace) {
    // Con el ritmo medido en las líneas seguidas, ese ritmo vale para toda la canción: ajustarlo por
    // zonas volvería a meter el hueco (y las pausas) dentro del cálculo, que es justo lo que fallaba.
    if (P().ritmoSeguido) return lines.map(() => globalPace);
    const ratio = lines.map((l, i) => {
      const m = models[i];
      if (!m || m.total < 3 || l.words || !lines[i + 1]) return null;
      const gap = lines[i + 1].t - l.t;
      const r = gap / m.total;
      // se descartan los huecos desproporcionados (instrumentales), no las zonas lentas de verdad
      return gap > 0 && gap <= 7000 && r <= globalPace * P().vecinos ? r : null;
    });
    return lines.map((_, i) => {
      const v = [];
      for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 3); k++) if (ratio[k] != null) v.push(ratio[k]);
      if (v.length < 2) return globalPace;
      v.sort((a, b) => a - b);
      return Math.min(P().paceMax, Math.max(PACE_MIN, pctl(v, P().pctl)));
    });
  }

  /** Cuánto dura el relleno de una línea: lo que tarda en cantarse, sin pasar del hueco hasta la siguiente. */
  function fillDuration(gapMs, totalUnits, paceMs) {
    const expected = totalUnits * paceMs;
    if (P().ritmoSeguido) {
      // El hueco hasta la línea siguiente es lo que mejor aproxima lo que dura cantarla. El tope evita
      // que el relleno se arrastre cuando después de la línea viene un instrumental largo.
      return Math.max(350, Math.min(gapMs * P().hueco, expected * P().tope));
    }
    // Línea cantada de corrido (el hueco es casi lo que dura cantarla): el hueco real es mejor que la estimación
    if (gapMs <= expected * P().estirar) return Math.max(350, gapMs * (gapMs >= expected ? 0.97 : 0.95));
    // Hueco mucho mayor: después de cantar hay una pausa. El relleno termina con la voz y espera,
    // en vez de arrastrarse hasta la línea siguiente (es lo que estropeaba las canciones lentas).
    return Math.max(350, Math.min(gapMs * P().hueco, expected * P().tope));
  }

  /** Progreso de la palabra i cuando la letra trae tiempos reales por palabra. */
  function realWordProgress(words, i, pos, lineEnd) {
    const t0 = words[i].t;
    // Si la fuente da la duración de la palabra (letras por palabra), se usa: una palabra puede
    // terminar antes de que empiece la siguiente, y así el relleno no se alarga de más.
    const t1 = Number.isFinite(words[i].d) && words[i].d > 0
      ? t0 + words[i].d
      : (i + 1 < words.length ? words[i + 1].t : Math.min(lineEnd, t0 + 800));
    return Math.min(1, Math.max(0, (pos - t0) / Math.max(80, t1 - t0)));
  }

  /** Línea (con texto) cuyo inicio está más cerca de `pos`. -1 si no hay ninguna a menos de maxDist. */
  function nearestLine(lines, pos, maxDist = 6000) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].text) continue;
      const d = Math.abs(lines[i].t - pos);
      if (d < bd) { bd = d; best = i; }
    }
    return bd <= maxDist ? best : -1;
  }

  /**
   * Ajuste exacto de la canción al pulsar el atajo justo cuando se oye empezar `lineT`.
   * `base` = posición sin el ajuste de la canción; `reaction` = retraso humano al pulsar.
   */
  function calibratedOffset(lineT, base, reaction = 180, limit = 15000) {
    const v = Math.round((lineT + reaction - base) / 10) * 10;
    return Math.max(-limit, Math.min(limit, v));
  }

  /**
   * Quita lo que no se canta: líneas solo entre paréntesis/corchetes, como "(One, two, three, four)",
   * y las líneas vacías o ♪ del principio. Así la letra no "arranca" con el conteo o la intro.
   * Los ♪ del medio se conservan (son los instrumentales).
   */
  function cleanIntro(lines) {
    const isNoise = (t) => {
      const x = (t || '').trim();
      return !x || /^[♪♫♬\s.\-–—]+$/.test(x) || /^[\(\[].*[\)\]]$/.test(x);
    };
    const out = lines.filter((l) => !/^[\(\[].*[\)\]]$/.test((l.text || '').trim()));
    let k = 0;
    while (k < out.length && isNoise(out[k].text)) k++;
    return out.slice(k);
  }

  /**
   * Mezcla el avance medido en vivo con el del reloj, suavizado.
   * `prev` es el estado anterior { t, v }; devuelve el nuevo. Nunca salta y nunca retrocede dentro
   * de una línea: si la voz deja de detectarse, el reloj impide que el relleno se quede congelado.
   */
  function blendLive(prev, { lineT, live, clock, dtMs, tau = 140 }) {
    const c = Math.min(1, Math.max(0, clock));
    let st = prev && prev.t === lineT ? prev : { t: lineT, v: c };
    const objetivo = Number.isFinite(live)
      ? Math.max(0.65 * Math.min(1, Math.max(0, live)) + 0.35 * c, c * 0.55)
      : c;
    const k = 1 - Math.exp(-Math.max(0, Math.min(250, dtMs)) / tau);
    const v = Math.min(1, Math.max(st.v, st.v + (objetivo - st.v) * k));
    return { t: lineT, v };
  }

  const api = { setModel, tightPace, localPaces, blendLive, cleanIntro, syllables, pauseUnits, lineModel, wordProgress, songPace, fillDuration, realWordProgress, nearestLine, calibratedOffset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LyricsTiming = api;
})(typeof window !== 'undefined' ? window : globalThis);
