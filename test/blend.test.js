// El relleno que se pinta no debe dar tirones ni quedarse congelado
const assert = require('assert');
const T = require('../src/overlay/timing');

const correr = (pasos) => {
  let st = null; const salida = [];
  for (const p of pasos) { st = T.blendLive(st, { lineT: 1000, dtMs: 16, ...p }); salida.push(st.v); }
  return salida;
};

// 1) La medida en vivo llega a saltos del 20 %: lo que se pinta debe subir suave, sin teletransportes
{
  const pasos = [];
  for (let i = 0; i < 120; i++) pasos.push({ live: Math.min(1, Math.floor(i / 12) * 0.2), clock: i / 120 });
  const v = correr(pasos);
  let maxSalto = 0;
  for (let i = 1; i < v.length; i++) maxSalto = Math.max(maxSalto, v[i] - v[i - 1]);
  assert.ok(maxSalto < 0.035, 'ningún salto brusco entre fotogramas: ' + maxSalto.toFixed(3));
  for (let i = 1; i < v.length; i++) assert.ok(v[i] >= v[i - 1] - 1e-9, 'nunca retrocede');
  assert.ok(v[v.length - 1] > 0.85, 'llega al final: ' + v[v.length - 1].toFixed(2));
}

// 2) La voz deja de detectarse a mitad: el relleno NO se congela, sigue avanzando con el reloj
{
  const pasos = [];
  for (let i = 0; i < 120; i++) pasos.push({ live: i < 40 ? i / 120 : 0.33, clock: i / 120 });
  const v = correr(pasos);
  assert.ok(v[119] > v[40] + 0.25, 'sigue avanzando aunque la medida se pare: ' + v[40].toFixed(2) + ' -> ' + v[119].toFixed(2));
}

// 3) Sin medida en vivo se comporta como antes (el reloj manda)
{
  const v = correr(Array.from({ length: 120 }, (_, i) => ({ live: null, clock: i / 120 })));
  assert.ok(Math.abs(v[119] - 1) < 0.08, 'acaba lleno: ' + v[119].toFixed(2));
  assert.ok(v[60] > 0.35 && v[60] < 0.65, 'a mitad va por la mitad: ' + v[60].toFixed(2));
}

// 4) Cambio de línea: empieza de cero, no hereda el avance anterior
{
  let st = null;
  for (let i = 0; i < 60; i++) st = T.blendLive(st, { lineT: 1000, live: 1, clock: 1, dtMs: 16 });
  assert.ok(st.v > 0.9);
  const nueva = T.blendLive(st, { lineT: 5000, live: 0, clock: 0, dtMs: 16 });
  assert.ok(nueva.v < 0.1, 'la línea nueva empieza vacía: ' + nueva.v.toFixed(2));
}

console.log('suavizado del relleno: OK');
