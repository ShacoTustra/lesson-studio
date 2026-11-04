/**
 * Mixer: microphone + shared-tab audio + built-in listening player → one track for the recording.
 *
 *  mic ─► [voice enhance] ─► gain ─┐
 *  screen/tab audio ───────► gain ─┼─► limiter ─► recording
 *  player <audio> ─────────► gain ─┘
 *                     └────► monitor ─► speakers/headphones
 */
export class AudioMixer {
  constructor() {
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 }));
    this.dest = ctx.createMediaStreamDestination();

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;
    this.limiter.connect(this.dest);

    this.master = this.#analyser();
    this.limiter.connect(this.master);

    this.channels = {};
    for (const name of ['mic', 'screen', 'player']) {
      const gain = ctx.createGain();
      const analyser = this.#analyser();
      gain.connect(analyser);
      gain.connect(this.limiter);
      this.channels[name] = { gain, analyser, source: null };
    }

    // voice chain: rumble cut + gentle compression + make-up gain
    this.micIn = ctx.createGain();
    this.hp = ctx.createBiquadFilter();
    this.hp.type = 'highpass';
    this.hp.frequency.value = 80;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -24;
    this.comp.knee.value = 10;
    this.comp.ratio.value = 3;
    this.comp.attack.value = 0.01;
    this.comp.release.value = 0.25;
    this.makeup = ctx.createGain();
    this.makeup.gain.value = 1.4;
    this.hp.connect(this.comp).connect(this.makeup).connect(this.channels.mic.gain);
    this.setEnhance(true);

    this.monitor = ctx.createGain();
    this.monitor.connect(ctx.destination);
    this.buf = new Float32Array(1024);
  }

  #analyser() {
    const a = this.ctx.createAnalyser();
    a.fftSize = 1024;
    return a;
  }

  get track() {
    return this.dest.stream.getAudioTracks()[0];
  }

  resume() {
    return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume();
  }

  setEnhance(on) {
    this.micIn.disconnect();
    this.micIn.connect(on ? this.hp : this.channels.mic.gain);
  }

  setMicStream(stream) {
    this.#replaceSource('mic', stream, this.micIn);
  }

  setScreenStream(stream) {
    this.#replaceSource('screen', stream, this.channels.screen.gain);
  }

  #replaceSource(name, stream, target) {
    const ch = this.channels[name];
    ch.source?.disconnect();
    ch.source = null;
    const tracks = stream?.getAudioTracks() ?? [];
    if (!tracks.length) return;
    ch.source = this.ctx.createMediaStreamSource(new MediaStream(tracks));
    ch.source.connect(target);
  }

  attachPlayer(audioEl) {
    const src = this.ctx.createMediaElementSource(audioEl);
    src.connect(this.channels.player.gain);
    src.connect(this.monitor);
    this.channels.player.source = src;
  }

  setGain(name, value) {
    this.channels[name].gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.02);
  }

  setMonitor(on) {
    this.monitor.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02);
  }

  /** 0..1 meter value (−60 dB … 0 dB). */
  level(name) {
    const a = name === 'master' ? this.master : this.channels[name].analyser;
    a.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    const db = 20 * Math.log10(rms + 1e-9);
    return Math.min(1, Math.max(0, (db + 60) / 60));
  }
}
