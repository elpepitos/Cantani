// Ventana oculta y temporal: escucha el audio del sistema y manda su nivel al programa principal.
// Va avisando de cada paso para poder saber dónde falla si no llega a oír nada.
(async () => {
  const api = window.smartApi;
  const paso = (p) => { try { api.stage(p); } catch { /* sin canal */ } };
  paso('arrancando');
  let stream = null;
  try {
    // Chromium exige pedir vídeo, pero el programa principal solo concede audio (loopback)
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    paso('permiso concedido');
  } catch (e) {
    api.error('Windows no dejó capturar el audio: ' + ((e && e.message) || e));
    return;
  }
  try {
    stream.getVideoTracks().forEach((t) => { t.stop(); stream.removeTrack(t); });
    const audio = stream.getAudioTracks();
    paso(`pistas de audio: ${audio.length}`);
    if (!audio.length) throw new Error('Windows no dio ninguna pista de audio');
    const ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'playback' });
    if (ctx.state === 'suspended') await ctx.resume();
    paso('motor de audio listo');
    let conWorklet = true;
    try {
      await ctx.audioWorklet.addModule('worklet.js');
      paso('medidor cargado');
    } catch (e) {
      conWorklet = false;                       // en algunos equipos el medidor moderno no carga: se usa el clásico
      paso('medidor clásico');
    }
    const src = ctx.createMediaStreamSource(new MediaStream(audio));
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 300;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3400;
    const mute = ctx.createGain(); mute.gain.value = 0;
    let primero = true;
    const mandar = (v, a) => {
      if (primero) { primero = false; paso('recibiendo audio'); }
      api.hops({ at: Date.now(), v, a });
    };
    src.connect(hp); hp.connect(lp);
    if (conWorklet) {
      const meter = new AudioWorkletNode(ctx, 'band-meter', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1] });
      lp.connect(meter, 0, 0); src.connect(meter, 0, 1);
      meter.connect(mute);
      meter.port.onmessage = (e) => mandar(e.data.v, e.data.a);
    } else {
      // Medidor clásico: la misma medida (RMS cada 20 ms) con ScriptProcessor
      const N = 1024;
      const mk = (nodo, dest) => { const sp = ctx.createScriptProcessor(N, 1, 1); nodo.connect(sp); sp.connect(dest); return sp; };
      const vBuf = [], aBuf = [];
      const rms = (b) => { let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i]; return Math.sqrt(s / b.length); };
      const spV = mk(lp, mute), spA = mk(src, mute);
      const troce = (ev, out) => { const d = ev.inputBuffer.getChannelData(0); for (let i = 0; i + 320 <= d.length; i += 320) out.push(rms(d.subarray(i, i + 320))); };
      spV.onaudioprocess = (ev) => {
        troce(ev, vBuf);
        if (vBuf.length >= 25 && aBuf.length >= 25) { mandar(vBuf.splice(0, 25), aBuf.splice(0, 25)); }
      };
      spA.onaudioprocess = (ev) => troce(ev, aBuf);
    }
    mute.connect(ctx.destination);        // silencio; solo mantiene el grafo en marcha
    api.ready();
  } catch (e) {
    api.error(String((e && e.message) || e));
  }
})();
