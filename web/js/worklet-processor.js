// TouchBends AudioWorkletProcessor
// Runs the exact TouchBends C++ DSP compiled to standalone WebAssembly (0 imports).

class TouchBendsProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ready = false;
    this.exp = null;
    this.inL = null;
    this.inR = null;
    this.outL = null;
    this.outR = null;
    this.tel = null;
    this.telCountdown = 0;
    this.pendingMessages = [];

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (!this.ready) {
        this.pendingMessages.push(msg);
        return;
      }
      this.handleMessage(msg);
    };

    const wasmBytes = options?.processorOptions?.wasmBytes;
    if (wasmBytes) {
      this.initWasm(wasmBytes);
    }
  }

  async initWasm(wasmBytes) {
    try {
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      const e = instance.exports;
      if (typeof e._initialize === 'function') {
        e._initialize();
      }
      e.tb_init(sampleRate);

      const mem = e.memory.buffer;
      this.exp = e;
      this.inL = new Float32Array(mem, e.tb_in_l(), 64);
      this.inR = new Float32Array(mem, e.tb_in_r(), 64);
      this.outL = new Float32Array(mem, e.tb_out_l(), 64);
      this.outR = new Float32Array(mem, e.tb_out_r(), 64);
      this.tel = new Float32Array(mem, e.tb_telemetry(), 48);

      this.ready = true;
      for (const msg of this.pendingMessages) {
        this.handleMessage(msg);
      }
      this.pendingMessages.length = 0;
      this.port.postMessage({ type: 'ready', sampleRate });
    } catch (err) {
      this.port.postMessage({ type: 'error', message: String(err) });
    }
  }

  handleMessage(msg) {
    const e = this.exp;
    switch (msg.type) {
      case 'knob':
        e.tb_set_knob(msg.index, msg.value);
        break;
      case 'oscMode':
        e.tb_set_osc_mode(msg.mode);
        break;
      case 'playMode':
        e.tb_set_play_mode(msg.frozen ? 1 : 0, msg.latched ? 1 : 0);
        break;
      case 'pad':
        e.tb_set_pad(msg.pad, msg.pressure, msg.proximity ?? msg.pressure);
        break;
      case 'pads': {
        const arr = msg.pressures;
        for (let i = 0; i < 12; i++) {
          const p = arr[i] || 0;
          e.tb_set_pad(i, p, p);
        }
        break;
      }
      case 'tapP10':
        e.tb_trigger_tap_p10(msg.velocity ?? 0.8);
        break;
      case 'rubP10':
        e.tb_set_rub_p10(msg.speed ?? 0);
        break;
      case 'midi':
        e.tb_set_midi(msg.freq || 0, msg.gate || 0, msg.velocity || 0, msg.trigger ? 1 : 0, msg.legato ? 1 : 0);
        break;
      case 'resetDelay':
        e.tb_reset_delay();
        break;
      default:
        break;
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outChL = output[0];
    const outChR = output[1] || output[0];

    if (!this.ready) {
      outChL.fill(0);
      if (outChR !== outChL) outChR.fill(0);
      return true;
    }

    const input = inputs[0];
    const hasInL = input && input.length > 0 && input[0] && input[0].length > 0;
    const hasInR = input && input.length > 1 && input[1] && input[1].length > 0;
    const inChL = hasInL ? input[0] : null;
    const inChR = hasInR ? input[1] : inChL;

    const frames = outChL.length; // 128 in standard Web Audio
    const e = this.exp;
    const wInL = this.inL;
    const wInR = this.inR;
    const wOutL = this.outL;
    const wOutR = this.outR;

    // Process in 64-sample hardware blocks
    for (let offset = 0; offset < frames; offset += 64) {
      const chunk = Math.min(64, frames - offset);
      if (inChL) {
        wInL.set(inChL.subarray(offset, offset + chunk), 0);
        wInR.set(inChR.subarray(offset, offset + chunk), 0);
        if (chunk < 64) {
          wInL.fill(0, chunk);
          wInR.fill(0, chunk);
        }
      } else {
        wInL.fill(0);
        wInR.fill(0);
      }

      e.tb_process_64();

      outChL.set(wOutL.subarray(0, chunk), offset);
      if (outChR !== outChL) {
        outChR.set(wOutR.subarray(0, chunk), offset);
      }
    }

    // Post telemetry at ~18 Hz (every 20 render quanta) to keep audio thread allocation-light
    if (--this.telCountdown <= 0) {
      this.telCountdown = 20;
      const t = this.tel;
      const numBridges = Math.min(8, Math.floor(t[7]));
      const bridges = [];
      for (let i = 0; i < numBridges; i++) {
        bridges.push([t[8 + i * 3], t[8 + i * 3 + 1], t[8 + i * 3 + 2]]);
      }
      if (!this._telPressures) this._telPressures = new Float32Array(12);
      for (let i = 0; i < 12; i++) this._telPressures[i] = t[32 + i];

      this.port.postMessage({
        type: 'telemetry',
        vcc: t[0],
        capV: t[1],
        starve: t[2],
        led: t[3],
        clkBeat: t[4] > 0.5,
        audioEnv: t[5],
        peak: t[6],
        bridges,
        pressures: this._telPressures,
      });
    }

    return true;
  }
}

registerProcessor('touchbends-processor', TouchBendsProcessor);
