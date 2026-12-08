# TouchBends Web

Standalone WebAssembly + Web Audio port of **TouchBends**, compiling the unmodified C++ DSP from the [`deps/TouchBends`](https://github.com/vincentltm/TouchBends) submodule in the browser across desktop and mobile.

## Clone & Sync

```bash
git clone --recursive https://github.com/vincentltm/TouchBendsWeb.git
```

Pull the latest upstream `TouchBends` changes and rebuild `web/dist/touchbends_dsp.wasm`:
```bash
git submodule update --remote deps/TouchBends
./build_wasm.sh
```

Push to `main` (or run the daily/manual **Build WASM & Deploy Pages** workflow) to compile WASM from `deps/TouchBends` and deploy `web/` to GitHub Pages automatically.

## Run Locally

### HTTP (Desktop / `localhost`)
```bash
python3 -m http.server 8091 --directory web
```
Open `http://localhost:8091`.

### HTTPS (Mobile / LAN Mic + AudioWorklet)
```bash
python3 serve_https.py
```
Serves `./web` over HTTPS on port `8443` (auto-generating a local self-signed certificate in `.certs/` if `openssl` is installed).

## Rebuild Assets

### WASM DSP (`web/dist/touchbends_dsp.wasm`)
Requires Emscripten (`em++`):
```bash
./build_wasm.sh
```

### Organic Pad Field (`web/assets/pad_field.svg`)
Extracts the hand-drawn symbols from `../TouchBends/manual/touchbends_faceplate.svg` and generates the curved 10-pad copper tessellation:
```bash
python3 build_pads_svg.py
```

### Built-in Audio Loops (`web/assets/loops/*.wav`)
Generates seamless 48 kHz stereo WAV loops (`drums`, `synth`, `keys`, `guitar`, `voice`):
```bash
python3 build_loops.py
```

## Controls & Interaction

- **Pads (`MIX`, `RST`, `CLK`, `OSC`, `FLT`, `GND`, `DLY`, `VCC`, `AMP`, `FBK`, `IN`, `OUT`):**
  - **Desktop:** Click toggles a pad on/off; hold and drag sweeps multiple pads live (latching with Shift or Latch mode); two-finger scroll adjusts pad pressure (`IN` pad rubs the contact mic).
  - **Mobile:** Quick tap toggles on/off; hold or drag bridges pads live across seams using touch contact area; multi-touch supported.
- **Knobs & Faders:** Drag vertically (`Shift` for fine control), two-finger scroll, or double-click rotary knobs to center.
- **IN / OUT Jacks:** Tap to pick audio source (`DRUMS`, `SYNTH`, `KEYS`, `GUITAR`, `VOICE`, `MIC`, or local `FILE`) or mute; drag vertically or scroll to adjust gain/volume.
- **Keyboard:** `34 / WER / ASDF / YXC` for pads (`Shift` toggles, `Space` freeze, `Esc` clears, `1`/`2` cycle switches); `G H J K L ; '` (`Y U O P [` sharps, `N`/`M` octave) sends MIDI notes.
- **Web MIDI:** Supports standard MIDI keyboards plus Touch 2 `03_usb_midi` firmware (`CC 14–19` knobs, `CC 1`/`21` faders, `CC 30–41` / Poly Aftertouch pads, `CC 80`/`81` switches, `CC 120` state sync).
- **Notebook & Export:** Save/recall bends in `localStorage`, share `#p=...` URLs, or export PNG bend cards and stereo WAV recordings.
