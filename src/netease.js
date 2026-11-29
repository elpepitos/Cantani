/**
 * Letras con tiempo POR PALABRA (formato "yrc" de NetEase).
 *
 * Es la única fuente gratuita que da, para bastantes canciones conocidas, el momento y la duración de cada
 * palabra. Cuando existe, el karaoke deja de ser una estimación: va exacto desde la primera vez y sin
 * escuchar nada. Si la canción no la tiene, no se usa y se sigue con las fuentes de siempre.
 *
 * Formato: [inicioLinea,duracionLinea](inicio,duracion,0)palabra(inicio,duracion,0)palabra…
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const API = 'https://music.163.com/api';

const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function getJson(url, timeoutMs = 8000) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) throw new Error('NetEase HTTP ' + r.status);
  return r.json();
}

/** Convierte el yrc en [{t, text, words:[{t, d, text}]}]; null si no es utilizable. */
function parseYrc(yrc) {
  const out = [];
  for (const raw of String(yrc || '').split(/\r?\n/)) {
    const linea = raw.trim();
    if (!linea.startsWith('[')) continue;                       // las cabeceras JSON del yrc se ignoran
    const cab = /^\[(\d+),(\d+)\]/.exec(linea);
    if (!cab) continue;
    const toks = [...linea.matchAll(/\((\d+),(\d+),-?\d+\)([^(]*)/g)];
    if (!toks.length) continue;
    const words = toks.map((m) => ({ t: Number(m[1]), d: Number(m[2]), text: m[3] }))
      .filter((w) => Number.isFinite(w.t) && w.text !== undefined);
    const text = words.map((w) => w.text).join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const limpias = words.filter((w) => w.text.trim());
    out.push({ t: Number(cab[1]), text, words: limpias.length > 1 ? limpias : null });
  }
  out.sort((a, b) => a.t - b.t);
  const conPalabras = out.filter((l) => l.words).length;
  if (out.length < 4 || conPalabras < out.length * 0.6) return null;   // sin palabras suficientes no aporta nada
  return out;
}

/** ¿Este resultado de búsqueda es la misma grabación? (mismo título y casi la misma duración) */
function matches(song, title, durationSec, tolSec) {
  if (!song || !song.name) return false;
  const a = norm(song.name), b = norm(title);
  if (a !== b && !a.includes(b) && !b.includes(a)) return false;
  const d = (song.duration || 0) / 1000;
  return !durationSec || Math.abs(d - durationSec) <= tolSec;
}

/**
 * Busca la canción y devuelve sus letras por palabra, o null.
 * tolSec pequeño a propósito: con otra versión (slowed, en vivo) los tiempos no valdrían.
 */
async function fetchWordLyrics({ artist, title }, durationSec, tolSec = 3) {
  const consulta = [artist, title].filter(Boolean).join(' ');
  const s = await getJson(`${API}/search/get?s=${encodeURIComponent(consulta)}&type=1&limit=10`);
  const songs = ((s || {}).result || {}).songs || [];
  const cand = songs.filter((x) => matches(x, title, durationSec, tolSec));
  if (!cand.length) return null;
  cand.sort((a, b) => Math.abs((a.duration || 0) / 1000 - durationSec) - Math.abs((b.duration || 0) / 1000 - durationSec));
  for (const song of cand.slice(0, 3)) {
    const ly = await getJson(`${API}/song/lyric?id=${song.id}&lv=1&kv=1&tv=-1&yv=1&rv=-1`);
    const lines = ly && ly.yrc && ly.yrc.lyric ? parseYrc(ly.yrc.lyric) : null;
    if (lines) return { lines, duration: (song.duration || 0) / 1000, source: 'NetEase (por palabra)' };
  }
  return null;
}

module.exports = { fetchWordLyrics, parseYrc, matches };
