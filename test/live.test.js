// Seguidor de voz en vivo: el relleno debe avanzar al ritmo real del cantante, desde la primera escucha.
const assert = require('assert');
const { LiveFollower } = require('../src/smart/live');

const lin = (d) => Math.pow(10, d / 20);
/** Canción simulada: líneas cada `hueco` ms; en cada una se canta `cantadoMs` y luego silencio. */
function cancion({ n = 10, hueco = 3000, cantado = 1800, t0 = 4000, ruido = 1 }) {
  let s = 13; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const lines = Array.from({ length: n }, (_, i) => ({ t: t0 + i * hueco, text: 'linea ' + i }));
  const hops = [];
  for (let p = 0; p <= t0 + n * hueco; p += 20) {
    const l = lines.filter((x) => x.t <= p).pop();
    const voz = !!l && p < l.t + cantado;
    hops.push({ p, v: lin((voz ? -24 : -48) + (rnd() - 0.5) * ruido) });
  }
  return { lines, hops };
}
const alimentar = (f, hops, hasta) => f.onHops(hops.filter((h) => h.p <= hasta && h.p > (f.ultimoP == null ? -1 : f.ultimoP)));

// 1) Se canta el 60 % del hueco: el relleno llega al final con la voz, no con la línea siguiente
{
  const { lines, hops } = cancion({ hueco: 3000, cantado: 1800 });
  const f = new LiveFollower();
  f.setLines(lines);
  const L = lines[4].t;                       // una línea ya avanzada, con la canción calibrada
  alimentar(f, hops, L);
  const medio = (() => { alimentar(f, hops, L + 900); return f.progress(L, 3000); })();
  const fin = (() => { alimentar(f, hops, L + 1800); return f.progress(L, 3000); })();
  const pausa = (() => { alimentar(f, hops, L + 2700); return f.progress(L, 3000); })();
  assert.ok(medio > 0.3 && medio < 0.8, 'a mitad de lo cantado va por la mitad: ' + medio);
  assert.ok(fin > 0.9, 'al acabar de cantar está lleno: ' + fin);
  assert.ok(pausa >= fin && pausa <= 1, 'durante la pausa no retrocede ni se pasa: ' + pausa);
}

// 2) El cantante se para a mitad de verso: el relleno se para con él
{
  const lines = [{ t: 2000, text: 'a' }, { t: 8000, text: 'b' }];
  const hops = [];
  let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let p = 0; p <= 9000; p += 20) {
    const voz = (p >= 2000 && p < 3000) || (p >= 5000 && p < 6000);   // canta, calla 2 s, vuelve
    hops.push({ p, v: lin((voz ? -24 : -48) + (rnd() - 0.5)) });
  }
  const f = new LiveFollower({ minMuestras: 60 });
  f.setLines(lines);
  alimentar(f, hops, 3000); const a = f.progress(2000, 6000);
  alimentar(f, hops, 4800); const b = f.progress(2000, 6000);
  alimentar(f, hops, 6000); const c = f.progress(2000, 6000);
  assert.ok(a > 0.1, 'avanza mientras canta: ' + a);
  assert.ok(Math.abs(b - a) < 0.05, 'en el silencio NO avanza: ' + a + ' -> ' + b);
  assert.ok(c > b + 0.1, 'vuelve a avanzar cuando retoma: ' + c);
}

// 3) Sin voz distinguible (todo plano) no se inventa nada: devuelve null y manda la estimación de siempre
{
  const hops = [];
  for (let p = 0; p <= 9000; p += 20) hops.push({ p, v: lin(-30) });
  const f = new LiveFollower();
  f.setLines([{ t: 2000, text: 'a' }, { t: 8000, text: 'b' }]);
  f.onHops(hops);
  assert.strictEqual(f.progress(2000, 6000), null);
}

// 4) Se calibra sola: aprende qué parte del hueco se canta en ESTA canción
{
  const { lines, hops } = cancion({ hueco: 4000, cantado: 2000, n: 12 });
  const f = new LiveFollower();
  f.setLines(lines);
  alimentar(f, hops, lines[7].t);
  assert.ok(Math.abs(f.ratio() - 0.5) < 0.12, 'aprende que se canta ~la mitad del hueco: ' + f.ratio().toFixed(2));
}

console.log('seguidor de voz en vivo: OK');
