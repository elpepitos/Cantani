const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { fetchYtmLyrics } = require('./ytmusic');
const { fetchWordLyrics } = require('./netease');
const UA = 'LyricsOverlay/1.0 (personal desktop overlay)';

const TS = String.raw`(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?`;
const toMs = (m, a = 1) => parseInt(m[a], 10) * 60000 + parseInt(m[a + 1], 10) * 1000 +
  (m[a + 2] ? parseInt(m[a + 2].padEnd(3, '0').slice(0, 3), 10) : 0);

/**
 * LRC -> [{t, text, words?}] ordenado por tiempo.
 *  - respeta la etiqueta [offset:±ms] (positivo = las letras salen antes, como manda el formato)
 *  - si la línea trae marcas por palabra <mm:ss.xx>, devuelve words: [{t, text}] con tiempos reales
 */
function parseLrc(text) {
  const src = String(text || '');
  const offM = /^\[offset:\s*([+-]?\d+)\s*\]/im.exec(src);
  const offset = offM ? parseInt(offM[1], 10) : 0;
  const shift = (t) => Math.max(0, t - offset);
  const lineRe = new RegExp(String.raw`\[${TS}\]`, 'g');
  const wordRe = new RegExp(String.raw`<${TS}>([^<]*)`, 'g');
  const out = [];
  for (const raw of src.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(lineRe)];
    if (!stamps.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '');
    const lineText = body.replace(new RegExp(String.raw`<${TS}>`, 'g'), '').replace(/\s+/g, ' ').trim();
    let words = [...body.matchAll(wordRe)]
      .map((m) => ({ t: shift(toMs(m)), text: m[4] }))
      .filter((w) => w.text.trim());
    if (words.length < 2) words = null;
    for (const m of stamps) {
      const entry = { t: shift(toMs(m)), text: lineText };
      if (words) entry.words = words.map((w) => ({ t: w.t, text: w.text }));
      out.push(entry);
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

function cleanArtist(a) {
  return String(a || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s+/g, ' ').trim();
}

function cleanTitle(t) {
  return String(t || '')
    .replace(/\s*[(\[{][^)\]}]*(official|video|audio|lyrics?|letra|visualizer|\bhd\b|\bhq\b|4k|remaster(ed)?|\bmv\b|explicit)[^)\]}]*[)\]}]/gi, '')
    .replace(/\s*[-–|]\s*(official.*|lyrics?.*|letra.*)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Combinaciones artista/título a probar (YouTube suele traer "Artista - Canción" en el título). */
function buildCandidates({ artist, title, app }) {
  const a = cleanArtist(artist);
  const t = cleanTitle(title);
  const list = [{ artist: a, title: t }];
  const isSpotify = /spotify/i.test(app || '');
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m && !isSpotify) list.unshift({ artist: cleanArtist(m[1]), title: cleanTitle(m[2]) });
  const seen = new Set();
  return list.filter((c) => {
    const k = (c.artist + '|' + c.title).toLowerCase();
    if (!c.title || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('LRCLIB HTTP ' + r.status);
  return r.json();
}

function hasSynced(x) {
  return x && typeof x.syncedLyrics === 'string' && x.syncedLyrics.trim().length > 0;
}

async function lrclibGet(c, durationSec, album) {
  const u = new URL('https://lrclib.net/api/get');
  u.searchParams.set('artist_name', c.artist);
  u.searchParams.set('track_name', c.title);
  if (album) u.searchParams.set('album_name', album);
  if (durationSec) u.searchParams.set('duration', String(Math.round(durationSec)));
  const j = await getJson(u);
  return hasSynced(j) ? j : null;
}

async function lrclibSearch(c, durationSec) {
  const u = new URL('https://lrclib.net/api/search');
  u.searchParams.set('track_name', c.title);
  if (c.artist) u.searchParams.set('artist_name', c.artist);
  const arr = await getJson(u);
  if (!Array.isArray(arr)) return null;
  const synced = arr.filter(hasSynced);
  if (!synced.length) return null;
  if (!durationSec) return synced[0];
  synced.sort((a, b) => Math.abs((a.duration || 0) - durationSec) - Math.abs((b.duration || 0) - durationSec));
  return synced[0];
}

// Versiones que son la MISMA grabación acelerada o ralentizada: sus letras se pueden calcular
// exactamente a partir de las del original, multiplicando los tiempos.
const SPEED_RE = /\b(slowed|slow(ed)? ?(down|\+ ?reverb|and reverb)?|ralentizad[ao]|sped ?up|speed ?up|spedup|acelerad[ao]|nightcore|daycore)\b/i;

/** Título sin la coletilla de velocidad: "For my girl - slowed" -> "For my girl". */
function baseTitle(title) {
  let t = String(title || '');
  t = t.replace(/\s*[([{][^)\]}]*\b(slowed|sped ?up|speed ?up|nightcore|daycore|reverb)\b[^)\]}]*[)\]}]/gi, '');
  t = t.replace(/\s*[-–—]\s*[^-–—]*\b(slowed|sped ?up|speed ?up|nightcore|daycore|reverb)\b.*$/i, '');
  return t.replace(/\s+/g, ' ').trim();
}

/** ¿El título dice que es una versión acelerada o ralentizada? */
function isSpeedVariant(title) {
  const t = String(title || '');
  const m = t.match(/\s[-–—]\s(.+)$/) || t.match(/[([{]([^)\]}]+)[)\]}]\s*$/);
  return !!(m && SPEED_RE.test(m[1])) && baseTitle(t).length > 1;
}

/**
 * Estira o encoge unos tiempos: una versión "slowed" es la original multiplicada por un factor.
 * Se aplica a las líneas y, si las hay, a cada palabra.
 */
function rescale(lines, factor) {
  const f = (t) => Math.round(t * factor);
  return lines.map((l) => {
    const out = { ...l, t: f(l.t) };
    if (l.words) out.words = l.words.map((w) => ({ ...w, t: f(w.t), d: Number.isFinite(w.d) ? Math.max(60, Math.round(w.d * factor)) : w.d }));
    return out;
  });
}

const VERSION_RE = /\b(red bull|symphonic|sinf[oó]nic|live|en vivo|ac[uú]stic|acoustic|unplugged|slowed|sped ?up|speed ?up|remix|rmx|version|versi[oó]n|edit|mix|instrumental|karaoke|demo|session|sessions|tiny desk|mtv|radio edit|extended|club|vip|reverb)\b/i;

/**
 * ¿El título dice que es una versión concreta (en vivo, sinfónica, slowed, remix...)?
 * Importa porque YouTube Music suele colgar de esas versiones la letra de la grabación ORIGINAL,
 * con los tiempos del estudio, que no valen para otra interpretación.
 */
function hasVersionTag(title) {
  const t = String(title || '');
  const m = t.match(/\s[-–—]\s(.+)$/) || t.match(/[([{]([^)\]}]+)[)\]}]\s*$/);
  return !!(m && VERSION_RE.test(m[1]));
}

const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * De una lista de LRCLIB, la entrada que es exactamente ESTA versión: mismo título completo
 * (con su coletilla) y prácticamente la misma duración. Es la única señal fiable de "misma grabación".
 */
function pickExactVersion(arr, title, durationSec, tolSec = 3) {
  if (!Array.isArray(arr) || !durationSec) return null;
  const want = norm(title);
  const cand = arr.filter((x) => hasSynced(x) && norm(x.trackName) === want &&
    Math.abs((x.duration || 0) - durationSec) <= tolSec);
  if (!cand.length) return null;
  cand.sort((a, b) => Math.abs(a.duration - durationSec) - Math.abs(b.duration - durationSec));
  return cand[0];
}

/** Fuentes cuya duración es la de la pista (Spotify, Apple Music...), no la de un video. */
function isStrictSource(app) {
  return /spotify|applemusic|deezer|tidal|amazonmusic/i.test(app || '');
}

/**
 * Devuelve { lines: [{t,text}], approx } o null.
 * approx = true cuando la única letra encontrada es de una versión con duración distinta
 * (remix, edición corta...): puede ir desfasada.
 */
async function fetchLyrics(track, cacheDir, mode = 'ytm-first') {
  const durationSec = track.durationMs ? track.durationMs / 1000 : 0;
  const strict = isStrictSource(track.app);
  const tol = strict ? 6 : 25; // en YouTube la duración incluye intros/outros del video
  const key = crypto.createHash('sha1')
    .update(`v9|${mode}|${track.artist}|${track.title}|${Math.round(durationSec / 5)}`.toLowerCase()).digest('hex');
  const cacheFile = cacheDir ? path.join(cacheDir, key + '.json') : null;
  try {
    if (cacheFile && fs.existsSync(cacheFile)) {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cached && Array.isArray(cached.lines) && cached.duration > 0) return cached;
    }
  } catch { /* caché dañada: se ignora */ }

  let fallback = null;
  const consider = (hit) => {
    if (!hit) return null;
    const lines = parseLrc(hit.syncedLyrics);
    if (!lines.length) return null;
    const diff = durationSec && hit.duration ? Math.abs(hit.duration - durationSec) : 0;
    if (diff <= tol) return { lines, approx: false, duration: hit.duration || 0 };
    if (!fallback || diff < fallback.diff) fallback = { lines, approx: true, diff, duration: hit.duration || 0 };
    return null;
  };
  const save = (result) => {
    try {
      if (cacheFile && !(ytmFailed && result.source !== 'YouTube Music')) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify({ lines: result.lines, approx: result.approx, duration: result.duration || 0, source: result.source || 'LRCLIB' }));
      }
    } catch { /* sin caché, no pasa nada */ }
    return { lines: result.lines, approx: result.approx, duration: result.duration || 0, source: result.source || 'LRCLIB', backup: ytmFailed && mode !== 'lrclib' };
  };

  // Hasta 2 intentos. Distingue "no la tiene" (null) de "falló la red/servicio" (ytmFailed):
  // si falló, la letra de respaldo se usa pero NO se guarda en caché, para reintentar YouTube Music la próxima vez.
  let ytmFailed = false;
  const tryYtm = async () => {
    // Se prueba con el título limpio y, en YouTube, con "Artista - Canción" separado del título del video
    for (const c of buildCandidates(track).slice(0, 2)) {
      for (let k = 0; k < 2; k++) {
        try {
          const r = await fetchYtmLyrics({ ...track, artist: c.artist, title: c.title }, durationSec, tol);
          if (r) return r;
          break; // respuesta válida sin coincidencia: no se repite, se prueba el siguiente
        } catch { ytmFailed = true; }
      }
    }
    return null;
  };
  // 1) Si el título dice que es una versión concreta (sinfónica, en vivo, slowed...), se busca primero en LRCLIB
  // una entrada con ESE mismo título y esa misma duración: es la letra de esta grabación, no la del original.
  if (hasVersionTag(track.title) && durationSec) {
    try {
      const u = new URL('https://lrclib.net/api/search');
      u.searchParams.set('track_name', cleanTitle(track.title));
      if (track.artist) u.searchParams.set('artist_name', cleanArtist(track.artist));
      const hit = pickExactVersion(await getJson(u), cleanTitle(track.title), durationSec);
      const r = hit && consider(hit);
      if (r) return save({ ...r, source: 'LRCLIB (esta versión)' });
    } catch { /* sin red: se sigue por el camino normal */ }
  }

  // 2) Versión acelerada o ralentizada: se cogen las letras del ORIGINAL y se estiran por el factor exacto
  //    de duración. Es la misma grabación a otra velocidad, así que el resultado es exacto, no una estimación.
  if (isSpeedVariant(track.title) && durationSec) {
    const base = { artist: cleanArtist(track.artist), title: baseTitle(cleanTitle(track.title)) };
    try {
      let orig = null;
      try {
        const w = await fetchWordLyrics(base, 0, 0);                 // sin filtro de duración: la original dura otra cosa
        if (w) orig = { lines: w.lines, duration: w.duration, source: w.source };
      } catch { /* servicio caído */ }
      if (!orig) {
        const u = new URL('https://lrclib.net/api/search');
        u.searchParams.set('track_name', base.title);
        if (base.artist) u.searchParams.set('artist_name', base.artist);
        const arr = await getJson(u);
        const mismas = (Array.isArray(arr) ? arr : []).filter(hasSynced)
          .filter((x) => norm(x.trackName) === norm(base.title) && x.duration > 30);
        // La grabación original es la duración que más se repite (las copias sueltas con otra duración
        // suelen ser ediciones raras); coger la más larga daba un factor equivocado.
        const cuenta = new Map();
        for (const x of mismas) { const k = Math.round(x.duration); cuenta.set(k, (cuenta.get(k) || 0) + 1); }
        let mejor = null;
        for (const [d, n] of cuenta) if (!mejor || n > mejor.n || (n === mejor.n && d < mejor.d)) mejor = { d, n };
        const hit = mejor ? mismas.find((x) => Math.round(x.duration) === mejor.d) : null;
        if (hit) orig = { lines: parseLrc(hit.syncedLyrics), duration: hit.duration, source: 'LRCLIB' };
      }
      const factor = orig && orig.duration ? durationSec / orig.duration : 0;
      if (orig && orig.lines.length && factor >= 0.6 && factor <= 1.6 && Math.abs(factor - 1) > 0.02) {
        const lines = rescale(orig.lines, factor);
        const fin = lines[lines.length - 1].t;
        if (fin < durationSec * 1000 + 5000) {                        // comprobación: la letra cabe en la canción
          return save({ lines, approx: false, duration: durationSec, source: `${orig.source} ×${factor.toFixed(2)} (versión ${factor > 1 ? 'ralentizada' : 'acelerada'})` });
        }
      }
    } catch { /* sin red: se sigue por el camino normal */ }
  }

  // 1) Letras con tiempo POR PALABRA: es lo mejor que hay para el karaoke, así que se intenta primero.
  //    Solo se aceptan si la duración coincide casi exacta (con otra versión los tiempos no valdrían).
  if (durationSec) {
    for (const c of buildCandidates(track).slice(0, 2)) {
      try {
        const w = await fetchWordLyrics(c, durationSec, strict ? 3 : 6);
        if (w) return save({ lines: w.lines, approx: false, duration: w.duration, source: w.source });
      } catch { /* sin red o servicio caído: se sigue con las demás fuentes */ }
    }
  }

  if (mode === 'ytm-first') { const y = await tryYtm(); if (y) return save(y); }

  for (const c of buildCandidates(track)) {
    try {
      const exact = consider(await lrclibGet(c, durationSec, track.album)) ||
                    consider(await lrclibGet(c, strict ? durationSec : 0, '')) ||
                    consider(await lrclibSearch(c, durationSec));
      if (exact) return save(exact);
    } catch { /* red caída o timeout: prueba el siguiente */ }
  }
  if (mode === 'lrclib-first') { const y = await tryYtm(); if (y) return save(y); }
  return fallback ? save(fallback) : null;
}

module.exports = { parseLrc, cleanTitle, cleanArtist, buildCandidates, fetchLyrics, isStrictSource, hasVersionTag, pickExactVersion, isSpeedVariant, baseTitle, rescale };
