// Web Audio host for TouchBends WASM (AudioWorklet + ScriptProcessor fallback),
// bundled CC0 loops, live mic, local file loop, Web MIDI, and stereo WAV recording.

const LOOP_URLS = {
  drums: './assets/loops/drums.wav',
  bass: './assets/loops/bass.wav',
  synth: './assets/loops/synth.wav?v=2',
  keys: './assets/loops/keys.wav',
  guitar: './assets/loops/guitar.wav',
  kalimba: './assets/loops/kalimba.wav',
  voice: './assets/loops/voice.wav?v=3',
};

export class TouchBendsAudioEngine {
  constructor() {
    this.ctx = null;
    this.worklet = null;
    this.scriptNode = null;
    this.fallbackExp = null;
    this.inputBus = null;
    this.masterGain = null;
    this.started = false;
    this.sourceMode = 'off';

    // Loop buffers cache & multi-source layering
    this.loopBuffers = new Map();
    this.activeLoops = new Map(); // key -> { node, gain }
    this.activeSources = new Set();
    this.loopClockStart = null;

    // Mic & local file
    this.micStream = null;
    this.micNode = null;
    this.fileBuffer = null;
    this.fileName = '';

    // WAV recorder state
    this.recording = false;
    this.recNode = null;
    this.recChunksL = [];
    this.recChunksR = [];

    // Callbacks
    this.onTelemetry = null;
    this.onStatus = null;
    this.onReady = null;
  }

  async start() {
    if (this.started && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    // Use native hardware sample rate & balanced buffer to prevent OS resampling crackles
    this.ctx = new AudioCtx({ latencyHint: 'balanced' });
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    const wasmResp = await fetch('./dist/touchbends_dsp.wasm', { cache: 'no-cache' });
    if (!wasmResp.ok) {
      throw new Error(`Failed to load touchbends_dsp.wasm (${wasmResp.status})`);
    }
    const wasmBytes = await wasmResp.arrayBuffer();

    this.inputBus = this.ctx.createGain();
    this.inputBus.gain.value = 0.85;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.85;

    if (this.ctx.audioWorklet) {
      await this.ctx.audioWorklet.addModule('./js/worklet-processor.js');
      this.worklet = new AudioWorkletNode(this.ctx, 'touchbends-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        processorOptions: { wasmBytes },
      });

      this.inputBus.connect(this.worklet);
      this.worklet.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.worklet.port.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'ready') {
          if (this.onReady) this.onReady(msg.sampleRate);
        } else if (msg.type === 'telemetry') {
          if (this.onTelemetry) this.onTelemetry(msg);
        } else if (msg.type === 'error') {
          console.error('[TouchBends Worklet]', msg.message);
          if (this.onStatus) this.onStatus(`DSP error: ${msg.message}`);
        }
      };
    } else {
      await this.startScriptProcessorFallback(wasmBytes);
    }

    this.started = true;
    this.initWebMidi();
  }

  async startScriptProcessorFallback(wasmBytes) {
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    const e = instance.exports;
    if (typeof e._initialize === 'function') e._initialize();
    e.tb_init(this.ctx.sampleRate);

    const mem = e.memory.buffer;
    const wInL = new Float32Array(mem, e.tb_in_l(), 64);
    const wInR = new Float32Array(mem, e.tb_in_r(), 64);
    const wOutL = new Float32Array(mem, e.tb_out_l(), 64);
    const wOutR = new Float32Array(mem, e.tb_out_r(), 64);
    const tel = new Float32Array(mem, e.tb_telemetry(), 48);

    this.fallbackExp = e;
    let telCountdown = 0;

    const sp = this.ctx.createScriptProcessor(2048, 2, 2);
    sp.onaudioprocess = (ev) => {
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);

      for (let off = 0; off < outL.length; off += 64) {
        wInL.set(inL.subarray(off, off + 64), 0);
        wInR.set(inR.subarray(off, off + 64), 0);
        e.tb_process_64();
        outL.set(wOutL, off);
        outR.set(wOutR, off);
      }

      if (--telCountdown <= 0) {
        telCountdown = 3;
        const numBridges = Math.min(8, Math.floor(tel[7]));
        const bridges = [];
        for (let i = 0; i < numBridges; i++) {
          bridges.push([tel[8 + i * 3], tel[8 + i * 3 + 1], tel[8 + i * 3 + 2]]);
        }
        const pressures = new Float32Array(12);
        for (let i = 0; i < 12; i++) pressures[i] = tel[32 + i];
        if (this.onTelemetry) {
          this.onTelemetry({
            vcc: tel[0], capV: tel[1], starve: tel[2], led: tel[3],
            clkBeat: tel[4] > 0.5, audioEnv: tel[5], peak: tel[6],
            bridges, pressures,
          });
        }
      }
    };

    this.scriptNode = sp;
    this.inputBus.connect(sp);
    sp.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);
    if (this.onReady) this.onReady(this.ctx.sampleRate);
  }

  post(msg) {
    if (this.worklet) {
      this.worklet.port.postMessage(msg);
      return;
    }
    const e = this.fallbackExp;
    if (!e) return;
    switch (msg.type) {
      case 'knob': e.tb_set_knob(msg.index, msg.value); break;
      case 'oscMode': e.tb_set_osc_mode(msg.mode); break;
      case 'playMode': e.tb_set_play_mode(msg.frozen ? 1 : 0, msg.latched ? 1 : 0); break;
      case 'pad': e.tb_set_pad(msg.pad, msg.pressure, msg.proximity ?? msg.pressure); break;
      case 'pads':
        for (let i = 0; i < 12; i++) {
          const p = msg.pressures[i] || 0;
          e.tb_set_pad(i, p, p);
        }
        break;
      case 'tapP10': e.tb_trigger_tap_p10(msg.velocity ?? 0.8); break;
      case 'rubP10': e.tb_set_rub_p10(msg.speed ?? 0); break;
      case 'midi': e.tb_set_midi(msg.freq || 0, msg.gate || 0, msg.velocity || 0, msg.trigger ? 1 : 0, msg.legato ? 1 : 0); break;
      case 'resetDelay': e.tb_reset_delay(); break;
      default: break;
    }
  }

  setKnob(index, value) { this.post({ type: 'knob', index, value }); }
  setOscMode(mode) { this.post({ type: 'oscMode', mode }); }
  setPlayMode(frozen, latched) { this.post({ type: 'playMode', frozen, latched }); }
  setPads(pressures) { this.post({ type: 'pads', pressures }); }
  triggerTapP10(velocity = 0.8) { this.post({ type: 'tapP10', velocity }); }
  setRubP10(speed) { this.post({ type: 'rubP10', speed }); }
  resetDelay() { this.post({ type: 'resetDelay' }); }

  setMasterGain(val) {
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(val, this.ctx.currentTime, 0.015);
    }
  }

  setInputGain(val) {
    if (this.inputBus && this.ctx) {
      this.inputBus.gain.setTargetAtTime(val, this.ctx.currentTime, 0.015);
    }
  }

  // ---------- Audio Sources (CC0 Loops, Mic, File — single or phase-locked multi-layer) ----------

  getActiveSources() {
    return Array.from(this.activeSources);
  }

  syncSourceMode() {
    if (this.activeSources.size === 0) {
      this.sourceMode = 'off';
    } else if (this.activeSources.size === 1) {
      this.sourceMode = this.activeSources.values().next().value;
    } else {
      this.sourceMode = 'multi';
    }
  }

  rebalanceLoopGains() {
    if (!this.ctx || this.activeLoops.size === 0) return;
    const now = this.ctx.currentTime;
    const target = 0.80 / Math.sqrt(Math.max(1, this.activeLoops.size));
    for (const { gain } of this.activeLoops.values()) {
      gain.gain.setTargetAtTime(target, now, 0.025);
    }
  }

  stopLoopKey(key) {
    const entry = this.activeLoops.get(key);
    if (!entry) return;
    this.activeLoops.delete(key);
    const { node, gain } = entry;
    if (gain && this.ctx) {
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0, now + 0.02);
      setTimeout(() => {
        try { node.stop(); node.disconnect(); gain.disconnect(); } catch {}
      }, 30);
    } else {
      try { node.stop(); node.disconnect(); } catch {}
    }
    if (this.activeLoops.size === 0) {
      this.loopClockStart = null;
    }
  }

  stopMic() {
    if (this.micNode) {
      try { this.micNode.disconnect(); } catch {}
      this.micNode = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
  }

  stopSingleSource(mode) {
    if (mode === 'mic') {
      this.stopMic();
    } else {
      this.stopLoopKey(mode);
    }
    this.activeSources.delete(mode);
    this.syncSourceMode();
    this.rebalanceLoopGains();
  }

  stopCurrentSource() {
    for (const key of Array.from(this.activeLoops.keys())) {
      this.stopLoopKey(key);
    }
    this.stopMic();
    this.activeSources.clear();
    this.loopClockStart = null;
    this.sourceMode = 'off';
  }

  async loadLoopBuffer(key) {
    if (this.loopBuffers.has(key)) return this.loopBuffers.get(key);
    const url = LOOP_URLS[key];
    if (!url) return null;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to load loop ${key}`);
    const arr = await resp.arrayBuffer();
    const decoded = await this.ctx.decodeAudioData(arr);
    this.loopBuffers.set(key, decoded);
    return decoded;
  }

  startBufferLoop(key, buffer) {
    if (!buffer || !this.ctx) return;
    this.stopLoopKey(key);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    if (this.loopClockStart === null) {
      this.loopClockStart = now;
    }
    const offset = ((now - this.loopClockStart) % buffer.duration + buffer.duration) % buffer.duration;
    const count = this.activeLoops.size + 1;
    const target = 0.80 / Math.sqrt(Math.max(1, count));
    g.gain.setValueAtTime(0.0, now);
    g.gain.linearRampToValueAtTime(target, now + 0.02);
    src.connect(g);
    g.connect(this.inputBus);
    src.start(now, offset);
    this.activeLoops.set(key, { node: src, gain: g });
    this.rebalanceLoopGains();
  }

  async addSource(mode) {
    if (mode === 'off') return;
    this.activeSources.add(mode);
    this.syncSourceMode();

    if (LOOP_URLS[mode]) {
      const buf = await this.loadLoopBuffer(mode);
      if (this.activeSources.has(mode) && buf) {
        this.startBufferLoop(mode, buf);
      }
    } else if (mode === 'mic') {
      await this.startMic();
    } else if (mode === 'file' && this.fileBuffer) {
      this.startBufferLoop('file', this.fileBuffer);
    }
  }

  async setSource(mode) {
    if (!this.started) {
      await this.start();
    }
    this.stopCurrentSource();
    if (mode === 'off') return;
    await this.addSource(mode);
  }

  async toggleSource(mode) {
    if (!this.started) {
      await this.start();
    }
    if (mode === 'off') {
      this.stopCurrentSource();
      return;
    }
    if (this.activeSources.has(mode)) {
      this.stopSingleSource(mode);
    } else {
      await this.addSource(mode);
    }
  }

  async loadAudioFile(file) {
    if (!this.started) {
      await this.start();
    }
    const arr = await file.arrayBuffer();
    this.fileBuffer = await this.ctx.decodeAudioData(arr);
    this.fileName = file.name;
    await this.setSource('file');
    return this.fileName;
  }

  async startMic() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Mic requires HTTPS or localhost');
      }
      this.stopMic();
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!this.activeSources.has('mic')) {
        this.stopMic();
        return;
      }
      this.micNode = this.ctx.createMediaStreamSource(this.micStream);
      this.micNode.connect(this.inputBus);
    } catch (err) {
      this.activeSources.delete('mic');
      this.syncSourceMode();
      if (this.onStatus) this.onStatus(err?.message || 'Mic unavailable');
      throw err;
    }
  }

  // ---------- Stereo WAV Recorder ----------

  startRecording() {
    if (!this.ctx || !this.masterGain || this.recording) return;
    this.recChunksL = [];
    this.recChunksR = [];
    const node = this.ctx.createScriptProcessor(2048, 2, 2);
    node.onaudioprocess = (ev) => {
      if (!this.recording) return;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      this.recChunksL.push(new Float32Array(inL));
      this.recChunksR.push(new Float32Array(inR));
      // Silent passthrough (masterGain is already connected to destination)
      ev.outputBuffer.getChannelData(0).fill(0);
      ev.outputBuffer.getChannelData(1).fill(0);
    };
    this.masterGain.connect(node);
    node.connect(this.ctx.destination);
    this.recNode = node;
    this.recording = true;
  }

  stopRecording() {
    if (!this.recording) return null;
    this.recording = false;
    if (this.recNode) {
      try {
        this.masterGain.disconnect(this.recNode);
        this.recNode.disconnect();
      } catch {}
      this.recNode = null;
    }
    const total = this.recChunksL.reduce((acc, c) => acc + c.length, 0);
    if (total === 0) return null;

    const wav = encodeStereoWav(this.recChunksL, this.recChunksR, total, this.ctx.sampleRate);
    this.recChunksL = [];
    this.recChunksR = [];
    return new Blob([wav], { type: 'audio/wav' });
  }

  // ---------- Web MIDI (Touch 2 USB MIDI Controller + External MIDI Keyboards) ----------

  async initWebMidi() {
    if (!navigator.requestMIDIAccess) return;
    try {
      const access = await navigator.requestMIDIAccess();
      this.midiAccess = access;
      const syncedOutputs = new Set();

      const bindPorts = () => {
        let hwPort = '';
        for (const input of access.inputs.values()) {
          const portName = input.name || '';
          input.onmidimessage = (ev) => this.handleMidiMessage(ev.data, portName);
          if (input.state === 'connected' && /touchbends|touch 2|daisy|synthux/i.test(portName)) {
            hwPort = portName;
          }
        }
        // Request full hardware knob/fader/switch state dump (CC 120) from newly connected Touch 2
        for (const output of access.outputs.values()) {
          if (output.state === 'connected' && !syncedOutputs.has(output.id)) {
            syncedOutputs.add(output.id);
            const sendSync = () => {
              if (output.state === 'connected') {
                try { output.send([0xB0, 120, 127]); } catch {}
              }
            };
            sendSync();
            setTimeout(sendSync, 350);
          } else if (output.state !== 'connected') {
            syncedOutputs.delete(output.id);
          }
        }
        if (this.onHardwareState) {
          this.onHardwareState(Boolean(hwPort), hwPort);
        }
      };

      bindPorts();
      access.onstatechange = bindPorts;
    } catch {
      // Ignore if MIDI not permitted
    }
  }

  sendMidiCC(cc, val = 127) {
    if (!this.midiAccess) return;
    for (const output of this.midiAccess.outputs.values()) {
      if (output.state === 'connected') {
        try { output.send([0xB0, cc & 0x7f, val & 0x7f]); } catch {}
      }
    }
  }

  handleMidiMessage(data, portName = '') {
    if (!data || data.length < 2) return;
    if (this.onMidiMessage && this.onMidiMessage(data, portName) === true) {
      return;
    }
    const status = data[0] & 0xf0;
    const d1 = data[1];
    const d2 = data[2] || 0;
    if (status === 0x90 && d2 > 0) {
      const freq = 440 * Math.pow(2, (d1 - 69) / 12);
      const vel = d2 / 127;
      this.lastMidiFreq = freq;
      this.post({ type: 'midi', freq, gate: vel, velocity: vel, trigger: true, legato: false });
    } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
      this.post({ type: 'midi', freq: this.lastMidiFreq || 0, gate: 0, velocity: 0, trigger: false, legato: false });
    }
  }
}

function encodeStereoWav(chunksL, chunksR, numFrames, sampleRate) {
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let c = 0; c < chunksL.length; c++) {
    const L = chunksL[c];
    const R = chunksR[c];
    for (let i = 0; i < L.length; i++) {
      const sl = Math.max(-1, Math.min(1, L[i]));
      const sr = Math.max(-1, Math.min(1, R[i]));
      view.setInt16(offset, sl < 0 ? sl * 0x8000 : sl * 0x7fff, true);
      view.setInt16(offset + 2, sr < 0 ? sr * 0x8000 : sr * 0x7fff, true);
      offset += 4;
    }
  }
  return buf;
}
