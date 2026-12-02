// Alineación por tramos de voz: debe acertar en canciones difíciles y RECHAZAR cuando no está claro.
const assert = require('assert');
const A = require('../src/smart/align');
const { mk } = require('./sim-audio');

const casos = [
  ['orquesta densa, letra +3,5 s', { instr: 'denso', shift: 3500 }],
  ['orquesta densa, letra -2,3 s', { instr: 'denso', shift: -2300 }],
  ['acompañamiento suave +4,2 s', { instr: 'suave', shift: 4200 }],
  ['con ruido de medición', { instr: 'denso', shift: 2500, snr: 3 }],
  ['lenta con pausas largas', { instr: 'suave', shift: 1800, lineGap: [3800, 6000], voiceLen: [1400, 2200] }],
  ['rápida y sin respiro', { instr: 'denso', shift: 900, lineGap: [1500, 2100], voiceLen: [1200, 1800] }]
];
for (const [nombre, opt] of casos) {
  for (let seed = 1; seed <= 3; seed++) {
    const r = mk({ ...opt, seed });
    const m = A.matchLines(A.voiceSegments(r.hops), r.lines);
    assert.ok(m.apply, nombre + ' (semilla ' + seed + '): ' + (m.reason || '?'));
    assert.ok(Math.abs(m.offsetMs - r.shift) <= 250, nombre + ': error ' + (m.offsetMs - r.shift) + ' ms');
  }
}

// Casos en los que NO debe fiarse
{
  let s = 5; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const r = mk({ instr: 'denso', shift: 0, seed: 2 });
  const falsas = r.lines.map((l, i) => ({ t: Math.floor(rnd() * 170000), text: 'x' + i })).sort((a, b) => a.t - b.t);
  assert.ok(!A.matchLines(A.voiceSegments(r.hops), falsas).apply, 'letra que no corresponde');

  const inst = mk({ instr: 'denso', shift: 0, seed: 3, nLines: 0 });
  const lineas = Array.from({ length: 30 }, (_, i) => ({ t: 5000 + i * 4000, text: 'l' + i }));
  assert.ok(!A.matchLines(A.voiceSegments(inst.hops), lineas).apply, 'canción instrumental');

  const per = mk({ instr: 'suave', shift: 0, seed: 4, lineGap: [4000, 4000], voiceLen: [1800, 1800], gapEvery: 99 });
  assert.ok(!A.matchLines(A.voiceSegments(per.hops), per.lines).apply, 'estructura periódica (ambigua)');

  const corto = mk({ instr: 'suave', shift: 2000, seed: 1 });
  assert.ok(!A.matchLines(A.voiceSegments(corto.hops.filter((h) => h.p <= 20000)), corto.lines).apply, 'poco audio');
}

// La duración medida de cada línea sirve para el relleno karaoke
{
  const r = mk({ instr: 'suave', shift: 1200, seed: 1, lineGap: [3600, 5200], voiceLen: [1500, 2300] });
  const m = A.matchLines(A.voiceSegments(r.hops), r.lines);
  assert.ok(m.apply);
  const dur = m.matched.filter((x) => !x.dentro).map((x) => x.e - x.s);
  const media = dur.reduce((a, b) => a + b, 0) / dur.length;
  assert.ok(media > 1200 && media < 3000, 'duraciones realistas: ' + Math.round(media));
}

console.log('alineación por voz: OK (' + (casos.length * 3) + ' canciones + 4 trampas)');

// Avance de la voz dentro de una línea (para que el relleno karaoke la siga)
{
  const lin = (d) => Math.pow(10, d / 20);
  const h = [];
  for (let p = 0; p <= 3000; p += 20) { const voz = p < 1000 || p > 2000; h.push({ p, v: lin(voz ? -24 : -50), a: lin(-20) }); }
  const c = A.lineCurve(h, 0, 3000);
  assert.ok(c && c.length === 16, 'devuelve la curva');
  assert.strictEqual(c[0], 0); assert.strictEqual(c[15], 255);
  // en el silencio de en medio la curva no avanza (el relleno se queda quieto)
  const medio = c.slice(5, 11);
  assert.ok(Math.max(...medio) - Math.min(...medio) <= 6, 'se para en el silencio: ' + medio.join(','));
  assert.ok(c[4] < c[11], 'avanza antes y después del silencio');
  // nivel plano (no se distingue la voz): no se inventa una curva
  const plano = [];
  for (let p = 0; p <= 3000; p += 20) plano.push({ p, v: lin(-30), a: lin(-20) });
  assert.strictEqual(A.lineCurve(plano, 0, 3000), null);
  // línea demasiado corta
  assert.strictEqual(A.lineCurve(h, 0, 300), null);
}

// Reparto de sílabas: medido sobre 495 líneas reales, los retoques (átonas, sílaba final sostenida)
// no reducían el error, así que el reparto es simplemente proporcional a las sílabas.
{
  const T = require('../src/overlay/timing');
  T.setModel('nuevo');
  const m = T.lineModel('de la casa grande');
  assert.strictEqual(m.tokens[0].len, 1, 'cada palabra pesa sus sílabas');
  assert.strictEqual(m.tokens[3].len, T.syllables('grande'));
  assert.strictEqual(m.total, m.tokens.reduce((s, t) => s + t.len + t.pause, 0));
}

// La recolocación nunca debe producir tiempos inválidos (un NaN dejaba la letra sin marcar)
{
  const lineas = [{ t: 0, text: 'a' }, { t: 2000, text: 'b' }, { t: 4000, text: 'c' }, { t: 6000, text: 'd' }];
  const casos = [
    { matched: [{ t: 0, s: 500, e: 1500 }, { t: 0, s: 600, e: 1600 }] },          // dos con el mismo tiempo
    { matched: [{ t: 2000, s: 2500, e: 3500 }] },                                  // una sola referencia
    { matched: [{ t: 0, s: NaN, e: 1000 }, { t: 4000, s: 4500, e: 5200 }] },       // un dato corrupto
    { matched: [] }                                                                // sin nada
  ];
  for (const c of casos) {
    const r = A.retime(c, lineas);
    r.forEach((x) => {
      assert.ok(Number.isFinite(x.t2) && x.t2 >= 0, 'tiempo válido: ' + JSON.stringify(x));
      assert.ok(Number.isFinite(x.dur) && x.dur >= 0, 'duración válida: ' + JSON.stringify(x));
    });
  }
}

console.log('curva de voz y modelo de sílabas: OK');

// Equipos donde "banda" y "total" salen casi iguales (la pista de presencia no sirve):
// el detector debe apañarse solo con el nivel en vez de amplificar ruido.
{
  for (const shift of [3500, -2300]) {
    for (let seed = 1; seed <= 3; seed++) {
      const r = mk({ instr: 'sinPresencia', shift, seed });
      const m = A.matchLines(A.voiceSegments(r.hops), r.lines);
      assert.ok(m.apply, 'sin pista de presencia (semilla ' + seed + '): ' + (m.reason || '?'));
      assert.ok(Math.abs(m.offsetMs - shift) <= 250, 'error ' + (m.offsetMs - shift) + ' ms');
    }
  }
  console.log('sin pista de banda útil: OK');
}
