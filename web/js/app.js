import { TouchBendsAudioEngine } from './audio-engine.js?v=12';
import { PADS, RECIPES, describeBridge } from './bend-recipes.js?v=6';
import { isWebUsbSupported, flashDaisyInternalFlash } from './dfu-flasher.js?v=2';

const engine = new TouchBendsAudioEngine();

// Hardware state — clean centered 0.50 defaults on all 6 rotary knobs, OSC, and center-neutral VCC
const knobs = [0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50];
let oscMode = 1; // 0=Sin, 1=Saw, 2=Rnd
let playMode = 'live'; // 'live' | 'latch' | 'freeze'
let spaceFreezePrevMode = null;
let hwConnected = false;

// Pad pressure sources:
// 1) Active live finger/mouse touches (pointerId -> { pad, pressure, startX, startY, lastX, lastY, ... })
const activeTouches = new Map();
// 2) Placed pad contacts (top layer: padId -> strength 0.15..1.0)
//    On desktop: click a pad to toggle it on/off, scroll on it to adjust pressure.
const placedPads = new Map();
// 2b) Hardware-locked background layer (captured into DSP _latched_conductance when SW B = Latch)
//     Shown greyed out so you can layer fresh independent bends on top, just like the real Touch 2!
const lockedPads = new Map();
let latchCaptureHold = null;
let latchCaptureTimer = null;
let keyLatchPending = new Set();
// 3) Held keyboard keys -> padId (centered on G = GND: 56 / RTY / DFGHJ / VB)
const KEY_TO_PAD = {
  Digit5: 10, // IN
  Digit6: 11, // OUT
  KeyR:    0, // MIX
  KeyT:    1, // RST
  KeyY:    2, // CLK (Y on QWERTY, Z on QWERTZ)
  KeyD:    3, // OSC
  KeyF:    4, // FLT
  KeyG:    5, // GND (center!)
  KeyH:    6, // DLY
  KeyJ:    7, // VCC
  KeyV:    8, // AMP
  KeyB:    9, // FBK
};
const PAD_KEY_LABELS = {
  10: '5', 11: '6',
  0: 'R',  1: 'T',  2: 'Y/Z',
  3: 'D',  4: 'F',  5: 'G',  6: 'H',  7: 'J',
  8: 'V',  9: 'B',
};
const heldKeyPads = new Set();
// 4) Live Touch 2 USB MIDI controller pad pressures (03_usb_midi CC 30..41 & Poly Aftertouch)
const midiPadPressures = new Float32Array(12);
// Latest live bridges from WASM telemetry ([a, b, g]) for hairline trace rendering
let liveBridges = [];

// DOM refs
const boardEl = document.getElementById('hardware');
const wireSvg = document.getElementById('wire-layer');
const paramToast = document.getElementById('param-toast');
const vccLed = document.getElementById('vcc-led');
const powerBtn = document.getElementById('btn-power');
const powerLabel = document.getElementById('power-label');
const fileInput = document.getElementById('file-input');
const patchDrawer = document.getElementById('patch-drawer');
const patchList = document.getElementById('patch-list');
const savedBendsSection = document.getElementById('saved-bends-section');
const savedBendList = document.getElementById('saved-bend-list');
const bendNameInput = document.getElementById('bend-name-input');
const manualDrawer = document.getElementById('manual-drawer');
const keyHintsEl = document.getElementById('key-hints');
const keysBtn = document.getElementById('btn-keys');
const recBtn = document.getElementById('btn-rec');
const shareBtn = document.getElementById('btn-share');
const clearWiresBtn = document.getElementById('btn-clear-wires');
const sourceBtn = document.getElementById('btn-source');
const soundBtn = document.getElementById('btn-sound');
const jackInBtn = document.getElementById('jack-in');
const cableInEl = document.getElementById('cable-in');
const cableOutEl = document.getElementById('cable-out');
const jackInBadge = document.getElementById('jack-in-badge');
const inVolArc = document.getElementById('in-vol-arc');
const inVolSlider = document.getElementById('in-vol-slider');
const inMenu = document.getElementById('in-menu');
const jackOutEl = document.getElementById('jack-out');
const outVolArc = document.getElementById('out-vol-arc');
const outMenu = document.getElementById('out-menu');
const outVolSlider = document.getElementById('out-vol-slider');
const muteBtn = document.getElementById('btn-mute');
const tooltipEl = document.getElementById('hover-tooltip');
let hoveredTip = '';
let tipTimer = null;
let inputVol = 0.85;
let masterVol = 0.85;
let lastNonZeroVol = 0.85;

let toastTimer = null;

// ---------- Audio Startup ----------

async function ensureAudio() {
  if (!engine.started) {
    powerLabel.textContent = 'LOADING...';
    try {
      await engine.start();
      powerBtn.classList.add('running');
      powerLabel.textContent = 'ON';
      syncAllToEngine();
      if (pendingSourceFromHash && pendingSourceFromHash !== 'off') {
        const list = Array.isArray(pendingSourceFromHash) ? pendingSourceFromHash : [pendingSourceFromHash];
        pendingSourceFromHash = null;
        for (const s of list) {
          if (s && s !== 'off') await engine.addSource(s);
        }
        setSourceSelectUI(engine.getActiveSources());
      }
    } catch (err) {
      powerLabel.textContent = 'ERR';
      showToast(`AUDIO ERROR: ${String(err?.message || err).slice(0, 28)}`);
      console.error(err);
    }
  } else if (engine.ctx && engine.ctx.state === 'suspended') {
    await engine.ctx.resume();
    powerBtn.classList.add('running');
    powerLabel.textContent = 'AUDIO ON';
  }
}

function syncAllToEngine() {
  for (let i = 0; i < knobs.length; i++) {
    engine.setKnob(i, knobs[i]);
  }
  engine.setOscMode(oscMode);
  engine.setPlayMode(playMode === 'freeze', playMode === 'latch');
  pushPadsToEngine();
}

// Physical Daisy Seed RESET tactile button: reboots DSP, clears latched pads, flushes delay memory
const seedResetBtn = document.getElementById('btn-seed-reset');
if (seedResetBtn) {
  seedResetBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await ensureAudio();
    placedPads.clear();
    lockedPads.clear();
    clearLatchCapture();
    heldKeyPads.clear();
    activeTouches.clear();
    patchDrawer.querySelectorAll('.patch-item.active').forEach((el) => el.classList.remove('active'));
    engine.resetDelay();
    pushPadsToEngine();
    renderTraces();
    if (vccLed) {
      vccLed.style.background = '#2a0907';
      vccLed.style.boxShadow = 'none';
    }
    showToast('SEED RESET');
  });
}

// Reset button: stops input, clears pads, flushes delay buffer, resets knobs/switches, keeps audio live
powerBtn.addEventListener('click', async () => {
  await ensureAudio();
  await engine.setSource('off');
  setSourceSelectUI('off');
  patchDrawer.querySelectorAll('.patch-item.active').forEach((el) => el.classList.remove('active'));
  placedPads.clear();
  lockedPads.clear();
  clearLatchCapture();
  heldKeyPads.clear();
  activeTouches.clear();
  const defaults = [0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50];
  defaults.forEach((v, i) => setKnobValue(i, v, false));
  setOscModeUI(1);
  setPlayModeUI('live');
  engine.resetDelay();
  pushPadsToEngine();
  showToast('RESET');
});

// ---------- Interactive IN Jack (Source Selector) & OUT Jack (Volume) ----------

let prevSources = [];

function setSourceSelectUI(sources) {
  const list = Array.isArray(sources)
    ? sources.filter((s) => s && s !== 'off')
    : (sources && sources !== 'off' ? [sources] : []);
  prevSources = list;
  const activeSet = new Set(list);
  inMenu.querySelectorAll('.in-opt').forEach((b) => {
    const isAct = list.length === 0 ? b.dataset.src === 'off' : activeSet.has(b.dataset.src);
    b.classList.toggle('active', isAct);
  });
  if (list.length === 1) {
    jackInBtn.classList.add('has-source');
    jackInBadge.textContent = list[0].toUpperCase();
    jackInBadge.hidden = false;
  } else if (list.length > 1) {
    jackInBtn.classList.add('has-source');
    jackInBadge.textContent = `${list.length} MIX`;
    jackInBadge.hidden = false;
  } else {
    jackInBtn.classList.remove('has-source');
    jackInBadge.hidden = true;
  }
  if (cableInEl) cableInEl.classList.toggle('plugged', list.length > 0);
  if (sourceBtn) sourceBtn.classList.toggle('has-source', list.length > 0);
}

function setInputVolUI(val) {
  inputVol = Math.max(0, Math.min(1.5, val));
  if (typeof engine.setInputGain === 'function') engine.setInputGain(inputVol);
  if (inVolSlider) inVolSlider.value = inputVol.toFixed(2);
  if (inVolArc) {
    const circ = 94.2;
    const norm = Math.min(1, inputVol / 1.5);
    inVolArc.setAttribute('stroke-dashoffset', (circ * (1 - norm)).toFixed(1));
    inVolArc.setAttribute('stroke-opacity', inputVol < 0.01 ? '0.2' : '0.85');
  }
}
setInputVolUI(inputVol, false);

inVolSlider.addEventListener('input', (e) => {
  ensureAudio();
  setInputVolUI(parseFloat(e.target.value), true);
});

function wheelDelta(e, scale = 0.0022) {
  const s = e.shiftKey ? scale * 0.3 : scale;
  return Math.max(-0.08, Math.min(0.08, e.deltaY * s));
}

jackInBtn.addEventListener('wheel', (e) => {
  e.preventDefault();
  ensureAudio();
  setInputVolUI(inputVol + wheelDelta(e, 0.003), true);
}, { passive: false });

// Tap -> open IN source popover; vertical drag -> adjust Input Gain directly!
jackInBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  ensureAudio();
  jackInBtn.setPointerCapture(e.pointerId);
  const startY = e.clientY;
  const startVol = inputVol;
  let dragged = false;

  const onMove = (ev) => {
    const dy = startY - ev.clientY;
    if (Math.abs(dy) >= 6) {
      dragged = true;
      inMenu.hidden = true;
      setInputVolUI(startVol + dy / 140, true);
    }
  };
  const onUp = () => {
    jackInBtn.removeEventListener('pointermove', onMove);
    jackInBtn.removeEventListener('pointerup', onUp);
    jackInBtn.removeEventListener('pointercancel', onUp);
    if (!dragged) {
      outMenu.hidden = true;
      inMenu.hidden = !inMenu.hidden;
    }
  };
  jackInBtn.addEventListener('pointermove', onMove);
  jackInBtn.addEventListener('pointerup', onUp);
  jackInBtn.addEventListener('pointercancel', onUp);
});

inMenu.querySelectorAll('.in-opt').forEach((btn) => {
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const src = btn.dataset.src;
    if (src === 'file') {
      inMenu.hidden = true;
      fileInput.click();
      return;
    }
    if (src === 'off') {
      inMenu.hidden = true;
    }
    await ensureAudio();
    try {
      if (src === 'off') {
        await engine.setSource('off');
      } else {
        await engine.toggleSource(src);
      }
      const active = engine.getActiveSources();
      setSourceSelectUI(active);
      if (active.length === 0) {
        showToast('IN: OFF');
      } else if (active.length === 1) {
        showToast(`IN: ${active[0].toUpperCase()}`);
      } else {
        showToast(`IN: ${active.map((s) => s.toUpperCase()).join(' + ')}`);
      }
    } catch {
      setSourceSelectUI(prevSources);
    }
  });
});

if (sourceBtn) {
  sourceBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ensureAudio();
    outMenu.hidden = true;
    inMenu.hidden = !inMenu.hidden;
  });
}

if (soundBtn) {
  soundBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ensureAudio();
    inMenu.hidden = true;
    outMenu.hidden = !outMenu.hidden;
  });
  soundBtn.addEventListener('wheel', (e) => {
    e.preventDefault();
    ensureAudio();
    setMasterVolUI(masterVol + wheelDelta(e, 0.0022));
    showToast(`OUT ${Math.round(masterVol * 100)}%`);
  }, { passive: false });
}

window.addEventListener('pointerdown', (e) => {
  if (!inMenu.hidden && !inMenu.contains(e.target) && e.target !== jackInBtn && (!sourceBtn || !sourceBtn.contains(e.target))) {
    inMenu.hidden = true;
  }
  if (!outMenu.hidden && !outMenu.contains(e.target) && !jackOutEl.contains(e.target) && (!soundBtn || !soundBtn.contains(e.target))) {
    outMenu.hidden = true;
  }
});

// Interactive OUT Jack Volume (tap for volume/mute popover, or scroll)
function setMasterVolUI(val) {
  masterVol = Math.max(0, Math.min(1, val));
  if (masterVol > 0.02) lastNonZeroVol = masterVol;
  engine.setMasterGain(masterVol);
  if (outVolSlider) outVolSlider.value = masterVol.toFixed(2);
  if (muteBtn) muteBtn.textContent = masterVol < 0.01 ? 'UNMUTE' : 'MUTE';
  if (soundBtn) soundBtn.classList.toggle('muted', masterVol < 0.01);
  if (outVolArc) {
    const circ = 94.2;
    outVolArc.setAttribute('stroke-dashoffset', (circ * (1 - masterVol)).toFixed(1));
    outVolArc.setAttribute('stroke-opacity', masterVol < 0.01 ? '0.2' : '0.85');
  }
  if (cableOutEl) cableOutEl.classList.toggle('plugged', masterVol >= 0.01);
}
setMasterVolUI(masterVol, false);

// Tap -> open OUT volume/mute popover; vertical drag -> adjust Output Volume directly!
jackOutEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  ensureAudio();
  jackOutEl.setPointerCapture(e.pointerId);
  const startY = e.clientY;
  const startVol = masterVol;
  let dragged = false;

  const onMove = (ev) => {
    const dy = startY - ev.clientY;
    if (Math.abs(dy) >= 6) {
      dragged = true;
      outMenu.hidden = true;
      setMasterVolUI(startVol + dy / 140, true);
    }
  };
  const onUp = () => {
    jackOutEl.removeEventListener('pointermove', onMove);
    jackOutEl.removeEventListener('pointerup', onUp);
    jackOutEl.removeEventListener('pointercancel', onUp);
    if (!dragged) {
      inMenu.hidden = true;
      outMenu.hidden = !outMenu.hidden;
    }
  };
  jackOutEl.addEventListener('pointermove', onMove);
  jackOutEl.addEventListener('pointerup', onUp);
  jackOutEl.addEventListener('pointercancel', onUp);
});

outVolSlider.addEventListener('input', (e) => {
  ensureAudio();
  setMasterVolUI(parseFloat(e.target.value), true);
});

muteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  ensureAudio();
  setMasterVolUI(masterVol > 0.02 ? 0 : lastNonZeroVol, true);
});

jackOutEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  ensureAudio();
  setMasterVolUI(masterVol + wheelDelta(e, 0.0022), true);
}, { passive: false });

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) {
    setSourceSelectUI(prevSources);
    return;
  }
  await ensureAudio();
  try {
    const name = await engine.loadAudioFile(file);
    setSourceSelectUI('file');
    showToast(`FILE: ${name.slice(0, 22)}`);
  } catch (err) {
    setSourceSelectUI(prevSources);
    showToast('DECODE FAILED');
    console.error(err);
  }
});

// Drag & drop audio file anywhere on bench
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith('audio/')) return;
  await ensureAudio();
  try {
    const name = await engine.loadAudioFile(file);
    setSourceSelectUI('file');
    showToast(`FILE: ${name.slice(0, 22)}`);
  } catch (err) {
    console.error(err);
  }
});

document.getElementById('btn-clear-wires').addEventListener('click', () => {
  if (placedPads.size > 0) {
    placedPads.clear();
    heldKeyPads.clear();
    pushPadsToEngine();
    renderTraces();
  } else if (lockedPads.size > 0) {
    setPlayModeUI('live');
  }
});

document.getElementById('btn-flush').addEventListener('click', async () => {
  await ensureAudio();
  engine.resetDelay();
  showToast('DELAY MEMORY FLUSHED');
});

// Stereo WAV recorder button
recBtn.addEventListener('click', async () => {
  await ensureAudio();
  if (!engine.recording) {
    engine.startRecording();
    recBtn.classList.add('recording');
    showToast('RECORDING WAV...');
  } else {
    const blob = engine.stopRecording();
    recBtn.classList.remove('recording');
    if (blob) {
      const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `touchbends-${ts}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast('SAVED WAV');
    }
  }
});

// Shareable Bend URL encoder/decoder (#p=...)
function encodePatchHash() {
  const k = knobs.map((v) => Math.round(v * 100)).join(',');
  const pts = Array.from(placedPads.entries()).map(([id, s]) => `${id}-${Math.round(s * 100)}`).join('.');
  const shareable = engine.getActiveSources().filter((s) => s !== 'mic' && s !== 'file');
  const src = shareable.length ? shareable.join('+') : 'off';
  const payload = `k=${k}&o=${oscMode}&m=${playMode}&s=${src}` + (pts ? `&pts=${pts}` : '');
  return `#p=${encodeURIComponent(payload)}`;
}

function loadPatchFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#p=')) return;
  try {
    const raw = decodeURIComponent(h.slice(3));
    const params = new URLSearchParams(raw);
    const kStr = params.get('k');
    if (kStr) {
      kStr.split(',').forEach((n, idx) => {
        const v = parseInt(n, 10) / 100;
        if (!Number.isNaN(v) && idx < knobs.length) setKnobValue(idx, v, false);
      });
    }
    const o = parseInt(params.get('o') ?? '', 10);
    if (!Number.isNaN(o)) setOscModeUI(o);
    const m = params.get('m');
    if (m === 'live' || m === 'latch' || m === 'freeze') setPlayModeUI(m);
    placedPads.clear();
    const ptsStr = params.get('pts');
    if (ptsStr) {
      for (const seg of ptsStr.split('.')) {
        const [id, s] = seg.split('-').map((x) => parseInt(x, 10));
        if (!Number.isNaN(id) && id >= 0 && id < 12) {
          placedPads.set(id, Number.isNaN(s) ? 0.88 : Math.max(0.15, Math.min(1, s / 100)));
        }
      }
    } else {
      // Backward compatibility with earlier #p=...&w=a-b-s links
      const wStr = params.get('w');
      if (wStr) {
        for (const seg of wStr.split('.')) {
          const [a, b, s] = seg.split('-').map((x) => parseInt(x, 10));
          const str = Number.isNaN(s) ? 0.88 : Math.max(0.15, Math.min(1, s / 100));
          if (!Number.isNaN(a)) placedPads.set(a, Math.max(placedPads.get(a) || 0, str));
          if (!Number.isNaN(b)) placedPads.set(b, Math.max(placedPads.get(b) || 0, str));
        }
      }
    }
    renderTraces();
    pushPadsToEngine();
    const s = params.get('s');
    const validSrcs = ['drums', 'bass', 'synth', 'keys', 'guitar', 'kalimba', 'voice'];
    if (s && s !== 'off') {
      const list = s.split('+').filter((x) => validSrcs.includes(x));
      if (list.length) {
        pendingSourceFromHash = list;
        setSourceSelectUI(list);
      }
    }
    showToast('BEND LOADED FROM URL');
  } catch (err) {
    console.warn('Invalid bend hash', err);
  }
}

let pendingSourceFromHash = null;

shareBtn.addEventListener('click', async () => {
  const hash = encodePatchHash();
  history.replaceState(null, '', hash);
  const fullUrl = window.location.href;
  try {
    await navigator.clipboard.writeText(fullUrl);
    showToast('PATCH LINK COPIED');
  } catch {
    showToast('URL UPDATED — COPY ADDRESS BAR');
  }
});

function syncDrawerState() {
  document.body.classList.toggle('drawer-open', !patchDrawer.hidden || !manualDrawer.hidden);
  renderTraces();
  renderKeyHints();
}

document.getElementById('btn-patches').addEventListener('click', () => {
  manualDrawer.hidden = true;
  patchDrawer.hidden = !patchDrawer.hidden;
  syncDrawerState();
});
document.getElementById('btn-close-patches').addEventListener('click', () => {
  patchDrawer.hidden = true;
  syncDrawerState();
});

document.getElementById('btn-manual').addEventListener('click', () => {
  ensureAudio();
  patchDrawer.hidden = true;
  manualDrawer.hidden = !manualDrawer.hidden;
  syncDrawerState();
  syncKeyHintsVisibility();
});
document.getElementById('btn-close-manual').addEventListener('click', () => {
  manualDrawer.hidden = true;
  syncDrawerState();
});

// Interactive Manual: highlight physical controls & circuit nodes on the board
const signalArrowsSvg = document.getElementById('signal-arrows-svg');
let activeManualHl = [];

function clearSignalArrows() {
  boardEl.classList.remove('sig-focus');
  if (signalArrowsSvg) {
    signalArrowsSvg.querySelectorAll('.sig-arrow.lit').forEach((p) => p.classList.remove('lit'));
  }
}

function showSignalArrows(stage) {
  clearSignalArrows();
  if (!stage || !signalArrowsSvg) return;
  boardEl.classList.add('sig-focus');
  signalArrowsSvg.querySelectorAll('.sig-arrow').forEach((p) => {
    const stages = (p.dataset.stages || '').split(' ');
    if (stages.includes(stage)) p.classList.add('lit');
  });
}

function clearManualHighlight() {
  for (const el of activeManualHl) el.classList.remove('manual-hl');
  activeManualHl = [];
  boardEl.classList.remove('step-focus');
  clearSignalArrows();
}

function highlightBoardSelector(selector, dimOthers = false) {
  clearManualHighlight();
  if (!selector) return;
  document.querySelectorAll(selector).forEach((el) => {
    el.classList.add('manual-hl');
    activeManualHl.push(el);
  });
  if (dimOthers && activeManualHl.length > 0) {
    boardEl.classList.add('step-focus');
  }
}

let activeGuideStep = null;
let preHoverState = null;
let guideDemoTimer = null;
const manualGuideEl = document.querySelector('.m-guide');

function stopGuideDemoTimer() {
  if (guideDemoTimer) {
    clearInterval(guideDemoTimer);
    guideDemoTimer = null;
  }
}

async function restoreGuideHover() {
  stopGuideDemoTimer();
  if (!activeGuideStep) return;
  activeGuideStep = null;
  if (manualGuideEl) manualGuideEl.classList.remove('has-active');
  document.querySelectorAll('.m-guide li.active').forEach((li) => li.classList.remove('active'));
  clearManualHighlight();
  if (preHoverState) {
    const st = preHoverState;
    preHoverState = null;
    placedPads.clear();
    for (const [k, v] of st.pads.entries()) placedPads.set(k, v);
    st.knobs.forEach((val, idx) => setKnobValue(idx, val, false));
    setOscModeUI(st.oscMode);
    setPlayModeUI(st.playMode);
    if (st.startedTempSource) {
      await engine.setSource('off');
      setSourceSelectUI('off');
    }
  }
  pushPadsToEngine();
  renderTraces();
}

async function previewGuideStep(item) {
  const step = item.dataset.step;
  if (item.dataset.hl) highlightBoardSelector(item.dataset.hl, true);
  if (!step) return;
  if (activeGuideStep === step) return;
  await restoreGuideHover();
  if (!engine.started) return;

  const hadSources = prevSources.length > 0;
  preHoverState = {
    pads: new Map(placedPads),
    knobs: [...knobs],
    oscMode,
    playMode,
    startedTempSource: false,
  };
  activeGuideStep = step;
  item.classList.add('active');
  if (manualGuideEl) manualGuideEl.classList.add('has-active');

  const ensureTempStem = async (stem) => {
    if (!hadSources && activeGuideStep === step) {
      const res = await engine.setSource(stem);
      if (activeGuideStep !== step) {
        await engine.setSource('off');
        setSourceSelectUI('off');
        return;
      }
      setSourceSelectUI(res);
      if (preHoverState) preHoverState.startedTempSource = true;
    }
  };

  if (step === 'audio') {
    // Preview feeding audio into IN + bringing up MIX / DLY / FBK
    await ensureTempStem('drums');
    if (activeGuideStep !== step) return;
    highlightBoardSelector('#jack-in, #btn-source, .copper-pad[data-pad="10"], .knob-slot[data-knob="2"], .knob-slot[data-knob="4"], .knob-slot[data-knob="5"]', true);
    const audioFrames = [
      { mix: 0.35, dly: 0.36, fbk: 0.58 },
      { mix: 0.62, dly: 0.36, fbk: 0.76 },
    ];
    let idx = 0;
    const tick = () => {
      const f = audioFrames[idx % audioFrames.length];
      setKnobValue(2, f.mix, false);
      setKnobValue(4, f.dly, false);
      setKnobValue(5, f.fbk, false);
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 2200);
    return;
  }

  if (step === 'osc') {
    // Hold OSC + AMP at clear audio-rate pitches while stepping SW A through Sine, Saw, and Stepped Random noise
    placedPads.clear();
    placedPads.set(3, 0.85);
    placedPads.set(8, 0.85);
    highlightBoardSelector('.copper-pad[data-pad="3"], .copper-pad[data-pad="8"], .fader-left, #switch-a, #panel-toggle-a', true);
    const oscFrames = [
      { fader: 0.78, wave: 0 }, // Pure audible Sine
      { fader: 0.72, wave: 1 }, // Buzzing Sawtooth
      { fader: 0.88, wave: 2 }, // Audio-rate Stepped Random noise
      { fader: 0.85, wave: 0 }, // Higher Sine
    ];
    let idx = 0;
    const tick = () => {
      const f = oscFrames[idx % oscFrames.length];
      setKnobValue(6, f.fader, false);
      setOscModeUI(f.wave);
      pushPadsToEngine();
      renderTraces();
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 1800);
    return;
  }

  if (step === 'filter') {
    // Show core circuit-voltage rule on FLT: GND pulls down, VCC pulls up, OSC modulates (smooth & unhurried)
    await ensureTempStem('drums');
    if (activeGuideStep !== step) return;
    setKnobValue(1, 0.20, false); // ~9 o'clock (low-pass)
    setKnobValue(2, 0.50, false); // MIX at center
    const fltFrames = [
      { pads: [4, 5], fader: 0.44, wave: 0, hl: '.copper-pad[data-pad="4"], .copper-pad[data-pad="5"], .knob-slot[data-knob="1"]' }, // GND pulls down
      { pads: [4, 7], fader: 0.44, wave: 0, hl: '.copper-pad[data-pad="4"], .copper-pad[data-pad="7"], .knob-slot[data-knob="1"]' }, // VCC pulls up
      { pads: [3, 4], fader: 0.46, wave: 0, hl: '.copper-pad[data-pad="3"], .copper-pad[data-pad="4"], .fader-left, .knob-slot[data-knob="1"]' }, // OSC modulates
    ];
    let idx = 0;
    const tick = () => {
      const f = fltFrames[idx % fltFrames.length];
      setKnobValue(6, f.fader, false);
      setOscModeUI(f.wave);
      highlightBoardSelector(f.hl, true);
      // Smoothly ramp pressure in over ~240ms instead of an abrupt jump
      let stepNum = 0;
      const rampSteps = 6;
      const ramp = setInterval(() => {
        if (activeGuideStep !== step) { clearInterval(ramp); return; }
        stepNum++;
        const p = 0.85 * (stepNum / rampSteps);
        placedPads.clear();
        for (const pid of f.pads) placedPads.set(pid, p);
        pushPadsToEngine();
        renderTraces();
        if (stepNum >= rampSteps) clearInterval(ramp);
      }, 40);
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 2200);
    return;
  }

  if (step === 'chorus') {
    // Subtle musical analog chorus: KEYS + short DLY + slow Sine OSC lightly touching CLK
    await ensureTempStem('keys');
    if (activeGuideStep !== step) return;
    const chorusKnobs = [0.50, 0.32, 0.57, 0.50, 0.24, 0.74, 0.15, 0.48];
    chorusKnobs.forEach((v, i) => setKnobValue(i, v, false));
    setOscModeUI(0); // Sine
    setPlayModeUI('live');
    highlightBoardSelector('.copper-pad[data-pad="3"], .copper-pad[data-pad="2"], .fader-left, #switch-a, #panel-toggle-a, .knob-slot[data-knob="4"]', true);
    const clkDepths = [0.51, 0.36, 0.58];
    let idx = 0;
    const tick = () => {
      placedPads.clear();
      placedPads.set(3, 0.85);
      placedPads.set(2, clkDepths[idx % clkDepths.length]);
      pushPadsToEngine();
      renderTraces();
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 2200);
    return;
  }

  if (step === 'delay') {
    await ensureTempStem('drums');
    if (activeGuideStep !== step) return;
    setKnobValue(2, 0.62, false);
    setKnobValue(4, 0.34, false);
    setKnobValue(5, 0.74, false);
    const frames = [
      [2, 6], // CLK + DLY stutter
      null,   // release so fresh drums refill the delay
      [5, 6], // DLY + GND bitcrush/skips
      null,
      [2, 7], // CLK + VCC shimmer
      null,
    ];
    let idx = 0;
    const tick = () => {
      placedPads.clear();
      const pair = frames[idx % frames.length];
      if (pair) {
        placedPads.set(pair[0], 0.82);
        placedPads.set(pair[1], 0.82);
        highlightBoardSelector(`.copper-pad[data-pad="${pair[0]}"], .copper-pad[data-pad="${pair[1]}"], .knob-slot[data-knob="4"], .knob-slot[data-knob="5"]`, true);
      } else {
        highlightBoardSelector('.knob-slot[data-knob="2"], .knob-slot[data-knob="4"], .knob-slot[data-knob="5"]', true);
      }
      pushPadsToEngine();
      renderTraces();
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 1450);
    return;
  }

  if (step === 'voltage') {
    await ensureTempStem('synth');
    if (activeGuideStep !== step) return;
    highlightBoardSelector('.fader-right, .seed-recess', true);
    setKnobValue(2, 0.56, false);
    setKnobValue(4, 0.38, false);
    setKnobValue(5, 0.68, false);
    const vccFrames = [0.10, 0.50, 0.96, 0.14];
    let idx = 0;
    const tick = () => {
      setKnobValue(7, vccFrames[idx % vccFrames.length], false);
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 2400);
    return;
  }

  if (step === 'reverse') {
    await ensureTempStem('kalimba');
    if (activeGuideStep !== step) return;
    setKnobValue(2, 0.66, false);
    setKnobValue(4, 0.40, false);
    setKnobValue(5, 0.74, false);
    const frames = [
      { pads: [1, 2], mode: 'live',   hl: '.copper-pad[data-pad="1"], .copper-pad[data-pad="2"]' },
      { pads: [],     mode: 'freeze', hl: '#switch-b, #panel-toggle-b' },
      { pads: [],     mode: 'live',   hl: '#switch-b, #panel-toggle-b, .copper-pad[data-pad="1"]' },
    ];
    let idx = 0;
    const tick = () => {
      const f = frames[idx % frames.length];
      placedPads.clear();
      for (const p of f.pads) placedPads.set(p, 0.85);
      setPlayModeUI(f.mode);
      highlightBoardSelector(f.hl, true);
      pushPadsToEngine();
      renderTraces();
      idx++;
    };
    tick();
    guideDemoTimer = setInterval(tick, 2200);
    return;
  }
}

const signalBoxEl = document.querySelector('.m-signal-box');
if (signalBoxEl) {
  signalBoxEl.addEventListener('pointerenter', () => {
    showSignalArrows('all');
  });
  signalBoxEl.addEventListener('pointerleave', () => {
    clearManualHighlight();
  });
}

document.querySelectorAll('.m-signal-box [data-hl]').forEach((node) => {
  node.addEventListener('pointerenter', (e) => {
    e.stopPropagation();
    highlightBoardSelector(node.dataset.hl, true);
    showSignalArrows(node.dataset.sig || 'all');
  });
  node.addEventListener('pointerleave', () => {
    clearManualHighlight();
    if (signalBoxEl && signalBoxEl.matches(':hover')) {
      showSignalArrows('all');
    }
  });
});

document.querySelectorAll('.m-guide li[data-hl]').forEach((item) => {
  item.addEventListener('pointerenter', () => {
    // Only spotlight relevant pads/knobs visually on hover when no audio preview is running
    if (!activeGuideStep && item.dataset.hl) {
      highlightBoardSelector(item.dataset.hl, true);
    }
  });
  item.addEventListener('pointerleave', () => {
    if (!activeGuideStep) {
      clearManualHighlight();
    }
  });
});

document.querySelectorAll('.m-guide li[data-step]').forEach((item) => {
  item.addEventListener('click', async () => {
    const step = item.dataset.step;
    if (activeGuideStep === step) {
      await restoreGuideHover();
      return;
    }
    await ensureAudio();
    await previewGuideStep(item);
  });
});

document.getElementById('btn-close-manual').addEventListener('click', () => {
  clearManualHighlight();
  hideInspectCard();
  restoreGuideHover();
  syncKeyHintsVisibility();
});

// "At a Glance" callout tags + rich floating hardware inspector cards on hover
const glanceBtn = document.getElementById('btn-glance');
const glanceOverlay = document.getElementById('glance-overlay');
const inspectCard = document.getElementById('inspect-card');
const icCode = document.getElementById('ic-code');
const icTitle = document.getElementById('ic-title');
const icDesc = document.getElementById('ic-desc');
const icSub = document.getElementById('ic-sub');

const INSPECT_MAP = {
  'knob-0': { code: 'AMPLIFIER', title: 'Preamp', desc: 'Input gain and warm overdrive.' },
  'knob-1': { code: 'FILTER', title: 'LP / HP Cutoff', desc: 'Low-pass on the left, open in the middle, high-pass on the right.' },
  'knob-2': { code: 'MIXER', title: 'Dry / Wet', desc: 'Blends between the dry signal and the bent delay.' },
  'knob-3': { code: 'CLOCK', title: 'Delay Speed', desc: 'Downclocks into crunchy lo-fi on the left, speeds up to 2× on the right.' },
  'knob-4': { code: 'DELAY', title: 'Delay Time', desc: 'Tight string comb on the left, long echoes up to 20s on the right.' },
  'knob-5': { code: 'FEEDBACK', title: 'Repeats', desc: 'Off at noon, dual-mono on the left, ping-pong on the right.' },
  'knob-6': { code: 'OSC', title: 'Oscillator', desc: 'Sweeps from slow LFO to audio rate. Silent until you bend it in.' },
  'knob-7': { code: 'VCC', title: 'Voltage Rail', desc: 'Clean 9V in the middle. Down starves the battery into sag & sputter; up overvolts hot with drift and random shorts.' },
  'sw-a':   { code: 'SW A', title: 'Waveform', desc: 'Random, sawtooth, or sine for the oscillator.' },
  'sw-b':   { code: 'SW B', title: 'Play Mode', desc: 'Latch bends hands-free, play live, or freeze the delay buffer.' },
  'seed':   { code: 'DAISY', title: 'Status LEDs', desc: 'Top red LED shows rail voltage and clock beat. Bottom red LED is power.' },
  'seed-rst':{ code: 'RESET', title: 'Daisy Seed', desc: 'Click to reboot the DSP, clear latched pads, and flush delay memory.' },
  'jack-in':{ code: 'IN', title: 'Audio Input', desc: 'Click to pick loops, mic, or a file. Scroll for input gain.' },
  'jack-out':{ code: 'OUT', title: 'Output', desc: 'Click to mute or set volume. Scroll for level.' },
};

const PAD_INSPECT = {
  0:  { code: 'MIXER', title: 'Dry / Wet Node', desc: 'The summing point between dry and wet.' },
  1:  { code: 'RST', title: 'Reset Bus', desc: 'Reverses playback with CLOCK, or clears the delay with GND.' },
  2:  { code: 'CLOCK', title: 'Delay Clock', desc: 'Controls the delay chip speed and sample rate.' },
  3:  { code: 'OSC', title: 'Oscillator Out', desc: 'Patch this into AMPLIFIER, FILTER, CLOCK, DELAY, or MIXER.' },
  4:  { code: 'FILTER', title: 'Filter Cutoff', desc: 'Modulate with OSC for vocal sweeps or resonant pings.' },
  5:  { code: 'GND', title: 'Ground (0V)', desc: 'Pulls other nodes down toward zero.' },
  6:  { code: 'DELAY', title: 'Delay Read Head', desc: 'Scrub, stutter, or split into a stereo cloud.' },
  7:  { code: 'VCC', title: 'Power Rail', desc: 'Tap high voltage into AMPLIFIER for wavefolding, CLOCK for shimmer, DELAY for clouds, or GND to short the rail.' },
  8:  { code: 'AMPLIFIER', title: 'Preamp Stage', desc: 'Input gain and wavefolding overdrive.' },
  9:  { code: 'FEEDBACK', title: 'Feedback Return', desc: 'Loops repeats back through the delay.' },
  10: { code: 'IN',  title: 'Live Input Tip', desc: 'Tap or rub it like touching the tip of a live cable, or bridge it to OUT.' },
  11: { code: 'OUT', title: 'Output Probe', desc: 'Bridge to IN or AMPLIFIER for no-input feedback.' },
};

function hideInspectCard() {
  if (inspectCard) inspectCard.hidden = true;
}

function showInspectCardFor(el, info) {
  if (!inspectCard || !info) return;
  hideTooltip();
  const boardRect = boardEl.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const cx = rect.left - boardRect.left + rect.width * 0.5;
  const cy = rect.top - boardRect.top;
  const clampedX = Math.max(108, Math.min(boardRect.width - 108, cx));
  const clampedY = Math.max(76, cy);
  icCode.textContent = info.code;
  icTitle.textContent = info.title;
  icDesc.textContent = info.desc;
  icSub.textContent = info.sub || '';
  inspectCard.style.left = `${clampedX}px`;
  inspectCard.style.top = `${clampedY}px`;
  inspectCard.hidden = false;
}

function isInspectActive() {
  return (!manualDrawer.hidden) || (glanceOverlay && !glanceOverlay.hidden);
}

if (glanceBtn && glanceOverlay) {
  glanceBtn.addEventListener('click', () => {
    const show = glanceOverlay.hidden;
    glanceOverlay.hidden = !show;
    glanceBtn.classList.toggle('active', show);
  });
}

boardEl.addEventListener('pointermove', (e) => {
  if (!isInspectActive()) {
    hideInspectCard();
    return;
  }
  const t = e.target;
  const knobEl = t.closest('.knob-slot, .fader-slot');
  if (knobEl && knobEl.dataset.knob !== undefined) {
    showInspectCardFor(knobEl, INSPECT_MAP[`knob-${knobEl.dataset.knob}`]);
    return;
  }
  const swA = t.closest('#switch-a, #panel-toggle-a');
  if (swA) { showInspectCardFor(swA, INSPECT_MAP['sw-a']); return; }
  const swB = t.closest('#switch-b, #panel-toggle-b');
  if (swB) { showInspectCardFor(swB, INSPECT_MAP['sw-b']); return; }
  const seedRst = t.closest('#btn-seed-reset');
  if (seedRst) { showInspectCardFor(seedRst, INSPECT_MAP['seed-rst']); return; }
  const jackIn = t.closest('#jack-in');
  if (jackIn) { showInspectCardFor(jackIn, INSPECT_MAP['jack-in']); return; }
  const jackOut = t.closest('#jack-out');
  if (jackOut) { showInspectCardFor(jackOut, INSPECT_MAP['jack-out']); return; }
  const padEl = t.closest('.copper-pad[data-pad]');
  if (padEl) {
    const info = PAD_INSPECT[parseInt(padEl.dataset.pad, 10)];
    if (info) {
      showInspectCardFor(padEl, info);
      return;
    }
  }
  hideInspectCard();
});

boardEl.addEventListener('pointerleave', hideInspectCard);
boardEl.addEventListener('pointerdown', () => {
  hideInspectCard();
  boardEl.classList.remove('step-focus');
});

// Delayed floating hover tooltips (350ms hover intent; instantly dismissed on pointerdown/drag)
function hideTooltip() {
  clearTimeout(tipTimer);
  if (tooltipEl) tooltipEl.hidden = true;
}

function positionTooltip(x, y) {
  if (!tooltipEl) return;
  const pad = 12;
  const clampedX = Math.max(125, Math.min(window.innerWidth - 125, x));
  const clampedY = Math.max(46, y - pad);
  tooltipEl.style.left = `${clampedX}px`;
  tooltipEl.style.top = `${clampedY}px`;
}

function showTooltipText(text, x, y) {
  if (!tooltipEl || !text) return;
  const parts = text.split(' — ');
  if (parts.length > 1) {
    tooltipEl.innerHTML = `<strong>${parts[0]}</strong> — ${parts.slice(1).join(' — ')}`;
  } else {
    tooltipEl.textContent = text;
  }
  positionTooltip(x, y);
  tooltipEl.hidden = false;
}

function bindHoverTips(root = document) {
  root.querySelectorAll('[data-tip]').forEach((el) => {
    if (el.dataset.tipBound) return;
    el.dataset.tipBound = '1';
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      if (isInspectActive() && boardEl.contains(el)) return;
      hoveredTip = el.dataset.tip || '';
      if (hoveredTip) {
        clearTimeout(tipTimer);
        const cx = e.clientX;
        const cy = e.clientY;
        tipTimer = setTimeout(() => {
          if (hoveredTip === el.dataset.tip && activeTouches.size === 0) {
            showTooltipText(hoveredTip, cx, cy);
          }
        }, 350);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && tooltipEl && !tooltipEl.hidden) {
        positionTooltip(e.clientX, e.clientY);
      }
    });
    el.addEventListener('pointerleave', () => {
      if (hoveredTip === el.dataset.tip) {
        hoveredTip = '';
      }
      hideTooltip();
    });
    el.addEventListener('pointerdown', () => hideTooltip());
  });
}
bindHoverTips();
window.addEventListener('pointerdown', hideTooltip);

function renderKeyHints() {
  if (!keyHintsEl || keyHintsEl.hidden) return;
  keyHintsEl.innerHTML = '';
  for (const [padStr, label] of Object.entries(PAD_KEY_LABELS)) {
    const padId = parseInt(padStr, 10);
    const c = getPadCenterInBoard(padId);
    const badge = document.createElement('div');
    badge.className = 'key-badge';
    badge.textContent = label;
    badge.style.left = `${c.x.toFixed(1)}px`;
    badge.style.top = `${(c.y + (padId >= 10 ? 0 : 28)).toFixed(1)}px`;
    keyHintsEl.appendChild(badge);
  }
}

let keyHintsPinned = false;
const manualBrowserAcc = document.getElementById('manual-browser-acc');

function syncKeyHintsVisibility() {
  const autoShow = !manualDrawer.hidden && manualBrowserAcc && manualBrowserAcc.open;
  const show = keyHintsPinned || autoShow;
  keyHintsEl.hidden = !show;
  keysBtn.classList.toggle('active', keyHintsPinned);
  if (show) renderKeyHints();
}

keysBtn.addEventListener('click', () => {
  keyHintsPinned = !keyHintsPinned;
  syncKeyHintsVisibility();
});

if (manualBrowserAcc) {
  manualBrowserAcc.addEventListener('toggle', syncKeyHintsVisibility);
}

function showToast(text) {
  paramToast.textContent = text;
  paramToast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => paramToast.classList.remove('visible'), 900);
}

// ---------- Knobs & Faders ----------

function renderKnobEl(el, val) {
  const deg = -135 + val * 270;
  const rotor = el.querySelector('.knob-rotor');
  if (rotor) rotor.style.transform = `rotate(${deg.toFixed(1)}deg)`;
}

function renderFaderEl(el, val) {
  const thumb = el.querySelector('.fader-thumb');
  if (thumb) {
    // 1.0 = top (8%), 0.0 = bottom (92%)
    const pct = 92 - val * 84;
    thumb.style.top = `${pct.toFixed(1)}%`;
    // Dynamic overhead vertical perspective: top leans upward (-3.5px), bottom leans downward (+3.5px)
    thumb.style.setProperty('--fy', `${((0.5 - val) * 7.0).toFixed(2)}px`);
  }
}

function renderVccLedBrightness(bRaw) {
  if (!vccLed) return;
  const b = Math.max(0, Math.min(1, bRaw));
  if (b < 0.02) {
    vccLed.style.background = '#2a0907';
    vccLed.style.boxShadow = 'none';
  } else {
    const ov = Math.max(0, (b - 0.55) / 0.45);
    const r = Math.round(125 + 130 * Math.min(1, b * 1.45));
    const g = Math.round(14 + 22 * b + 88 * ov * ov);
    const bl = Math.round(12 + 12 * b + 58 * ov * ov);
    vccLed.style.background = `rgb(${r}, ${g}, ${bl})`;
    const halo1 = (3 + 11 * b).toFixed(1);
    const halo2 = (6 + 16 * ov).toFixed(1);
    vccLed.style.boxShadow =
      `0 0 ${halo1}px rgba(255, 42, 28, ${(0.35 + 0.65 * b).toFixed(2)}), ` +
      `0 0 ${halo2}px rgba(255, 68, 40, ${(0.15 + 0.55 * ov).toFixed(2)})`;
  }
}

function renderVccLedFromKnob(vccNorm) {
  const v = Math.max(0, Math.min(1, vccNorm));
  // Matches firmware LED curve: 0..0.5 quadratic starve (0..0.48), 0.5..1.0 overvolt (0.48..1.0)
  const b = v <= 0.5
    ? Math.pow(v / 0.5, 1.8) * 0.48
    : 0.48 + ((v - 0.5) / 0.5) * 0.52;
  renderVccLedBrightness(b);
}

function setKnobValue(index, val) {
  const clamped = Math.max(0, Math.min(1, val));
  knobs[index] = clamped;
  engine.setKnob(index, clamped);

  const el = document.querySelector(`[data-knob="${index}"]`);
  if (el) {
    if (el.classList.contains('knob-slot')) renderKnobEl(el, clamped);
    else renderFaderEl(el, clamped);
  }
  if (index === 7 && (!engine.started || hwConnected)) {
    renderVccLedFromKnob(clamped);
  }
}
renderVccLedFromKnob(knobs[7]);

// Bind Rotary Knobs
document.querySelectorAll('.knob-slot').forEach((el) => {
  const idx = parseInt(el.dataset.knob, 10);
  const def = parseFloat(el.dataset.default);
  renderKnobEl(el, knobs[idx]);

  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    ensureAudio();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const startY = e.clientY;
    const startVal = knobs[idx];

    const onMove = (ev) => {
      const sensitivity = ev.shiftKey ? 420 : 160;
      const dy = startY - ev.clientY;
      setKnobValue(idx, startVal + dy / sensitivity, true);
    };
    const onUp = () => {
      el.classList.remove('dragging');
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  });

  el.addEventListener('dblclick', () => {
    ensureAudio();
    setKnobValue(idx, 0.5, true);
  });

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    ensureAudio();
    setKnobValue(idx, knobs[idx] + wheelDelta(e, 0.0022), true);
  }, { passive: false });
});

// Bind Vertical Faders
document.querySelectorAll('.fader-slot').forEach((el) => {
  const idx = parseInt(el.dataset.knob, 10);
  const def = parseFloat(el.dataset.default);
  renderFaderEl(el, knobs[idx]);

  const updateFromPointer = (ev) => {
    const rect = el.getBoundingClientRect();
    const norm = 1 - (ev.clientY - rect.top) / rect.height;
    setKnobValue(idx, norm, true);
  };

  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    ensureAudio();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    updateFromPointer(e);

    const onMove = (ev) => updateFromPointer(ev);
    const onUp = () => {
      el.classList.remove('dragging');
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  });

  el.addEventListener('dblclick', () => {
    ensureAudio();
    setKnobValue(idx, def, true);
  });

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    ensureAudio();
    setKnobValue(idx, knobs[idx] + wheelDelta(e, 0.0022), true);
  }, { passive: false });
});

// ---------- 3-Way Hardware Switches (Front-panel legends + physical Touch 2 panel toggles) ----------

const panelToggleA = document.getElementById('panel-toggle-a');
const panelToggleB = document.getElementById('panel-toggle-b');

function updatePanelToggleVisual(el, pos, angleDeg = 0, worldLeanX = 0) {
  if (!el) return;
  el.dataset.pos = pos;
  // Convert world-space camera perspective lean (pointing slightly downward/outward from board center)
  // into the switch's local rotated SVG space so BOTH switches share the exact same camera lens!
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const toLocal = (wx, wy) => ({
    x: wx * cosA + wy * sinA,
    y: -wx * sinA + wy * cosA,
  });

  const isCenter = (pos === 'center');
  // Base center of the bushing top collar (shifted slightly toward camera in world space)
  const baseShift = toLocal(worldLeanX * 0.55, 2.3);
  const baseX = 32 + baseShift.x;
  const baseY = 19 + baseShift.y;
  // World-space lean for a tall vertical bat on the lower pad panel
  const centerLean = toLocal(worldLeanX, 5.2);
  const sideLean = toLocal(worldLeanX * 0.4, 1.8);
  const shVec = toLocal(0.8, 3.2);

  const tipX = isCenter ? (baseX + centerLean.x) : ((pos === 'left' ? baseX - 19 : baseX + 19) + sideLean.x);
  const tipY = isCenter ? (baseY + centerLean.y) : (baseY + sideLean.y);
  const tipR = isCenter ? 6.0 : 5.2;
  const shX = tipX + shVec.x;
  const shY = tipY + shVec.y;
  const specOff = toLocal(-1.6, -1.8);

  const shaftDark = el.querySelector('.bat-shaft-dark');
  const shaft = el.querySelector('.bat-shaft');
  const shadow = el.querySelector('.bat-shadow');
  const tip = el.querySelector('.bat-tip');
  const spec = el.querySelector('.bat-spec');

  if (shaftDark) { shaftDark.setAttribute('x1', baseX.toFixed(1)); shaftDark.setAttribute('y1', baseY.toFixed(1)); shaftDark.setAttribute('x2', tipX.toFixed(1)); shaftDark.setAttribute('y2', tipY.toFixed(1)); }
  if (shaft) { shaft.setAttribute('x1', baseX.toFixed(1)); shaft.setAttribute('y1', baseY.toFixed(1)); shaft.setAttribute('x2', tipX.toFixed(1)); shaft.setAttribute('y2', tipY.toFixed(1)); }
  if (shadow) { shadow.setAttribute('x1', (baseX + shVec.x * 0.25).toFixed(1)); shadow.setAttribute('y1', (baseY + shVec.y * 0.25).toFixed(1)); shadow.setAttribute('x2', shX.toFixed(1)); shadow.setAttribute('y2', shY.toFixed(1)); }
  if (tip) { tip.setAttribute('cx', tipX.toFixed(1)); tip.setAttribute('cy', tipY.toFixed(1)); tip.setAttribute('r', String(tipR)); }
  if (spec) { spec.setAttribute('cx', (tipX + specOff.x).toFixed(1)); spec.setAttribute('cy', (tipY + specOff.y).toFixed(1)); spec.setAttribute('r', isCenter ? '2.0' : '1.6'); }
}

function wirePanelToggle(el, orderedVals, getCurrent, applyVal, angleDeg) {
  if (!el) return;
  // In screen coordinates (+Y down), CSS rotate(angleDeg) places local +X at (cos(a), sin(a))
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  // Drag/flick along the switch axis to snap directly to left/center/right; simple click cycles cleanly!
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    ensureAudio();
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const startIdx = orderedVals.indexOf(getCurrent());
    let dragged = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const proj = dx * cosA + dy * sinA;
      if (Math.abs(proj) >= 10) {
        dragged = true;
        const deltaSteps = proj > 0 ? (proj >= 28 ? 2 : 1) : (proj <= -28 ? -2 : -1);
        const nextIdx = Math.max(0, Math.min(orderedVals.length - 1, startIdx + deltaSteps));
        if (orderedVals[nextIdx] !== getCurrent()) {
          applyVal(orderedVals[nextIdx]);
        }
      }
    };
    const onUp = (ev) => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      if (!dragged) {
        // Direct positional click along the switch's exact screen-space throw axis:
        // left/bottom-left -> index 0 (Rnd / Latch), center -> index 1 (Saw / Live), right/top-right -> index 2 (Sin / Freeze)
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const localX = (ev.clientX - cx) * cosA + (ev.clientY - cy) * sinA;
        const zone = Math.max(rect.width, rect.height) * 0.16;
        let targetIdx = 1;
        if (localX < -zone) targetIdx = 0;
        else if (localX > zone) targetIdx = 2;
        applyVal(orderedVals[targetIdx]);
      }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  });

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    e.stopPropagation();
    ensureAudio();
    const curIdx = orderedVals.indexOf(getCurrent());
    const dir = e.deltaY < 0 ? 1 : -1;
    const nextIdx = Math.max(0, Math.min(orderedVals.length - 1, curIdx + dir));
    if (nextIdx !== curIdx) applyVal(orderedVals[nextIdx]);
  }, { passive: false });
}

function setOscModeUI(mode) {
  oscMode = mode;
  engine.setOscMode(mode);
  document.querySelectorAll('#switch-a .sw-pos').forEach((b) => {
    b.classList.toggle('active', parseInt(b.dataset.val, 10) === mode);
  });
  updatePanelToggleVisual(panelToggleA, mode === 2 ? 'left' : (mode === 0 ? 'right' : 'center'), -12, -1.2);
}

function clearLatchCapture() {
  if (latchCaptureTimer) {
    clearTimeout(latchCaptureTimer);
    latchCaptureTimer = null;
  }
  latchCaptureHold = null;
}

function commitLockSnapshot(padsMap) {
  clearLatchCapture();
  lockedPads.clear();
  for (const [pid, val] of padsMap.entries()) {
    if (pid >= 0 && pid < 12 && val > 0.02) {
      lockedPads.set(pid, val);
    }
  }
  placedPads.clear();
  // Hold live pressures briefly (~40ms) with is_latched=true so contacts.h captures _latched_conductance,
  // then drop live pressures to 0 so contacts.h sets _has_latched_snapshot = true and accepts a fresh top layer!
  latchCaptureHold = new Map(lockedPads);
  engine.setPlayMode(false, true);
  pushPadsToEngine();
  latchCaptureTimer = setTimeout(() => {
    latchCaptureTimer = null;
    latchCaptureHold = null;
    pushPadsToEngine();
  }, 42);
}

function setPlayModeUI(mode) {
  const wasLatch = (playMode === 'latch');
  playMode = mode;
  // In hardware live display mode, mirror the physical switch without auto-latching web pads
  if (hwConnected) {
    if (mode !== 'latch') {
      lockedPads.clear();
    }
    clearLatchCapture();
    keyLatchPending.clear();
    engine.setPlayMode(mode === 'freeze', mode === 'latch');
  } else if (mode === 'latch') {
    // Gather currently active pads (placed + live touches + keyboard + MIDI)
    const snapshot = new Map();
    for (const [pid, val] of placedPads.entries()) {
      snapshot.set(pid, Math.max(snapshot.get(pid) || 0, val));
    }
    for (const t of activeTouches.values()) {
      if (t.padPressures) {
        for (const [pid, val] of t.padPressures.entries()) {
          if (pid >= 0 && pid < 12) snapshot.set(pid, Math.max(snapshot.get(pid) || 0, val));
        }
      } else if (t.pad >= 0 && t.pad < 12) {
        snapshot.set(t.pad, Math.max(snapshot.get(t.pad) || 0, t.pressure));
      }
    }
    for (const pid of heldKeyPads) {
      snapshot.set(pid, Math.max(snapshot.get(pid) || 0, 0.90));
    }
    for (let i = 0; i < 12; i++) {
      if (midiPadPressures[i] > 0.02) {
        snapshot.set(i, Math.max(snapshot.get(i) || 0, midiPadPressures[i]));
      }
    }
    if (!wasLatch && snapshot.size > 0) {
      commitLockSnapshot(snapshot);
    } else if (wasLatch && lockedPads.size === 0 && snapshot.size > 0) {
      // User entered Latch empty, clicked pads into placedPads, and clicked Lock again to commit them
      commitLockSnapshot(snapshot);
    } else if (!wasLatch) {
      lockedPads.clear();
      clearLatchCapture();
      engine.setPlayMode(false, true);
    }
  } else {
    if (wasLatch) {
      lockedPads.clear();
      clearLatchCapture();
      keyLatchPending.clear();
    }
    engine.setPlayMode(mode === 'freeze', false);
  }
  document.querySelectorAll('#switch-b .sw-pos').forEach((b) => {
    b.classList.toggle('active', b.dataset.val === mode);
  });
  updatePanelToggleVisual(panelToggleB, mode === 'latch' ? 'left' : (mode === 'freeze' ? 'right' : 'center'), -64, 1.2);
  pushPadsToEngine();
}

wirePanelToggle(panelToggleA, [2, 1, 0], () => oscMode, setOscModeUI, -12);
wirePanelToggle(panelToggleB, ['latch', 'live', 'freeze'], () => playMode, setPlayModeUI, -64);
updatePanelToggleVisual(panelToggleA, 'center', -12, -1.2);
updatePanelToggleVisual(panelToggleB, 'center', -64, 1.2);

// Use pointerdown (not click) so switches work while other fingers are holding pads on mobile!
document.querySelectorAll('#switch-a .sw-pos').forEach((btn) => {
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    ensureAudio();
    setOscModeUI(parseInt(btn.dataset.val, 10));
  });
});

document.querySelectorAll('#switch-b .sw-pos').forEach((btn) => {
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    ensureAudio();
    setPlayModeUI(btn.dataset.val);
  });
});

// ---------- Capacitive Touch Pads & Jumper Wires ----------

function getPadElement(padId) {
  return boardEl.querySelector(`[data-pad="${padId}"]`);
}

function getPadCenterInBoard(padId) {
  const el = getPadElement(padId);
  if (!el) return { x: 0, y: 0 };
  const br = boardEl.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return {
    x: r.left - br.left + r.width * 0.5,
    y: r.top - br.top + r.height * 0.5,
  };
}

function findPadAtPoint(clientX, clientY) {
  const el = document.elementFromPoint(clientX, clientY);
  if (!el) return -1;
  const padEl = el.closest('[data-pad]');
  if (!padEl) return -1;
  return parseInt(padEl.dataset.pad, 10);
}

// Sample the touch contact ellipse across center + 8 perimeter points so one thumb
// resting across a seam naturally bridges 2 or 3 adjacent pads!
function sampleTouchPads(ev, basePressure) {
  const hits = new Map(); // padId -> hit weight
  const rx = Math.max(18, (ev.width > 1 ? ev.width * 0.55 : 22));
  const ry = Math.max(18, (ev.height > 1 ? ev.height * 0.55 : 22));
  const d = 0.72;
  const pts = [
    [0, 0, 2.0],
    [rx, 0, 1.0], [-rx, 0, 1.0], [0, ry, 1.0], [0, -ry, 1.0],
    [rx * d, ry * d, 0.85], [-rx * d, ry * d, 0.85],
    [rx * d, -ry * d, 0.85], [-rx * d, -ry * d, 0.85],
  ];
  for (const [ox, oy, w] of pts) {
    const pid = findPadAtPoint(ev.clientX + ox, ev.clientY + oy);
    if (pid >= 0) {
      hits.set(pid, (hits.get(pid) || 0) + w);
    }
  }
  const padPressures = new Map();
  for (const [pid, w] of hits.entries()) {
    // 1–2 perimeter hits = soft edge bridge (~0.45..0.65); center+body hits = full basePressure
    const coverage = Math.min(1.0, 0.35 + (w / 4.2) * 0.65);
    padPressures.set(pid, Math.max(0.18, Math.min(1.0, basePressure * coverage)));
  }
  return padPressures;
}

function computePadPressures() {
  const p = new Float32Array(12);
  // Brief 42ms hold while DSP captures _latched_conductance snapshot
  if (latchCaptureHold) {
    for (const [padId, strength] of latchCaptureHold.entries()) {
      p[padId] = Math.max(p[padId], strength);
    }
    return p;
  }
  // Top-layer placed pads (never includes lockedPads, which live independently in DSP _latched_conductance!)
  for (const [padId, strength] of placedPads.entries()) {
    p[padId] = Math.max(p[padId], strength);
  }
  // Keyboard-held pads
  for (const padId of heldKeyPads) {
    p[padId] = Math.max(p[padId], 0.90);
  }
  // Touch 2 USB MIDI hardware pads
  for (let i = 0; i < 12; i++) {
    if (midiPadPressures[i] > 0) p[i] = Math.max(p[i], midiPadPressures[i]);
  }
  // Live direct multi-touch / single-thumb multi-pad bridging
  for (const t of activeTouches.values()) {
    if (t.padPressures) {
      for (const [pid, val] of t.padPressures.entries()) {
        if (pid >= 0 && pid < 12) p[pid] = Math.max(p[pid], val);
      }
    } else if (t.pad >= 0 && t.pad < 12) {
      p[t.pad] = Math.max(p[t.pad], t.pressure);
    }
  }
  return p;
}

function pushPadsToEngine() {
  const pressures = computePadPressures();
  engine.setPads(pressures);
  updatePadVisuals(pressures);
  renderTraces(pressures);
  if (clearWiresBtn) {
    clearWiresBtn.hidden = (placedPads.size === 0 && lockedPads.size === 0);
  }
}

function updatePadVisuals(pressures) {
  for (let i = 0; i < 12; i++) {
    const el = getPadElement(i);
    if (!el) continue;
    const p = pressures[i] || 0;
    const isLive = Array.from(activeTouches.values()).some((t) =>
      t.padPressures ? t.padPressures.has(i) : t.pad === i
    ) || heldKeyPads.has(i);
    const isPlaced = placedPads.has(i);
    const isLocked = lockedPads.has(i);
    const isTopActive = isLive || isPlaced || (!latchCaptureHold && p > 0.02);
    el.classList.toggle('locked', isLocked && !isTopActive);
    el.classList.toggle('active', isTopActive);
    el.classList.toggle('wired', isPlaced && !isLive);
    const shape = el.querySelector('.pad-shape');
    if (isLocked && !isTopActive) {
      if (shape) {
        shape.style.fill = '';
        shape.style.strokeWidth = '';
      } else {
        el.style.background = '';
      }
    } else if (shape) {
      if (p > 0.02) {
        const alpha = (0.08 + p * 0.34).toFixed(2);
        shape.style.fill = `rgba(240, 199, 94, ${alpha})`;
        shape.style.strokeWidth = i < 10 ? (3.5 + p * 1.8).toFixed(1) : (1.7 + p * 0.6).toFixed(1);
      } else {
        shape.style.fill = '';
        shape.style.strokeWidth = '';
      }
    } else {
      el.style.background = p > 0.02 ? `rgba(240, 199, 94, ${(0.12 + p * 0.30).toFixed(2)})` : '';
    }
  }
}

function renderTraces() {
  // Pressure-reactive pad glow shows active contacts cleanly without overlay lines
  if (wireSvg && wireSvg.childNodes.length) {
    wireSvg.innerHTML = '';
  }
}

// Derive continuous contact pressure from touch ellipse geometry (width/height) & stylus/hardware pressure.
function samplePointerPressure(e, fallback = 0.85) {
  if (e.pointerType === 'pen') {
    return Math.max(0.1, Math.min(1.0, e.pressure > 0 ? e.pressure : fallback));
  }
  if (e.pointerType === 'touch') {
    let geoP = null;
    if (e.width > 1 && e.height > 1) {
      // Typical finger contact diameter: ~14px (light graze) -> ~54px (firm flat press)
      const diam = Math.sqrt(e.width * e.height);
      const norm = (diam - 12) / 42;
      geoP = Math.max(0.15, Math.min(1.0, 0.15 + 0.85 * Math.pow(Math.max(0, Math.min(1, norm)), 0.85)));
    }
    const hasRealPressure = e.pressure > 0 && e.pressure !== 0.5 && e.pressure !== 1.0;
    if (geoP !== null && hasRealPressure) {
      return Math.max(geoP, e.pressure);
    }
    if (geoP !== null) return geoP;
    if (hasRealPressure) return Math.max(0.15, Math.min(1.0, e.pressure));
    return 0.80;
  }
  return fallback;
}

// Bind all 12 pads (called after pad_field.svg is mounted inline)
function bindPadElements() {
boardEl.querySelectorAll('[data-pad]').forEach((el) => {
  if (el.dataset.bound) return;
  el.dataset.bound = '1';
  const padId = parseInt(el.dataset.pad, 10);

  el.addEventListener('pointerdown', (e) => {
    if (e.button === 2) {
      e.preventDefault();
      placedPads.delete(padId);
      pushPadsToEngine();
      return;
    }
    e.preventDefault();
    ensureAudio();

    const basePressure = samplePointerPressure(e, 0.85);
    const wasPlaced = placedPads.has(padId);
    let sweptMulti = false;
    const sweepSet = new Set([padId]);

    const initPadPressures = (e.pointerType === 'touch') ? sampleTouchPads(e, basePressure) : new Map([[padId, basePressure]]);
    if (initPadPressures.size === 0) initPadPressures.set(padId, basePressure);

    activeTouches.set(e.pointerId, {
      pad: padId,
      pressure: wasPlaced ? placedPads.get(padId) : basePressure,
      padPressures: initPadPressures,
      startedInLatch: (playMode === 'latch'),
      startTime: performance.now(),
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    });

    if (padId === 10 || initPadPressures.has(10)) {
      engine.triggerTapP10(Math.max(0.25, basePressure));
    }

    pushPadsToEngine();

    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const t = activeTouches.get(e.pointerId);
      if (!t) return;

      const dx = ev.clientX - t.lastX;
      const dy = ev.clientY - t.lastY;
      t.lastX = ev.clientX;
      t.lastY = ev.clientY;

      // Touchscreens: thumb/finger contact ellipse bridges multiple pads across seams!
      if (ev.pointerType === 'touch') {
        const liveP = samplePointerPressure(ev, t.pressure);
        t.pressure = t.pressure * 0.35 + liveP * 0.65;
        const prevHad10 = Boolean(t.padPressures && t.padPressures.has(10));
        t.padPressures = sampleTouchPads(ev, t.pressure);
        t.pad = findPadAtPoint(ev.clientX, ev.clientY);
        if (!prevHad10 && t.padPressures.has(10)) {
          engine.triggerTapP10(Math.max(0.25, t.pressure));
        }
        if (t.padPressures.has(10)) {
          const speed = Math.min(1.0, Math.hypot(dx, dy) / 22);
          if (speed > 0.05) engine.setRubP10(speed);
        }
        pushPadsToEngine();
        return;
      }

      // Desktop mouse / trackpad: hold & drag across pads to bridge multiple pads live!
      // Holding Ctrl/Cmd while dragging passes over intermediate pads without picking them up.
      const underPad = findPadAtPoint(ev.clientX, ev.clientY);
      if (underPad >= 0 && !sweepSet.has(underPad) && !ev.ctrlKey && !ev.metaKey) {
        sweptMulti = true;
        sweepSet.add(underPad);
        t.padPressures.set(underPad, 0.85);
        if (underPad === 10) engine.triggerTapP10(0.85);
      }

      if (padId === 10 || underPad === 10) {
        const speed = Math.min(1.0, Math.hypot(dx, dy) / 7);
        if (speed > 0.03) engine.setRubP10(speed);
      }
      pushPadsToEngine();
    };

    const cleanup = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);

      const t = activeTouches.get(e.pointerId);
      const releasePad = t ? t.pad : padId;
      const movedDist = Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY);

      if (ev.pointerType === 'touch') {
        const elapsed = performance.now() - (t?.startTime || 0);
        if (playMode === 'latch' && t?.startedInLatch) {
          const touched = t.padPressures && t.padPressures.size > 0
            ? Array.from(t.padPressures.entries())
            : (releasePad >= 0 ? [[releasePad, Math.max(0.45, t?.pressure || 0.85)]] : []);
          if (touched.length === 1 && movedDist < 18) {
            const [pid, pval] = touched[0];
            if (placedPads.has(pid)) placedPads.delete(pid);
            else placedPads.set(pid, Math.max(0.45, pval));
          } else if (touched.length > 0) {
            for (const [pid, pval] of touched) {
              placedPads.set(pid, Math.max(placedPads.get(pid) || 0, Math.max(0.45, pval)));
            }
          }
        } else if (playMode !== 'latch' && elapsed < 220 && movedDist < 16 && releasePad === padId) {
          // Quick tap toggles a pad on/off even in Live/Freeze; hold (>= 220ms) or drag stays momentary
          if (wasPlaced) placedPads.delete(padId);
          else placedPads.set(padId, Math.max(0.55, t?.pressure || 0.85));
        }
      } else {
        const elapsed = performance.now() - (t?.startTime || 0);
        if (sweptMulti) {
          // Hold-drag across multiple pads:
          // - In Latch waiting for snapshot (lockedPads empty): DSP locks the dragged chord on release!
          // - With Shift: keep swept pads in top layer
          if (playMode === 'latch' && lockedPads.size === 0 && placedPads.size === 0) {
            for (const id of sweepSet) lockedPads.set(id, 0.85);
          } else if (ev.shiftKey) {
            for (const id of sweepSet) placedPads.set(id, 0.85);
          }
        } else if (!ev.altKey && elapsed < 240) {
          // Quick click (< 240ms) toggles this pad in the top layer; long-press (>= 240ms) stays momentary hold!
          if (wasPlaced) placedPads.delete(padId);
          else placedPads.set(padId, 0.85);
        }
      }

      activeTouches.delete(e.pointerId);
      pushPadsToEngine();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  });

  // Scroll on P10 IN rubs/scratches the contact mic; on other active pads adjusts contact pressure
  let rubReleaseTimer = null;
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (padId === 10 && !placedPads.has(10)) {
      ensureAudio();
      const speed = Math.min(1.0, Math.hypot(e.deltaX, e.deltaY) / 14);
      if (speed > 0.03) {
        engine.setRubP10(speed);
        // Briefly engage P10 contact pressure so the contact mic rub model sounds even when unlatched
        activeTouches.set('rub-wheel', {
          pad: 10,
          pressure: Math.max(0.45, speed),
          padPressures: new Map([[10, Math.max(0.45, speed)]]),
        });
        pushPadsToEngine();
        clearTimeout(rubReleaseTimer);
        rubReleaseTimer = setTimeout(() => {
          activeTouches.delete('rub-wheel');
          pushPadsToEngine();
        }, 120);
      }
      return;
    }
    const delta = wheelDelta(e, 0.0025);
    const cur = placedPads.get(padId) || 0;
    if (cur === 0 && delta <= 0) return;
    ensureAudio();
    const next = cur + delta;
    if (next <= 0.06) {
      placedPads.delete(padId);
    } else {
      const clamped = Math.max(0.10, Math.min(1.0, next));
      placedPads.set(padId, clamped);
    }
    pushPadsToEngine();
    renderTraces();
  }, { passive: false });

  // Safari MacBook Force Touch pressure support on pads
  el.addEventListener('webkitmouseforcechanged', (e) => {
    if (activeTouches.size === 0) return;
    // webkitForce ranges roughly 1.0 (click) -> 2.0+ (deep force press)
    const forceNorm = Math.max(0.2, Math.min(1.0, (e.webkitForce - 0.5) / 1.8));
    for (const t of activeTouches.values()) {
      if (t.pad === padId) {
        t.pressure = forceNorm;
        if (placedPads.has(padId)) placedPads.set(padId, forceNorm);
      }
    }
    pushPadsToEngine();
  });

  el.addEventListener('contextmenu', (e) => e.preventDefault());
});
}

// Prevent Android/iOS long-press context menu & text selection on the entire hardware board
boardEl.addEventListener('contextmenu', (e) => e.preventDefault());
boardEl.addEventListener('selectstart', (e) => e.preventDefault());
const padFieldEl = document.getElementById('pad-field');
if (padFieldEl) {
  padFieldEl.addEventListener('touchstart', (e) => {
    if (!e.target.closest('.hw-switch')) e.preventDefault();
  }, { passive: false });
  padFieldEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    if (e.target.closest('[data-pad]') || e.target.closest('.hw-switch')) return;
    const basePressure = samplePointerPressure(e, 0.85);
    const hits = sampleTouchPads(e, basePressure);
    if (hits.size === 0) return;

    e.preventDefault();
    ensureAudio();
    activeTouches.set(e.pointerId, {
      pad: -1,
      pressure: basePressure,
      padPressures: hits,
      startedInLatch: (playMode === 'latch'),
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    });
    pushPadsToEngine();

    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const t = activeTouches.get(e.pointerId);
      if (!t) return;
      const liveP = samplePointerPressure(ev, t.pressure);
      t.pressure = t.pressure * 0.35 + liveP * 0.65;
      t.padPressures = sampleTouchPads(ev, t.pressure);
      pushPadsToEngine();
    };
    const cleanup = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      const t = activeTouches.get(e.pointerId);
      if (playMode === 'latch' && t?.startedInLatch && t.padPressures) {
        for (const [pid, pval] of t.padPressures.entries()) {
          placedPads.set(pid, Math.max(placedPads.get(pid) || 0, Math.max(0.45, pval)));
        }
      }
      activeTouches.delete(e.pointerId);
      pushPadsToEngine();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  });
}

// Load organic copper pad SVG (with hand-drawn faceplate glyphs) inline
async function mountPadField() {
  const mount = document.getElementById('pad-svg-mount');
  if (!mount) return;
  const resp = await fetch('./assets/pad_field.svg', { cache: 'no-cache' });
  if (resp.ok) {
    mount.innerHTML = await resp.text();
    const svg = mount.querySelector('svg');
    if (svg) svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }
  boardEl.querySelectorAll('.copper-pad').forEach((padEl) => {
    const pid = parseInt(padEl.dataset.pad, 10);
    if (PADS[pid]) {
      padEl.dataset.tip = `${PADS[pid].name} (${PADS[pid].code}) — ${PADS[pid].desc}`;
    }
  });
  bindHoverTips(boardEl);
  bindPadElements();
  loadPatchFromHash();
  renderTraces();
}
mountPadField();

window.addEventListener('resize', () => {
  renderTraces();
  renderKeyHints();
});

// ---------- Keyboard Pad Emulation + Quick Modifiers ----------

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;

  // Quick modifiers: Space = momentary Freeze, Esc/Backspace = clear wires, 1/2 = cycle switches
  if (e.code === 'Space') {
    e.preventDefault();
    ensureAudio();
    if (spaceFreezePrevMode === null && playMode !== 'freeze') {
      spaceFreezePrevMode = playMode;
      setPlayModeUI('freeze');
      showToast('FREEZE (HOLD)');
    }
    return;
  }
  if (e.code === 'Escape' || e.code === 'Backspace') {
    e.preventDefault();
    if (placedPads.size > 0 || heldKeyPads.size > 0) {
      placedPads.clear();
      heldKeyPads.clear();
      pushPadsToEngine();
      showToast(lockedPads.size > 0 ? 'TOP LAYER CLEARED' : 'CLEARED');
    } else if (lockedPads.size > 0) {
      setPlayModeUI('live');
      showToast('UNLOCKED');
    }
    return;
  }
  if (e.code === 'Digit1') {
    e.preventDefault();
    ensureAudio();
    const order = [2, 1, 0]; // RND -> SAW -> SIN
    const next = order[(order.indexOf(oscMode) + 1) % order.length];
    setOscModeUI(next);
    showToast(`OSC: ${['SINE', 'SAWTOOTH', 'STEPPED RANDOM'][next]}`);
    return;
  }
  if (e.code === 'Digit2') {
    e.preventDefault();
    ensureAudio();
    const order = ['latch', 'live', 'freeze'];
    const next = order[(order.indexOf(playMode) + 1) % order.length];
    setPlayModeUI(next);
    showToast(`MODE: ${next.toUpperCase()}`);
    return;
  }

  const padId = KEY_TO_PAD[e.code];
  if (padId === undefined) return;
  e.preventDefault();
  ensureAudio();

  if (padId === 10) {
    engine.triggerTapP10(0.88);
  }

  if (e.shiftKey) {
    if (placedPads.has(padId)) {
      placedPads.delete(padId);
      heldKeyPads.delete(padId);
    } else {
      placedPads.set(padId, 0.88);
    }
  } else {
    heldKeyPads.add(padId);
    if (playMode === 'latch' && lockedPads.size === 0 && placedPads.size === 0) {
      keyLatchPending.add(padId);
    }
  }
  pushPadsToEngine();
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && spaceFreezePrevMode !== null) {
    setPlayModeUI(spaceFreezePrevMode);
    spaceFreezePrevMode = null;
    return;
  }
  const padId = KEY_TO_PAD[e.code];
  if (padId === undefined) return;
  if (heldKeyPads.delete(padId)) {
    if (playMode === 'latch' && lockedPads.size === 0 && heldKeyPads.size === 0 && keyLatchPending.size > 0) {
      for (const pid of keyLatchPending) lockedPads.set(pid, 0.90);
      keyLatchPending.clear();
    }
    pushPadsToEngine();
  }
});

window.addEventListener('blur', () => {
  if (spaceFreezePrevMode !== null) {
    setPlayModeUI(spaceFreezePrevMode);
    spaceFreezePrevMode = null;
  }
  if (heldKeyPads.size > 0 || activeTouches.size > 0) {
    heldKeyPads.clear();
    activeTouches.clear();
    pushPadsToEngine();
  }
});

// ---------- Live Telemetry Feedback ----------

const lastRenderedP = new Float32Array(12);

engine.onTelemetry = (tel) => {
  // Live Daisy Seed red User/Activity SMD LED (starve dim -> 9V warm red -> 18V overdriven hot red)
  if (!hwConnected) {
    renderVccLedBrightness(tel.led);
  }

  // Paint live / top-layer pads in bright gold; keep locked-only background pads greyed out via .locked CSS
  if (tel.pressures) {
    const eff = new Float32Array(12);
    for (let i = 0; i < 12; i++) {
      const isLiveTouch = Array.from(activeTouches.values()).some((t) =>
        t.padPressures ? t.padPressures.has(i) : t.pad === i
      ) || heldKeyPads.has(i);
      const isTopLayer = isLiveTouch || placedPads.has(i) || midiPadPressures[i] > 0.02;
      if (!isTopLayer) {
        // Keep low/high-voltage ghost shorts invisible (locked pads render via .locked CSS)
        eff[i] = 0;
      } else {
        eff[i] = Math.max(tel.pressures[i] || 0, placedPads.get(i) || 0);
      }
    }
    for (let i = 0; i < 12; i++) {
      const p = eff[i];
      const isOff = p <= 0.02;
      const wasOff = lastRenderedP[i] <= 0.02;
      if (isOff && wasOff) continue;
      if (!isOff && !wasOff && Math.abs(p - lastRenderedP[i]) < 0.025) continue;
      lastRenderedP[i] = isOff ? 0 : p;
      const el = getPadElement(i);
      if (!el) continue;
      const isLockedOnly = lockedPads.has(i) && isOff;
      el.classList.toggle('locked', isLockedOnly);
      el.classList.toggle('active', !isOff);
      const shape = el.querySelector('.pad-shape');
      if (shape) {
        if (!isOff) {
          const alpha = (0.08 + p * 0.34).toFixed(2);
          shape.style.fill = `rgba(240, 199, 94, ${alpha})`;
          shape.style.strokeWidth = i < 10 ? (3.5 + p * 1.8).toFixed(1) : (1.7 + p * 0.6).toFixed(1);
        } else {
          shape.style.fill = '';
          shape.style.strokeWidth = '';
        }
      } else {
        el.style.background = !isOff ? `rgba(240, 199, 94, ${(0.12 + p * 0.30).toFixed(2)})` : '';
      }
    }
  }
};

// ---------- Bend Notebook (localStorage + PNG Bend Card Export + Examples) ----------

const STORAGE_KEY = 'touchbends.notebook.v1';

function loadSavedBends() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function persistSavedBends(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn('Could not save bend to localStorage', err);
  }
}

function getCurrentBendPairs() {
  const arr = Array.from(placedPads.entries()).sort((a, b) => a[0] - b[0]);
  const pairs = [];
  for (let i = 0; i < arr.length - 1; i++) {
    pairs.push([arr[i][0], arr[i + 1][0], +Math.min(arr[i][1], arr[i + 1][1]).toFixed(2)]);
  }
  return pairs;
}

function snapshotCurrentBend(name) {
  const combined = new Map(placedPads);
  for (const [id, s] of lockedPads.entries()) {
    combined.set(id, Math.max(combined.get(id) || 0, s));
  }
  for (let i = 0; i < 12; i++) {
    if (midiPadPressures[i] > 0.05) {
      combined.set(i, Math.max(combined.get(i) || 0, midiPadPressures[i]));
    }
  }
  const activeIds = Array.from(combined.keys()).sort((a, b) => a - b);
  const autoName = activeIds.length > 0
    ? activeIds.map((id) => PADS[id].name).join(' + ')
    : 'untitled bend';
  const cleanName = (name || '').trim() || autoName;
  const knobMap = {};
  knobs.forEach((v, i) => { knobMap[i] = +v.toFixed(2); });
  const shareable = engine.getActiveSources().filter((s) => s !== 'mic' && s !== 'file');
  const src = shareable.length ? shareable.join('+') : 'off';
  return {
    id: Date.now().toString(36),
    name: cleanName,
    source: src,
    knobs: knobMap,
    oscMode,
    playMode,
    pads: getCurrentBendPairs(),
    points: Array.from(combined.entries()).map(([id, s]) => [id, +s.toFixed(2)]),
    savedAt: new Date().toISOString().slice(0, 10),
  };
}

async function applyBend(rec, clickedBtn = null) {
  patchDrawer.querySelectorAll('.patch-item.active').forEach((el) => el.classList.remove('active'));
  if (clickedBtn) clickedBtn.classList.add('active');
  if (rec.knobs) {
    for (const [k, v] of Object.entries(rec.knobs)) {
      setKnobValue(parseInt(k, 10), v, false);
    }
  }
  if (typeof rec.oscMode === 'number') {
    setOscModeUI(rec.oscMode);
  }
  lockedPads.clear();
  clearLatchCapture();
  placedPads.clear();
  setPlayModeUI(rec.playMode || 'live');
  if (rec.points && rec.points.length > 0) {
    for (const [id, s] of rec.points) {
      placedPads.set(id, typeof s === 'number' ? s : 0.88);
    }
  } else {
    for (const entry of (rec.pads || [])) {
      const [a, b, s] = entry;
      const str = typeof s === 'number' ? s : 0.88;
      placedPads.set(a, Math.max(placedPads.get(a) || 0, str));
      placedPads.set(b, Math.max(placedPads.get(b) || 0, str));
    }
  }
  renderTraces();
  showToast(`BEND: ${rec.name.toUpperCase()}`);
  if (window.innerWidth < 820) {
    patchDrawer.hidden = true;
    syncDrawerState();
  }
  await ensureAudio();
  pushPadsToEngine();
  if (rec.source) {
    const list = rec.source === 'off' ? [] : rec.source.split('+').filter(Boolean);
    engine.stopCurrentSource();
    for (const s of list) {
      await engine.addSource(s);
    }
    setSourceSelectUI(engine.getActiveSources());
  }
}

// Render a crisp 880x1140 dark PCB Bend Sheet PNG (zero external dependencies)
function exportBendPng(bend) {
  const W = 880, H = 1140;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');

  // Matte black PCB card
  ctx.fillStyle = '#111110';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#38342b';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, W - 36, H - 36);

  // Header
  ctx.fillStyle = '#f0c75e';
  ctx.font = '700 28px ui-monospace, Menlo, monospace';
  ctx.fillText('TOUCH BENDS', 48, 72);
  ctx.fillStyle = '#8d877a';
  ctx.font = '14px ui-monospace, Menlo, monospace';
  ctx.fillText(bend.savedAt || new Date().toISOString().slice(0, 10), W - 150, 70);

  ctx.fillStyle = '#e8e2d4';
  ctx.font = '700 22px ui-monospace, Menlo, monospace';
  ctx.fillText(bend.name.toUpperCase(), 48, 114);

  const oscNames = ['SIN', 'SAW', 'RND'];
  const meta = `IN: ${(bend.source || 'off').toUpperCase()}   ·   OSC: ${oscNames[bend.oscMode ?? 1]}   ·   MODE: ${(bend.playMode || 'live').toUpperCase()}`;
  ctx.fillStyle = '#9c813c';
  ctx.font = '13px ui-monospace, Menlo, monospace';
  ctx.fillText(meta, 48, 144);

  ctx.strokeStyle = '#262420';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(48, 166); ctx.lineTo(W - 48, 166); ctx.stroke();

  // Draw 6 knobs
  const kSpec = [
    { idx: 1, name: 'FLT', x: 240, y: 268 },
    { idx: 2, name: 'MIX', x: 380, y: 268 },
    { idx: 3, name: 'CLK', x: 520, y: 268 },
    { idx: 4, name: 'DLY', x: 660, y: 268 },
    { idx: 0, name: 'AMP', x: 240, y: 422 },
    { idx: 5, name: 'FBK', x: 660, y: 422 },
  ];
  for (const k of kSpec) {
    const val = bend.knobs?.[k.idx] ?? 0.5;
    const ang = (-135 + val * 270 - 90) * Math.PI / 180;
    ctx.beginPath();
    ctx.arc(k.x, k.y, 38, 0, Math.PI * 2);
    ctx.fillStyle = '#181715';
    ctx.fill();
    ctx.strokeStyle = '#9c813c';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(k.x + Math.cos(ang) * 8, k.y + Math.sin(ang) * 8);
    ctx.lineTo(k.x + Math.cos(ang) * 33, k.y + Math.sin(ang) * 33);
    ctx.strokeStyle = '#f0c75e';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.fillStyle = '#d4cec0';
    ctx.font = '700 13px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${k.name} ${Math.round(val * 100)}%`, k.x, k.y + 58);
  }

  // Draw 2 faders (OSC left, VCC right)
  const fSpec = [
    { idx: 6, name: 'OSC', x: 105 },
    { idx: 7, name: 'VCC', x: 775 },
  ];
  for (const f of fSpec) {
    const val = bend.knobs?.[f.idx] ?? 0.5;
    const topY = 232, botY = 448;
    ctx.strokeStyle = '#38342b';
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(f.x, topY); ctx.lineTo(f.x, botY); ctx.stroke();

    const ty = botY - val * (botY - topY);
    ctx.fillStyle = '#25231f';
    ctx.strokeStyle = '#f0c75e';
    ctx.lineWidth = 2;
    ctx.fillRect(f.x - 18, ty - 8, 36, 16);
    ctx.strokeRect(f.x - 18, ty - 8, 36, 16);

    ctx.fillStyle = '#d4cec0';
    ctx.font = '700 13px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${f.name} ${Math.round(val * 100)}%`, f.x, botY + 34);
  }

  // Draw 12-pad map + clipped wires
  const padCoords = {
    10: [290, 560], 11: [590, 560],
    0:  [230, 665], 1:  [440, 655], 2: [650, 665],
    3:  [125, 815], 4:  [300, 815], 5: [440, 870], 6: [580, 815], 7: [755, 815],
    8:  [275, 975], 9:  [605, 975],
  };

  const activeSet = new Set();
  for (const p of (bend.pads || [])) { activeSet.add(p[0]); activeSet.add(p[1]); }

  for (const [idStr, [px, py]] of Object.entries(padCoords)) {
    const id = parseInt(idStr, 10);
    const active = activeSet.has(id);
    const rx = id >= 10 ? 58 : 54;
    const ry = id >= 10 ? 24 : 34;
    ctx.fillStyle = active ? '#322814' : '#161513';
    ctx.strokeStyle = active ? '#f0c75e' : '#6c5a2d';
    ctx.lineWidth = active ? 3 : 2;
    ctx.beginPath();
    ctx.roundRect(px - rx, py - ry, rx * 2, ry * 2, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = active ? '#fff0bd' : '#d6b662';
    ctx.font = '700 16px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(PADS[id].name, px, py + 6);
  }

  // Draw wires over pads
  const colors = ['#c95b3c', '#d8a43b', '#6d916e', '#d6cfc0', '#b56e4d'];
  (bend.pads || []).forEach((entry, idx) => {
    const [a, b, s = 0.9] = entry;
    const p1 = padCoords[a], p2 = padCoords[b];
    if (!p1 || !p2) return;
    const cx = (p1[0] + p2[0]) * 0.5;
    const cy = (p1[1] + p2[1]) * 0.5 + 36;
    ctx.beginPath();
    ctx.moveTo(p1[0], p1[1]);
    ctx.quadraticCurveTo(cx, cy, p2[0], p2[1]);
    ctx.strokeStyle = colors[idx % colors.length];
    ctx.lineWidth = 3 + s * 3;
    ctx.lineCap = 'round';
    ctx.stroke();

    for (const pt of [p1, p2]) {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 6, 0, Math.PI * 2);
      ctx.fillStyle = '#f0c75e';
      ctx.fill();
      ctx.strokeStyle = '#111110';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  });

  // Footer
  ctx.textAlign = 'left';
  ctx.fillStyle = '#6c675d';
  ctx.font = '12px ui-monospace, Menlo, monospace';
  const wireSummary = (bend.pads || []).map(([a, b, s]) => `${PADS[a].name}-${PADS[b].name} (${Math.round((s ?? 0.9) * 100)}%)`).join('  ·  ') || 'no wires';
  ctx.fillText(wireSummary, 48, H - 46);

  const slug = bend.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bend';
  const a = document.createElement('a');
  a.href = c.toDataURL('image/png');
  a.download = `touchbends-${slug}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('EXPORTED PNG');
}

function renderSavedBends() {
  const list = loadSavedBends();
  savedBendsSection.hidden = list.length === 0;
  savedBendList.innerHTML = '';
  for (const bend of list) {
    const row = document.createElement('div');
    row.className = 'patch-row';

    const item = document.createElement('button');
    item.className = 'patch-item';
    item.type = 'button';
    const wireText = (bend.pads || []).map(([a, b]) => `${PADS[a]?.name}+${PADS[b]?.name}`).join(' · ') || 'no wires';
    item.innerHTML = `<div class="patch-item-title">${bend.name}</div><div class="patch-item-note">${wireText} · ${(bend.source || 'off').toUpperCase()}</div>`;
    item.addEventListener('click', () => applyBend(bend, item));

    const pngBtn = document.createElement('button');
    pngBtn.className = 'patch-mini-btn';
    pngBtn.type = 'button';
    pngBtn.textContent = 'PNG';
    pngBtn.title = 'Download PNG bend card';
    pngBtn.addEventListener('click', () => exportBendPng(bend));

    const delBtn = document.createElement('button');
    delBtn.className = 'patch-mini-btn del';
    delBtn.type = 'button';
    delBtn.textContent = '×';
    delBtn.title = 'Delete saved bend';
    delBtn.addEventListener('click', () => {
      persistSavedBends(loadSavedBends().filter((x) => x.id !== bend.id));
      renderSavedBends();
    });

    row.append(item, pngBtn, delBtn);
    savedBendList.appendChild(row);
  }
}

document.getElementById('btn-save-bend').addEventListener('click', () => {
  const bend = snapshotCurrentBend(bendNameInput.value);
  const list = loadSavedBends();
  list.unshift(bend);
  persistSavedBends(list);
  bendNameInput.value = '';
  renderSavedBends();
  showToast(`SAVED: ${bend.name.toUpperCase()}`);
});

document.getElementById('btn-export-png').addEventListener('click', () => {
  exportBendPng(snapshotCurrentBend(bendNameInput.value));
});

renderSavedBends();

RECIPES.forEach((rec) => {
  const row = document.createElement('div');
  row.className = 'patch-row';
  const item = document.createElement('button');
  item.className = 'patch-item';
  item.type = 'button';
  item.innerHTML = `<div class="patch-item-title">${rec.name}</div>`;
  item.addEventListener('click', () => applyBend(rec, item));

  const pngBtn = document.createElement('button');
  pngBtn.className = 'patch-mini-btn';
  pngBtn.type = 'button';
  pngBtn.textContent = 'PNG';
  pngBtn.title = 'Download PNG bend card';
  pngBtn.addEventListener('click', () => exportBendPng(rec));

  row.append(item, pngBtn);
  patchList.appendChild(row);
});

// ---------- Touch 2 USB MIDI Controller Mapping (03_usb_midi firmware) ----------
// CC 14..19 = S30..S35 knobs, CC 1 = S36 OSC fader, CC 21 = S37 VCC fader
// CC 30..41 = P00..P11 continuous pressure, CC 80 = Switch A, CC 81 = Switch B
const MIDI_CC_TO_KNOB = { 14: 0, 15: 1, 16: 2, 17: 3, 18: 4, 19: 5, 1: 6, 21: 7 };
const MIDI_NOTE_TO_PAD = {
  48: 0, 50: 1, 52: 2, 53: 3, 55: 4, 57: 5,
  59: 6, 60: 7, 62: 8, 64: 9, 36: 10, 38: 11,
};
let seenTouch2Midi = false;
let hwAutoMuted = false;
let hwInspectTimer = null;
let hwSyncGraceUntil = 0;
let hwFirmwareMinor = null;
let hwLatchedLo = 0;
let hwLatchedHi = 0;

function applyHwLatchedMask() {
  const mask = (hwLatchedLo & 0x3f) | ((hwLatchedHi & 0x3f) << 6);
  lockedPads.clear();
  for (let i = 0; i < 12; i++) {
    if (mask & (1 << i)) lockedPads.set(i, 0.85);
  }
  pushPadsToEngine();
}
const hwLiveBar = document.getElementById('hw-live-bar');
const hwLiveLabel = document.getElementById('hw-live-label');
const hwSyncBtn = document.getElementById('btn-hw-sync');

function formatHwPortName(portName) {
  if (!portName || /daisy|touch|synthux/i.test(portName)) return 'TouchBends';
  return portName;
}

if (hwSyncBtn) {
  hwSyncBtn.addEventListener('click', () => {
    hwSyncGraceUntil = performance.now() + 700;
    engine.sendMidiCC(120, 127);
    showToast('SYNCED WITH HARDWARE');
  });
}

const KNOB_TO_SIG = { 0: 'amp', 1: 'flt', 2: 'mix', 3: 'dly', 4: 'dly', 5: 'dly', 6: 'all', 7: 'all' };

function flashHardwareInspect(key, el, sigStage) {
  if (performance.now() < hwSyncGraceUntil) return;
  if (!isInspectActive() || !el) return;
  const info = INSPECT_MAP[key];
  if (info) showInspectCardFor(el, info);
  if (sigStage) showSignalArrows(sigStage);
  if (hwInspectTimer) clearTimeout(hwInspectTimer);
  hwInspectTimer = setTimeout(() => {
    hideInspectCard();
    if (!activeGuideStep) clearSignalArrows();
  }, 2000);
}

function markHwGuideDone(stepName) {
  const li = document.querySelector(`.m-guide li[data-step="${stepName}"]`);
  if (li && !li.classList.contains('hw-done')) {
    li.classList.add('hw-done');
  }
}

function checkHardwareGuideProgress() {
  if (!hwConnected && !seenTouch2Midi) return;
  const p = (id) => midiPadPressures[id] > 0.08;
  if (p(3) && p(8)) markHwGuideDone('osc');
  if (p(10) || (knobs[2] > 0.35 && knobs[4] > 0.25 && Math.abs(knobs[5] - 0.5) > 0.15)) markHwGuideDone('audio');
  if (p(4) && (p(5) || p(7) || p(3))) markHwGuideDone('filter');
  if (p(3) && p(2)) markHwGuideDone('chorus');
  if ((p(2) && p(5)) || (p(2) && p(6)) || (p(2) && p(7)) || (p(6) && p(7))) markHwGuideDone('delay');
  if (knobs[7] < 0.30 || knobs[7] > 0.72) markHwGuideDone('voltage');
  if (playMode !== 'live' || (p(1) && (p(5) || p(2)))) markHwGuideDone('reverse');
}

// ---------- Firmware Update Checker + 1-Click WebUSB DFU Flasher ----------
const fwStatusEl = document.getElementById('fw-status');
const fwCheckBtn = document.getElementById('btn-fw-check');
const fwFlashBtn = document.getElementById('btn-fw-flash');
const fwProgressEl = document.getElementById('fw-progress');
const fwProgressFillEl = document.getElementById('fw-progress-fill');
const manualFlashAcc = document.getElementById('manual-flash-acc');

let latestReleaseInfo = null;
let fwCheckInFlight = false;
let fwFlashInFlight = false;

function setFwStatus(text, tone = '') {
  if (!fwStatusEl) return;
  fwStatusEl.textContent = text;
  fwStatusEl.classList.remove('is-ok', 'is-update', 'is-err');
  if (tone) fwStatusEl.classList.add(tone);
}

function parseMinorVersion(tag) {
  const m = String(tag || '').match(/v?0\.(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

function renderFwComparison() {
  if (!latestReleaseInfo) return;
  const latestTag = latestReleaseInfo.tag || 'latest';
  const latestMinor = parseMinorVersion(latestTag);
  if (hwFirmwareMinor !== null && latestMinor !== null) {
    if (hwFirmwareMinor >= latestMinor) {
      setFwStatus(`Device v0.${hwFirmwareMinor} is up to date (${latestTag}).`, 'is-ok');
    } else {
      setFwStatus(`Update available: device v0.${hwFirmwareMinor}, latest ${latestTag}.`, 'is-update');
    }
  } else if (hwFirmwareMinor !== null) {
    setFwStatus(`Device v0.${hwFirmwareMinor} connected. Latest: ${latestTag}.`, 'is-ok');
  } else {
    setFwStatus(`Latest firmware: ${latestTag} (ready to flash).`, 'is-ok');
  }
}

async function checkForFirmwareUpdate(manual = false) {
  if (fwCheckInFlight || fwFlashInFlight) return;
  fwCheckInFlight = true;
  if (fwCheckBtn) fwCheckBtn.disabled = true;
  if (manual) setFwStatus('Checking GitHub releases...');
  try {
    const resp = await fetch('https://api.github.com/repos/vincentltm/TouchBends/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    latestReleaseInfo = {
      tag: data.tag_name || 'latest',
      url: data.html_url || 'https://github.com/vincentltm/TouchBends/releases',
    };
    renderFwComparison();
  } catch {
    if (manual) {
      setFwStatus('Could not reach GitHub Releases. You can still flash the bundled build.', 'is-err');
    }
  } finally {
    fwCheckInFlight = false;
    if (fwCheckBtn) fwCheckBtn.disabled = false;
  }
}

if (fwCheckBtn) {
  fwCheckBtn.addEventListener('click', () => checkForFirmwareUpdate(true));
}

if (manualFlashAcc) {
  manualFlashAcc.addEventListener('toggle', () => {
    if (manualFlashAcc.open && !latestReleaseInfo) {
      checkForFirmwareUpdate(false);
    }
  });
}

if (fwFlashBtn) {
  if (!isWebUsbSupported()) {
    fwFlashBtn.title = 'WebUSB requires Chrome or Edge';
  }
  fwFlashBtn.addEventListener('click', async () => {
    if (fwFlashInFlight) return;
    if (!isWebUsbSupported()) {
      setFwStatus('Direct flashing needs Chrome or Edge. Download touchbends.bin below or use flash.daisy.audio.', 'is-err');
      return;
    }
    fwFlashInFlight = true;
    fwFlashBtn.disabled = true;
    if (fwCheckBtn) fwCheckBtn.disabled = true;
    if (fwProgressEl) fwProgressEl.hidden = false;
    if (fwProgressFillEl) fwProgressFillEl.style.width = '0%';
    setFwStatus('Downloading firmware image...');
    try {
      const resp = await fetch('./dist/touchbends.bin', { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`Could not load touchbends.bin (${resp.status})`);
      const binBuf = await resp.arrayBuffer();
      await flashDaisyInternalFlash(binBuf, (message, frac) => {
        const pct = Math.round(Math.max(0, Math.min(1, frac || 0)) * 100);
        if (fwProgressFillEl) {
          fwProgressFillEl.style.width = `${pct}%`;
        }
        if (message) setFwStatus(message, pct >= 100 ? 'is-ok' : '');
      });
      showToast('TOUCHBENDS FLASHED');
    } catch (err) {
      const msg = err && err.name === 'NotFoundError'
        ? 'No DFU device selected. Hold BOOT, tap RESET, release BOOT, then try again.'
        : (err && err.message ? err.message : 'Flashing failed.');
      setFwStatus(msg, 'is-err');
    } finally {
      fwFlashInFlight = false;
      fwFlashBtn.disabled = false;
      if (fwCheckBtn) fwCheckBtn.disabled = false;
    }
  });
}

engine.onHardwareState = (connected, portName) => {
  const changed = (connected !== hwConnected);
  const displayName = formatHwPortName(portName);
  hwConnected = connected;
  if (hwLiveBar) hwLiveBar.hidden = !connected;
  if (hwLiveLabel) {
    hwLiveLabel.textContent = `${displayName} · Live manual`;
  }
  if (changed && connected) {
    hwSyncGraceUntil = performance.now() + 900;
    lockedPads.clear();
    placedPads.clear();
    clearLatchCapture();
    renderVccLedFromKnob(knobs[7]);
    if (masterVol > 0.02) {
      hwAutoMuted = true;
      setMasterVolUI(0);
    }
    showToast(`${displayName.toUpperCase()} CONNECTED`);
    if (!latestReleaseInfo) checkForFirmwareUpdate(false);
  } else if (changed && !connected) {
    hwFirmwareMinor = null;
    hwLatchedLo = 0;
    hwLatchedHi = 0;
    midiPadPressures.fill(0);
    lockedPads.clear();
    pushPadsToEngine();
    if (hwAutoMuted) {
      hwAutoMuted = false;
      setMasterVolUI(lastNonZeroVol);
    }
  }
};

engine.onMidiMessage = (data, portName = '') => {
  const status = data[0] & 0xf0;
  const d1 = data[1];
  const d2 = data[2] || 0;
  const isTouch2Port = /daisy|touch|synthux/i.test(portName);

  // Control Change (0xB0)
  if (status === 0xB0) {
    // Hardware latched pad bitmask (CC 116 = P00..P05, CC 117 = P06..P11)
    if (d1 === 116 || d1 === 117) {
      seenTouch2Midi = true;
      if (d1 === 116) hwLatchedLo = d2 & 0x3f;
      else hwLatchedHi = d2 & 0x3f;
      applyHwLatchedMask();
      return true;
    }
    // Firmware minor version (CC 118, e.g. 10 -> v0.10)
    if (d1 === 118) {
      seenTouch2Midi = true;
      hwFirmwareMinor = d2;
      renderFwComparison();
      return true;
    }
    // Knobs & faders (S30..S37)
    if (d1 in MIDI_CC_TO_KNOB) {
      seenTouch2Midi = true;
      const idx = MIDI_CC_TO_KNOB[d1];
      const nextVal = d2 / 127;
      const moved = Math.abs(nextVal - knobs[idx]) > 0.02;
      setKnobValue(idx, nextVal);
      if (moved) {
        const el = document.querySelector(`[data-knob="${idx}"]`);
        flashHardwareInspect(`knob-${idx}`, el, KNOB_TO_SIG[idx]);
      }
      checkHardwareGuideProgress();
      return true;
    }
    // Continuous per-pad pressure (CC 30..41 -> P00..P11)
    if (d1 >= 30 && d1 <= 41) {
      seenTouch2Midi = true;
      const padId = d1 - 30;
      const prev = midiPadPressures[padId];
      const next = d2 / 127;
      midiPadPressures[padId] = next;
      if (padId === 10 && prev <= 0.02 && next > 0.05) {
        engine.triggerTapP10(Math.max(0.25, next));
      }
      pushPadsToEngine();
      checkHardwareGuideProgress();
      return true;
    }
    // Switch A (CC 80: Down=0 Rnd, Center=64 Saw, Up=127 Sin)
    if (d1 === 80) {
      seenTouch2Midi = true;
      const mode = d2 < 42 ? 2 : (d2 < 96 ? 1 : 0);
      if (mode !== oscMode) {
        setOscModeUI(mode);
        flashHardwareInspect('sw-a', document.getElementById('panel-toggle-a'));
      }
      return true;
    }
    // Switch B (CC 81: Down=0 Latch, Center=64 Live, Up=127 Freeze)
    if (d1 === 81) {
      seenTouch2Midi = true;
      const mode = d2 < 42 ? 'latch' : (d2 < 96 ? 'live' : 'freeze');
      if (mode !== playMode) {
        setPlayModeUI(mode);
        flashHardwareInspect('sw-b', document.getElementById('panel-toggle-b'));
        checkHardwareGuideProgress();
      }
      return true;
    }
    return false;
  }

  // Polyphonic Aftertouch (0xA0) -> per-pad continuous pressure
  if (status === 0xA0 && d1 in MIDI_NOTE_TO_PAD) {
    seenTouch2Midi = true;
    const padId = MIDI_NOTE_TO_PAD[d1];
    midiPadPressures[padId] = d2 / 127;
    pushPadsToEngine();
    return true;
  }

  // Note On / Off from a Touch 2 controller port -> pad strikes (instead of melodic synth pitch)
  if ((isTouch2Port || seenTouch2Midi) && (status === 0x90 || status === 0x80) && d1 in MIDI_NOTE_TO_PAD) {
    const padId = MIDI_NOTE_TO_PAD[d1];
    if (status === 0x90 && d2 > 0) {
      const vel = Math.max(0.2, d2 / 127);
      if (midiPadPressures[padId] < 0.05) midiPadPressures[padId] = vel;
      if (padId === 10) engine.triggerTapP10(vel);
    } else {
      midiPadPressures[padId] = 0;
    }
    pushPadsToEngine();
    return true;
  }

  return false;
};

// Initialize Web MIDI immediately so a plugged-in Touch 2 syncs on load
engine.initWebMidi();

// Register PWA service worker (HTTPS / localhost) for Add-to-Home-Screen & offline playback
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Initial trace SVG size
requestAnimationFrame(() => renderTraces());
