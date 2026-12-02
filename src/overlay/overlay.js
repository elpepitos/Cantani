(() => {
  const stage = document.getElementById('stage');
  const linesEl = document.getElementById('lines');
  const root = document.documentElement;

  let S = null;                 // ajustes
  let lines = [];               // [{t,text}] (ya recolocadas si el modo inteligente midió la canción)
  let rawLines = [];            // la letra tal como vino de la fuente
  let retimeList = null;        // [{t, t2, dur}] del modo inteligente
  let vivo = null;              // { t, frac, at } avance medido en vivo
  let suave = null;             // avance que se pinta, suavizado
  let pacesLinea = [];          // ritmo por línea (para la autoevaluación)
  let els = [];                 // elementos .line
  let words = [];               // por línea: [{el, start, len}] y total de caracteres
  let songOffset = 0;           // ajuste recordado para la canción actual (ms)
  let toastTimer = null;
  let idx = -2;                 // línea activa (-1 = aún no empieza)
  let timing = { playing: false, positionMs: 0, sampledAt: Date.now() };
  let track = { active: false, lyricsState: 'idle' };
  let msgTimer = null;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // timing.js se carga antes que este archivo (ver overlay.html), así que aquí ya existe.
  // Está declarado UNA vez para todo el archivo: antes cada función se lo declaraba por su
  // cuenta y mezclaVivo() se quedó sin declararlo, así que reventaba en cada fotograma y el
  // relleno del karaoke no llegaba a pintarse nunca.
  const T = window.LyricsTiming;

  function hexToRgba(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(255,255,255,${a})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // Color de la parte de la línea activa que TODAVÍA no se ha cantado.
  // No basta con bajar la opacidad del "color resto": si alguien elige el mismo color
  // para "activo" y "resto" (o deja los dos en blanco, que es lo que trae la app de fábrica),
  // una palabra ya cantada y una que no se ha cantado quedan del mismo color y casi nadie
  // nota el relleno. Por eso aquí se oscurece de verdad hacia el negro, no solo se aclara
  // la opacidad: así la parte cantada siempre resalta sobre la que falta, sea cual sea el color elegido.
  function colorSinCantar(hex, cantidad = 0.6, alpha = 0.55) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(120,120,120,${alpha})`;
    const n = parseInt(m[1], 16);
    const r = Math.round(((n >> 16) & 255) * (1 - cantidad));
    const g = Math.round(((n >> 8) & 255) * (1 - cantidad));
    const b = Math.round((n & 255) * (1 - cantidad));
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ---------- ajustes -> CSS ----------
  function applySettings(s) {
    if (window.LyricsTiming && s) window.LyricsTiming.setModel(s.karaokeModelo);
    S = s;
    root.style.setProperty('--font', `'${s.fontFamily}'`);
    root.style.setProperty('--fs', s.fontSize + 'px');
    root.style.setProperty('--fw', s.fontWeight);
    root.style.setProperty('--active', s.activeColor);
    root.style.setProperty('--dim', s.dimColor);
    root.style.setProperty('--unfilled', colorSinCantar(s.dimColor));
    root.style.setProperty('--glowc', s.activeColor);
    root.style.setProperty('--glow-px', s.glow + 'px');
    root.style.setProperty('--shadow', s.shadow);
    root.style.setProperty('--speed', s.animSpeed + 'ms');
    const ta = s.hAlign;
    root.style.setProperty('--ta', ta);
    root.style.setProperty('--origin', ta === 'left' ? 'left center' : ta === 'right' ? 'right center' : 'center');
    document.body.classList.toggle('karaoke', !!s.karaoke);
    document.body.classList.toggle('float', !!s.float);
    document.body.classList.toggle('light', !!s.lightMode);

    // El escenario llena toda la ventana (la ventana ya tiene el tamaño y la posición de la letra)
    stage.style.cssText = 'left:0;top:0;width:100%;height:100%;';

    updateVisibility();
    // El tamaño de letra cambia las alturas: re-centrar y re-estilizar sin saltos
    requestAnimationFrame(() => { if (els.length) { styleLines(); recenter(); } });
  }

  // ---------- construir letras ----------
  /** Interpola la curva de avance de voz (valores 0..255) en una fracción 0..1. */
  function curveAt(c, frac) {
    const n = c.length;
    if (!n) return frac;
    const x = clamp(frac, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    const a = c[i], b = c[i + 1];
    return (a + (b - a) * (x - i)) / 255;
  }

  /** Con tiempos estimados, cada palabra se llena de golpe (0.35) en vez de arrastrarse (1). */
  function rampa() { return S && S.fillStyle === 'suave' ? 1 : 0.35; }

  /** Avance que se pinta: mezcla la medida en vivo con el reloj y lo suaviza (ver timing.blendLive). */
  function mezclaVivo(lineT, porReloj) {
    const ahora = performance.now();
    const dt = suave && suave.t === lineT ? ahora - (suave.at || ahora) : 0;
    const fresco = vivo && vivo.t === lineT && Date.now() - vivo.at < 900 ? vivo.frac : null;
    suave = T.blendLive(suave, { lineT, live: fresco, clock: porReloj, dtMs: dt });
    suave.at = ahora;
    return suave.v;
  }

  // ---- Autoevaluación ----
  // En las canciones que SÍ traen el tiempo de cada palabra sabemos la respuesta correcta. Se aprovecha
  // para puntuar en silencio los dos métodos que se usan cuando NO la tenemos (la estimación por sílabas
  // y el seguimiento de la voz en vivo), sin cambiar nada de lo que se ve en pantalla.
  let evalEstim = [], evalVivo = [], evalEnviado = 0;

  function medir(j, pos) {
    const info = words[j];
    if (!info || !info.realWords || info.realWords.length < 3 || !window.api.evalKaraoke) return;
    const T = window.LyricsTiming;
    const l = lines[j];
    const hueco = (lines[j + 1] ? lines[j + 1].t : l.t + 4000) - l.t;
    if (!(hueco > 600 && hueco < 12000)) return;
    if (!info.eval) {
      const m = T.lineModel(info.realWords.map((w) => w.text).join(''));
      if (m.tokens.length !== info.realWords.length) { info.eval = { skip: true }; return; }
      const dur = T.fillDuration(hueco, m.total, pacesLinea[j] || 260);
      info.eval = { m, dur, cruzado: new Array(info.realWords.length).fill(false) };
      let acc = 0;                                   // la estimación predice el instante de cada palabra
      info.realWords.forEach((w, i) => {
        evalEstim.push(Math.abs(l.t + dur * (acc / m.total) - w.t));
        acc += m.tokens[i].len + m.tokens[i].pause;
      });
      if (evalEstim.length > 600) evalEstim = evalEstim.slice(-600);
    }
    const E = info.eval;
    if (E.skip) return;
    const vf = vivo && vivo.t === l.t && Date.now() - vivo.at < 900 ? vivo.frac : null;
    if (vf != null) {                                // el seguimiento en vivo hay que observarlo
      let acc = 0;
      for (let i = 0; i < info.realWords.length; i++) {
        const inicio = acc / E.m.total;
        acc += E.m.tokens[i].len + E.m.tokens[i].pause;
        if (E.cruzado[i] || vf < inicio) continue;
        E.cruzado[i] = true;
        evalVivo.push(Math.abs(pos - info.realWords[i].t));
      }
      if (evalVivo.length > 600) evalVivo = evalVivo.slice(-600);
    }
    const ahora = Date.now();
    if (ahora - evalEnviado > 8000 && evalEstim.length > 20) {
      evalEnviado = ahora;
      const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[s.length >> 1]) : null; };
      window.api.evalKaraoke({ estimado: med(evalEstim), vivo: med(evalVivo), nEstim: evalEstim.length, nVivo: evalVivo.length });
    }
  }

  function setLines(arr) {
    evalEstim = []; evalVivo = []; evalEnviado = 0;
    clearTimeout(msgTimer);
    lines = window.LyricsTiming.cleanIntro(arr || []);
    linesEl.textContent = '';
    words = [];
    const T = window.LyricsTiming;
    // Modelo de cada línea (sílabas + pausas) y velocidad típica de la canción
    const models = lines.map((l) => (l.words ? null : T.lineModel(l.text || '♪')));
    const pace = T.tightPace(lines, models) || T.songPace(lines, models);   // ritmo medido en las líneas seguidas
    const paces = T.localPaces(lines, models, pace);
    pacesLinea = paces;
    const learned = new Map(((track && track.fills) || []).map((f) => [f.t, f]));   // relleno aprendido por el modo inteligente
    els = lines.map((l, j) => {
      const div = document.createElement('div');
      div.className = 'line';
      const span = document.createElement('span');
      span.className = 't';
      const info = { list: [], total: 0, real: false, fillMs: 0, realWords: null, learned: (l._dur ? { lead: 0, dur: l._dur, curve: l._curve } : learned.get(l.t)) || null };
      const addWord = (txt, extra) => {
        const ws = document.createElement('span');
        ws.className = 'w';
        const wb = document.createElement('span'); wb.className = 'b'; wb.textContent = txt;
        const wf = document.createElement('span'); wf.className = 'f'; wf.textContent = txt; wf.setAttribute('aria-hidden', 'true');
        ws.appendChild(wb); ws.appendChild(wf);
        span.appendChild(ws);
        info.list.push({ el: ws, ...extra });
      };
      if (l.words) {
        // La letra trae tiempos reales por palabra: se usan tal cual
        info.real = true;
        info.realWords = l.words;
        l.words.forEach((w) => {
          addWord(w.text.trim(), {});
          if (/\s$/.test(w.text)) span.appendChild(document.createTextNode(' '));
        });
      } else {
        const m = models[j];
        m.tokens.forEach((tok, i) => {
          addWord(tok.text, tok);
          if (i < m.tokens.length - 1) span.appendChild(document.createTextNode(' '));
        });
        info.total = m.total;
        const next = lines[j + 1];
        info.fillMs = T.fillDuration(next ? next.t - l.t : 4000, m.total, paces[j]);
      }
      words.push(info);
      div.appendChild(span);
      linesEl.appendChild(div);
      return div;
    });
    idx = -2;
    linesEl.classList.add('instant');
    styleLines(-1);
    recenter();
    requestAnimationFrame(() => requestAnimationFrame(() => linesEl.classList.remove('instant')));
    updateVisibility();
  }

  function showMessage(text) {
    setLines([{ t: 0, text }]);
    idx = 0;
    styleLines(0);
    recenter();
    stage.classList.remove('hidden');
    msgTimer = setTimeout(() => stage.classList.add('hidden'), 4500);
  }

  // ---------- estilo por distancia a la línea activa ----------
  function styleLines(active = idx) {
    if (!S) return;
    const half = Math.floor(S.linesVisible / 2) + 1;
    for (let j = 0; j < els.length; j++) {
      const el = els[j];
      const d = j - active;
      const a = Math.abs(d);
      let o, sc, b;
      if (active === -1) {            // antes de la primera línea: todo tenue
        o = j <= half ? S.dimOpacity * Math.max(0, 1 - j * 0.28) : 0;
        sc = 0.9; b = S.blurFar ? Math.min(j, 4) * 0.9 : 0;
      } else if (d === 0) { o = 1; sc = 1; b = 0; }
      else if (a > half) { o = 0; sc = 0.84; b = 0; }
      else {
        o = S.dimOpacity * Math.max(0, 1 - (a - 1) * 0.28);
        sc = 0.9 - Math.min(a, 3) * 0.02;
        b = S.blurFar ? Math.min(a, 4) * 0.9 : 0;
      }
      el.style.setProperty('--o', o.toFixed(3));
      el.style.setProperty('--s', sc.toFixed(3));
      el.style.setProperty('--b', b.toFixed(2) + 'px');
      el.classList.toggle('active', d === 0 && active >= 0);
    }
  }

  // Relleno por palabra. Con tiempos reales se usan; si no, se reparte por sílabas y pausas.
  // Solo se toca el estilo cuando el relleno cambió de verdad (menos trabajo por fotograma = menos tirones)
  function setWp(w, v) {
    if (w.last !== undefined && (v === w.last || (Math.abs(v - w.last) < 0.004 && v > 0 && v < 1))) return;
    w.last = v;
    w.el.style.setProperty('--wp', v.toFixed(3));
  }

  function fillWords(j, pos) {
    const info = words[j];
    if (!info) return;
    const T = window.LyricsTiming;
    if (info.real) {
      const lineEnd = lines[j + 1] ? lines[j + 1].t : lines[j].t + 4000;
      info.list.forEach((w, i) => setWp(w, T.realWordProgress(info.realWords, i, pos, lineEnd)));
      medir(j, pos);        // esta canción trae los tiempos verdaderos: sirven para puntuar los dos métodos
      return;
    }
    const lead = S ? (S.fillLeadMs || 0) : 0;
    // La duración del relleno de ESTA canción (atajos Ctrl+Alt+Shift+↑/↓) manda sobre la general
    const pct = (track && track.fillScale) || (S && S.fillScalePct) || 100;
    const scale = pct / 100;
    if (info.learned) {
      // Tiempos medidos del audio: empieza cuando entra la voz y dura lo que de verdad se canta.
      // Se limitan contra la estimación de siempre: una medida rara no puede dejar la línea mucho peor.
      const L = info.learned;
      const lo = info.fillMs * 0.4, hi = info.fillMs * 2.5;
      const dur = Math.min(hi, Math.max(lo, L.dur));
      const lead2 = Math.max(-1200, Math.min(1500, L.lead));
      const frac = clamp((pos + lead - (lines[j].t + lead2)) / dur, 0, 1);
      // Si el modo inteligente midió cómo avanza la voz dentro de la línea, el relleno la sigue:
      // se para donde el cantante se para y corre donde canta rápido.
      const doneL = (L.curve ? curveAt(L.curve, frac) : frac) * info.total;
      for (const w of info.list) setWp(w, T.wordProgress(w, doneL, L.curve ? 1 : rampa()));
      return;
    }
    const porReloj = clamp((pos + lead - lines[j].t) / (info.fillMs * scale), 0, 1);
    const done = mezclaVivo(lines[j].t, porReloj) * info.total;
    for (const w of info.list) setWp(w, T.wordProgress(w, done, rampa()));
  }

  function toast(text, ms = 1400) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  function recenter() {
    if (!els.length) return;
    const target = idx >= 0 ? els[idx] : els[0];
    const y = stage.clientHeight / 2 - (target.offsetTop + target.offsetHeight / 2);
    linesEl.style.transform = `translateY(${y}px)`;
  }

  // ---------- tiempo ----------
  // Corrección suave: cuando Windows corrige la posición unos cientos de ms, no saltamos de golpe;
  // la diferencia se va absorbiendo (constante ~700 ms). Los saltos grandes (adelantar la canción) sí son inmediatos.
  let slew = 0, slewAt = 0;
  const SLEW_TAU = 700, SLEW_MAX = 3000;
  function slewNow() {
    return slew ? slew * Math.exp(-(Date.now() - slewAt) / SLEW_TAU) : 0;
  }
  function predicted() {
    return timing.positionMs + (timing.playing ? Date.now() - timing.sampledAt : 0) + slewNow();
  }
  function currentPos() { return predicted() + (S ? S.syncOffsetMs : 0) + songOffset; }

  function findIndex(pos) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function updateVisibility() {
    const show = track.active && lines.length > 0 && !(S && S.hideWhenPaused && !timing.playing);
    if (track.lyricsState === 'none') return; // el mensaje gestiona su propia visibilidad
    stage.classList.toggle('hidden', !show);
  }

  let lastFrameAt = 0;
  let filled = false;   // en pausa se deja de recalcular el relleno
  let latido = 0;
  function frame() {
    try {
      // El latido va lo primero: si solo se mandara al dibujar, el vigilante creería que estamos
      // colgados cada vez que las letras están ocultas (pausa, instrumental) y recargaría sin parar.
      if (Date.now() - latido > 2000) { latido = Date.now(); try { window.api.overlayAlive(); } catch { /* sin canal */ } }
      if (stage.classList.contains('hidden')) { requestAnimationFrame(frame); return; }
      // Modo ligero: el relleno se actualiza a ~30 fotogramas por segundo (la mitad de trabajo)
      const tNow = performance.now();
      if (S && S.lightMode && tNow - lastFrameAt < 30) { requestAnimationFrame(frame); return; }
      lastFrameAt = tNow;  // oculto: nada que calcular
      if (S && lines.length && track.lyricsState === 'found') {
        const pos = currentPos();
        let i = findIndex(pos);
        // Red de seguridad: si la letra tiene tiempos imposibles, se usa el orden de las líneas
        if (i < 0 && lines.length && pos > lines[0].t - 1000 && !Number.isFinite(lines[0].t)) i = 0;
        if (i !== idx) {
          idx = i;
          filled = false;
          styleLines();
          recenter();
        }
        if (S.karaoke && idx >= 0 && (timing.playing || !filled)) { fillWords(idx, pos); filled = true; }
      }
      requestAnimationFrame(frame);
    } catch (err) {
      // Un fallo dentro de un fotograma no puede dejar las letras congeladas: se avisa y se sigue
      if (!frame._avisado) { frame._avisado = true; try { window.api.overlayError(String((err && err.stack) || err)); } catch { /* sin canal */ } }
      requestAnimationFrame(frame);
    }
  }

  // ---------- eventos ----------
  /** Coloca cada línea donde el modo inteligente midió que empieza la voz (y con su duración medida). */
  function applyRetime(arr) {
    if (!retimeList || !retimeList.length || !arr || !arr.length) return arr;
    // Solo se aceptan tiempos válidos: con un NaN dentro, la búsqueda de la línea actual no encontraba
    // ninguna y la letra se quedaba sin marcar (visible pero nunca en blanco).
    const m = new Map(retimeList.filter((r) => r && Number.isFinite(r.t) && Number.isFinite(r.t2) && r.t2 >= 0).map((r) => [r.t, r]));
    if (!m.size) return arr;
    return arr.map((l) => {
      const r = m.get(l.t);
      return r ? { ...l, t: r.t2, _dur: Number.isFinite(r.dur) ? r.dur : 0, _curve: Array.isArray(r.curve) ? r.curve : null } : l;
    }).sort((a, b) => a.t - b.t);
  }

  // Avance medido en vivo (modo inteligente): manda sobre la estimación mientras llegue fresco
  window.api.onLive((d) => { try { vivo = d && Number.isFinite(d.frac) ? { t: d.t, frac: d.frac, at: Date.now() } : null; } catch { vivo = null; } });

  window.api.onRetime((d) => {
    retimeList = (d && d.list && d.list.length) ? d.list : null;
    if (rawLines.length) setLines(applyRetime(rawLines));
  });

  window.api.onSettings(applySettings);

  window.api.onTrack((t) => {
    const prevKey = track.title + '|' + track.artist + '|' + (track.demo ? 'd' : '');
    const prevState = track.lyricsState;
    track = t;
    songOffset = t.songOffsetMs || 0;
    const key = t.title + '|' + t.artist + '|' + (t.demo ? 'd' : '');
    if (t.lyricsState === 'found' && t.lyrics) {
      if (key !== prevKey || prevState !== 'found') {
        rawLines = t.lyrics;
        retimeList = t.retime || null;
        setLines(applyRetime(rawLines));
        if (t.backup && !t.approx && !t.demo) toast('Letra de respaldo (YouTube Music no respondió): puede ir desfasada', 5000);
        else if (t.approx && !t.demo) toast('Letra de otra versión: puede ir desfasada. Ajusta con Ctrl+Alt+← / →', 5000);
      }
    } else if (t.lyricsState === 'none') {
      rawLines = []; retimeList = null;
      showMessage('♪  Sin letra sincronizada para esta canción');
    } else {
      setLines([]);
    }
    updateVisibility();
  });

  // Ctrl+Alt+↑ justo cuando se oye empezar una línea: calcula el ajuste exacto de la canción
  window.api.onCalibrate(() => {
    if (!lines.length || track.demo || track.lyricsState !== 'found') return;
    const base = predicted() + (S ? S.syncOffsetMs : 0);
    const T = window.LyricsTiming;
    const i = T.nearestLine(lines, base + songOffset);
    if (i < 0) { toast('Pulsa cuando empiece a cantarse una línea (acércate con Ctrl+Alt+←/→)', 3500); return; }
    window.api.setOffset(T.calibratedOffset(lines[i].t, base));
  });

  // Letra desfasada por muchos segundos: pulsa cuando oigas la PRIMERA línea cantada y se alinea esa línea con el ahora
  window.api.onCalibrateFirst(() => {
    if (!lines.length || track.demo || track.lyricsState !== 'found') return;
    const base = predicted() + (S ? S.syncOffsetMs : 0);
    window.api.setOffset(window.LyricsTiming.calibratedOffset(lines[0].t, base, 180, 60000));
  });

  // El modo inteligente manda tiempos medidos del audio mientras suena la canción
  window.api.onFills((d) => {
    const map = new Map(((d && d.fills) || []).map((f) => [f.t, f]));
    if (!map.size) return;
    lines.forEach((l, j) => { const f = map.get(l.t); if (f && words[j] && !words[j].real) words[j].learned = f; });
  });
  window.api.onToast((d) => toast(String(d.text || ''), d.ms || 3000));
  window.api.onOffset((d) => {
    songOffset = d.songOffsetMs || 0;
    if (d.toast) toast(`Sincronía de esta canción: ${songOffset > 0 ? '+' : ''}${songOffset} ms`);
  });

  window.api.onTiming((t) => {
    if (!t.playing) filled = false;
    // Ignora micro-ajustes para que las líneas no parpadeen en los bordes
    if (t.playing && timing.playing) {
      const shown = predicted();                         // lo que se ve ahora mismo
      const drift = t.positionMs - shown;
      if (Math.abs(drift) < 60) { /* micro-ajuste: se ignora */ }
      else if (Math.abs(drift) < SLEW_MAX) {
        timing = t;                                      // ancla nueva...
        slew = -drift; slewAt = Date.now();              // ...pero la pantalla se acerca poco a poco
      } else { timing = t; slew = 0; }                   // salto grande (seek, cambio de canción)
    } else { timing = t; slew = 0; }
    updateVisibility();
  });

  Promise.all([window.api.getSettings()]).then(([s]) => {
    applySettings(s);
    requestAnimationFrame(frame);
  });
})();
