#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="$SCRIPT_DIR/web/dist"

if [ -d "$SCRIPT_DIR/deps/TouchBends/src" ]; then
  TB_SRC="$SCRIPT_DIR/deps/TouchBends/src"
elif [ -d "$ROOT_DIR/TouchBends/src" ]; then
  TB_SRC="$ROOT_DIR/TouchBends/src"
else
  echo "Error: TouchBends/src not found. Run: git submodule update --init --recursive" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

echo "Compiling TouchBends DSP ($TB_SRC) to standalone WebAssembly..."

em++ "$SCRIPT_DIR/wasm/touchbends_wasm.cpp" \
  -I"$SCRIPT_DIR/wasm/shims" \
  -I"$TB_SRC" \
  -std=c++17 \
  -O3 \
  -ffast-math \
  -fno-math-errno \
  -fno-exceptions \
  -fno-rtti \
  -sSTANDALONE_WASM=1 \
  -sINITIAL_MEMORY=33554432 \
  -sMAXIMUM_MEMORY=33554432 \
  -sALLOW_MEMORY_GROWTH=0 \
  -sEXPORTED_FUNCTIONS='["_tb_init","_tb_in_l","_tb_in_r","_tb_out_l","_tb_out_r","_tb_telemetry","_tb_process_64","_tb_set_knob","_tb_set_osc_mode","_tb_set_play_mode","_tb_set_pad","_tb_trigger_tap_p10","_tb_set_rub_p10","_tb_set_midi","_tb_reset_delay"]' \
  --no-entry \
  -o "$OUT_DIR/touchbends_dsp.wasm"

ls -lh "$OUT_DIR/touchbends_dsp.wasm"
echo "Done!"
