// Mide el nivel (RMS) de su entrada cada 20 ms y lo manda en lotes de medio segundo.
// Se usan DOS de estos: uno con el sonido filtrado a la banda de la voz y otro con el sonido completo,
// porque un solo nodo con dos entradas no separaba bien las dos medidas en todos los equipos.
class Meter extends AudioWorkletProcessor {
  constructor() { super(); this.n = 0; this.s = 0; this.out = []; }
  process(inputs) {
    const ch = inputs[0];
    const len = (ch && ch[0] && ch[0].length) || 0;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (let c = 0; c < ch.length; c++) x += ch[c][i];
      x /= ch.length;
      this.s += x * x; this.n++;
      if (this.n >= 320) {                       // 320 muestras a 16 kHz = 20 ms
        this.out.push(Math.sqrt(this.s / this.n));
        this.n = 0; this.s = 0;
        if (this.out.length >= 10) { this.port.postMessage(this.out); this.out = []; }   // cada 200 ms: suficiente para seguir la voz sin cargar el equipo
      }
    }
    return true;
  }
}
registerProcessor('meter', Meter);
