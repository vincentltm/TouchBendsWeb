#include "daisysp.h"

#include "surface/frame.h"
#include "circuit/circuit.h"
#include "graph/signal_graph.h"
#include "tuning/tuning.h"

#include <cmath>
#include <cstdint>
#include <algorithm>

using namespace bends;

namespace {

// 2^20 stereo frames (~21.85s @ 48 kHz = 8 MB)
alignas(16) Stereo g_delay_buffer[tuning::kDelayFrames];

// 64-sample internal IO scratch buffers
alignas(16) float g_in_l[64];
alignas(16) float g_in_r[64];
alignas(16) float g_out_l[64];
alignas(16) float g_out_r[64];

// Telemetry buffer exported to JS (float32 array)
// [0]  vcc
// [1]  cap_v
// [2]  starve
// [3]  led_brightness
// [4]  clk_beat (0 or 1)
// [5]  audio_env
// [6]  out_peak
// [7]  num_active_bridges
// [8..23] up to 8 bridges: (a, b) pairs? Let's pack (a, b, g) = 3 floats * 8 = 24 floats -> indices [8..31]
// [32..43] effective pad pressures / node voltages? Let's put 12 node voltages [32..43]
constexpr size_t kTelemetryFloats = 48;
float g_telemetry[kTelemetryFloats];

struct WebInstrument {
    Circuit     circuit;
    SignalGraph graph;
    BlockState  block_state;
    ControlFrame frame;

    float    sample_rate{48000.0f};
    bool     prev_flush{false};
    float    led_brightness{0.0f};
    uint32_t led_flicker_rng{0x471A9B25u};
    bool     initialized{false};

    void Init(float sr) {
        sample_rate = sr;
        for (size_t i = 0; i < tuning::kDelayFrames; ++i) {
            g_delay_buffer[i] = Stereo(0.0f, 0.0f);
        }
        circuit.Init(sr);
        graph.Init(sr, g_delay_buffer);
        // Complete initial clear synchronously so there is no startup delay
        graph.ServiceIncrementalClear(tuning::kDelayFrames);
        frame = ControlFrame{};
        prev_flush = false;
        led_brightness = 0.0f;
        led_flicker_rng = 0x471A9B25u;
        initialized = true;
    }

    void UpdateLed() {
        float vcc = block_state.vcc;
        float cap_v = circuit.GetRail().CapVoltage();
        float starve = block_state.starve;
        float overvolt = block_state.overvolt;

        if (vcc < 0.015f) {
            led_brightness = 0.0f;
            return;
        }
        // 0..48% across starve->9V nominal, then surges 48%->100% in overvoltage
        float target_b = 0.015f + 0.465f * (vcc * vcc) + 0.52f * overvolt;
        if (vcc < 0.08f) {
            float fade = (vcc - 0.015f) * (1.0f / (0.08f - 0.015f));
            target_b *= (fade * fade);
        }
        float touch_load = circuit.GetContacts().TotalCurrentLoad();
        float load_dip = std::min(0.25f, touch_load * (0.05f + starve * 0.15f));
        target_b *= (1.0f - load_dip);

        // Overvoltage thermal shimmer above 12V
        if (overvolt > 0.30f) {
            led_flicker_rng = led_flicker_rng * 1664525u + 1013904223u;
            uint32_t ov_r = (led_flicker_rng >> 24) & 0xFFu;
            float ov_excess = (overvolt - 0.30f) * (1.0f / 0.70f);
            if (ov_r < static_cast<uint32_t>(18.0f + 46.0f * ov_excess)) {
                target_b *= (0.72f - 0.28f * ov_excess);
            }
        }

        if (graph.ClkBeat()) {
            target_b = std::min(1.0f, target_b + 0.16f * vcc);
        }
        if (cap_v < 0.22f && cap_v > 0.02f) {
            led_flicker_rng = led_flicker_rng * 1664525u + 1013904223u;
            if ((led_flicker_rng >> 28) < 5) target_b *= 0.25f;
        }
        // Parasitic crosstalk flicker: mirrors hardware LED feedback when voltage-extreme crosstalk fires
        float xtalk_act = circuit.GetContacts().CrosstalkActivity();
        if (xtalk_act > 0.02f) {
            led_flicker_rng = led_flicker_rng * 1664525u + 1013904223u;
            uint32_t r = (led_flicker_rng >> 24) & 0xFFu;
            if (overvolt > 0.35f) {
                target_b = (r < 95u) ? 0.18f : 1.0f;
            } else {
                target_b = (r < 115u) ? (target_b * 0.15f) : std::min(1.0f, target_b * (1.25f + xtalk_act * 0.9f));
            }
        }
        led_brightness += 0.22f * (target_b - led_brightness);
    }

    void Process64() {
        if (!initialized) return;

        bool flush_req = circuit.FlushRequested();
        if (flush_req && !prev_flush) {
            graph.Reset();
        }
        prev_flush = flush_req;
        graph.ServiceIncrementalClear();

        circuit.Update(frame, graph.AudioEnvelope(), block_state,
                       graph.ClkBeat(), graph.ClkRate(),
                       graph.OscBaseFreq(), graph.OscPhase(), graph.OscRndStep());

        graph.PrepareBlock(block_state, circuit.Amounts(), frame);
        graph.Render(g_in_l, g_in_r, g_out_l, g_out_r, 64,
                     block_state, circuit.Amounts(), circuit.Matrix(),
                     frame, circuit.GetRail(), 0);

        UpdateLed();

        // Smooth rub decay (~160ms at 750 Hz block rate so 60 Hz mouse/touch rub stays continuous)
        frame.rub_speed_p10 *= 0.992f;
        if (frame.rub_speed_p10 < 0.001f) frame.rub_speed_p10 = 0.0f;

        // Compute block peak and update telemetry
        float peak = 0.0f;
        for (size_t i = 0; i < 64; ++i) {
            float al = std::fabs(g_out_l[i]);
            float ar = std::fabs(g_out_r[i]);
            if (al > peak) peak = al;
            if (ar > peak) peak = ar;
        }

        g_telemetry[0] = block_state.vcc;
        g_telemetry[1] = circuit.GetRail().CapVoltage();
        g_telemetry[2] = block_state.starve;
        g_telemetry[3] = led_brightness;
        g_telemetry[4] = graph.ClkBeat() ? 1.0f : 0.0f;
        g_telemetry[5] = graph.AudioEnvelope();
        g_telemetry[6] = peak;

        const auto& contacts = circuit.GetContacts();
        size_t nb = std::min<size_t>(contacts.NumActiveBridges(), 8);
        g_telemetry[7] = static_cast<float>(nb);
        const ActiveBridge* bridges = contacts.ActiveBridges();
        for (size_t i = 0; i < 8; ++i) {
            if (i < nb) {
                const ActiveBridge& b = bridges[i];
                g_telemetry[8 + i * 3 + 0] = static_cast<float>(b.a);
                g_telemetry[8 + i * 3 + 1] = static_cast<float>(b.b);
                g_telemetry[8 + i * 3 + 2] = b.g;
            } else {
                g_telemetry[8 + i * 3 + 0] = -1.0f;
                g_telemetry[8 + i * 3 + 1] = -1.0f;
                g_telemetry[8 + i * 3 + 2] = 0.0f;
            }
        }
        for (size_t n = 0; n < kPhysicalNodes; ++n) {
            g_telemetry[32 + n] = contacts.Pressure(n);
        }
    }
};

WebInstrument g_inst;

} // namespace

extern "C" {

void tb_init(float sample_rate) {
    g_inst.Init(sample_rate);
}

float* tb_in_l() { return g_in_l; }
float* tb_in_r() { return g_in_r; }
float* tb_out_l() { return g_out_l; }
float* tb_out_r() { return g_out_r; }
float* tb_telemetry() { return g_telemetry; }

void tb_process_64() {
    g_inst.Process64();
}

void tb_set_knob(int idx, float val) {
    val = daisysp::fclamp(val, 0.0f, 1.0f);
    switch (idx) {
        case 0: g_inst.frame.s30_amp = val; break;
        case 1: g_inst.frame.s31_flt = val; break;
        case 2: g_inst.frame.s32_mix = val; break;
        case 3: g_inst.frame.s33_clk = val; break;
        case 4: g_inst.frame.s34_dly = val; break;
        case 5: g_inst.frame.s35_fbk = val; break;
        case 6: g_inst.frame.s36_osc = val; break;
        case 7: g_inst.frame.s37_vcc = val; break;
        default: break;
    }
    g_inst.frame.frame_index++;
}

void tb_set_osc_mode(int mode) {
    g_inst.frame.osc_mode = static_cast<uint8_t>(std::clamp(mode, 0, 2));
    g_inst.frame.frame_index++;
}

void tb_set_play_mode(int frozen, int latched) {
    g_inst.frame.is_frozen = (frozen != 0);
    g_inst.frame.is_latched = (latched != 0);
    g_inst.frame.frame_index++;
}

void tb_set_pad(int pad, float pressure, float proximity) {
    if (pad < 0 || pad >= 12) return;
    g_inst.frame.pressures[pad] = daisysp::fclamp(pressure, 0.0f, 1.0f);
    g_inst.frame.proximities[pad] = daisysp::fclamp(proximity, 0.0f, 1.0f);
    g_inst.frame.frame_index++;
}

void tb_trigger_tap_p10(float velocity) {
    g_inst.frame.tap_count_p10++;
    g_inst.frame.tap_vel_p10 = daisysp::fclamp(velocity, 0.05f, 1.0f);
    g_inst.frame.frame_index++;
}

void tb_set_rub_p10(float speed) {
    g_inst.frame.rub_speed_p10 = daisysp::fclamp(speed, 0.0f, 1.0f);
    g_inst.frame.frame_index++;
}

void tb_set_midi(float freq_hz, float gate, float velocity, int trigger_inc, int legato) {
    g_inst.frame.midi_osc_freq = freq_hz;
    g_inst.frame.midi_gate = gate;
    g_inst.frame.midi_velocity = velocity;
    if (trigger_inc) g_inst.frame.midi_trigger_cnt++;
    g_inst.frame.midi_legato = (legato != 0);
    g_inst.frame.frame_index++;
}

void tb_reset_delay() {
    g_inst.graph.Reset();
}

} // extern "C"
