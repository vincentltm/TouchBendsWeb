#!/usr/bin/env python3
"""
Renders 3 studio-clean, zero-noise, sample-accurate seamless WAV loops (48 kHz, 16-bit stereo)
with wrap-around tails so AudioBufferSourceNode.loop = true has ZERO loop-boundary click.
"""
import os, wave
import numpy as np

SR = 48000
BPM = 108.0
BEAT = 60.0 / BPM
OUT_DIR = "TouchBendsWeb/web/assets/loops"
os.makedirs(OUT_DIR, exist_ok=True)

rng = np.random.default_rng(42)

def save_wav(path, stereo):
    # Peak normalize to -2.5 dBFS (~0.75) for clean headroom into TouchBends preamp
    peak = np.max(np.abs(stereo)) + 1e-9
    stereo = np.clip(stereo * (0.72 / peak), -0.99, 0.99)
    interleaved = np.empty(stereo.shape[1] * 2, dtype=np.int16)
    interleaved[0::2] = np.round(stereo[0] * 32767.0).astype(np.int16)
    interleaved[1::2] = np.round(stereo[1] * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(interleaved.tobytes())
    print(f"Wrote {path} ({os.path.getsize(path)//1024} KB, {stereo.shape[1]/SR:.3f}s)")

def add_wrapped(buf, start_idx, sig_l, sig_r=None):
    """Adds a mono or stereo event into a circular loop buffer (wraps tails seamlessly)."""
    if sig_r is None:
        sig_r = sig_l
    N = buf.shape[1]
    L = len(sig_l)
    idx = (start_idx + np.arange(L)) % N
    np.add.at(buf[0], idx, sig_l)
    np.add.at(buf[1], idx, sig_r)

def one_pole_lp(x, cutoff_hz):
    a = 1.0 - np.exp(-2.0 * np.pi * cutoff_hz / SR)
    y = np.empty_like(x)
    s = 0.0
    for i in range(len(x)):
        s += a * (x[i] - s)
        y[i] = s
    return y

def one_pole_hp(x, cutoff_hz):
    return x - one_pole_lp(x, cutoff_hz)

def biquad_lp(x, fc_arr, q=0.707):
    """Time-varying 2-pole lowpass filter."""
    y = np.empty_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        w0 = 2.0 * np.pi * fc_arr[i] / SR
        cw = np.cos(w0)
        alpha = np.sin(w0) / (2.0 * q)
        b0 = (1.0 - cw) * 0.5
        b1 = 1.0 - cw
        b2 = b0
        a0 = 1.0 + alpha
        a1 = -2.0 * cw
        a2 = 1.0 - alpha
        inv_a0 = 1.0 / a0
        xi = x[i]
        yi = (b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) * inv_a0
        x2, x1 = x1, xi
        y2, y1 = y1, yi
        y[i] = yi
    return y

# ---------------- 1. DRUMS (2 bars @ 108 BPM = 4.444s) ----------------
def build_drums():
    bars = 2
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    step = (BEAT / 4.0) * SR

    def make_kick(amp=1.0):
        t = np.arange(int(0.32 * SR)) / SR
        # Smooth pitch drop 135 Hz -> 46 Hz
        freq = 46.0 + 92.0 * np.exp(-t * 36.0)
        phase = 2.0 * np.pi * np.cumsum(freq) / SR
        body = np.sin(phase) * np.exp(-t * 9.5)
        click = one_pole_lp(rng.standard_normal(len(t)), 2400) * np.exp(-t * 180.0) * 0.35
        k = np.tanh((body + click) * 1.4) * amp
        return k

    def make_snare(amp=0.8, ghost=False):
        dur = 0.16 if ghost else 0.24
        t = np.arange(int(dur * SR)) / SR
        tone = np.sin(2.0 * np.pi * (185.0 * np.exp(-t * 14.0) + 125.0) * t) * np.exp(-t * 24.0) * 0.55
        noise = rng.standard_normal(len(t))
        noise = one_pole_hp(one_pole_lp(noise, 5500), 900) * np.exp(-t * (28.0 if ghost else 15.0))
        s = np.tanh((tone + noise * 0.85) * 1.25) * amp
        return s

    def make_hat(amp=0.25, open_hat=False):
        dur = 0.18 if open_hat else 0.055
        t = np.arange(int(dur * SR)) / SR
        # Metallic 6-oscillator FM-like hihat + filtered noise
        ratios = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0]
        metal = sum(np.sign(np.sin(2.0 * np.pi * f * 6.0 * t)) for f in ratios) / len(ratios)
        n = rng.standard_normal(len(t)) * 0.65 + metal * 0.35
        h = one_pole_hp(one_pole_lp(n, 12500), 5800) * np.exp(-t * (16.0 if open_hat else 65.0)) * amp
        return h

    # 32 steps (2 bars) with subtle 16th-note swing
    kick_steps  = {0: 1.0, 6: 0.72, 10: 0.92, 16: 1.0, 22: 0.78, 25: 0.58, 26: 0.88}
    snare_steps = {4: 0.88, 12: 0.92, 20: 0.88, 28: 0.94}
    ghost_steps = {7: 0.24, 15: 0.30, 23: 0.22, 31: 0.32}
    open_hats   = {14, 30}

    for s in range(32):
        swing = 0.14 * step if (s % 2 == 1) else 0.0
        pos = int(round(s * step + swing))
        if s in kick_steps:
            k = make_kick(kick_steps[s])
            add_wrapped(buf, pos, k, k)
        if s in snare_steps:
            sn = make_snare(snare_steps[s], ghost=False)
            add_wrapped(buf, pos, sn * 0.98, sn * 1.02)
        if s in ghost_steps:
            sn = make_snare(ghost_steps[s], ghost=True)
            add_wrapped(buf, pos, sn * 1.04, sn * 0.96)
        if s % 2 == 0 or s in (3, 11, 19, 27):
            is_open = s in open_hats
            ha = 0.30 if (s % 4 == 0) else (0.26 if is_open else 0.18)
            h = make_hat(ha, open_hat=is_open)
            pan = 0.45 if (s % 4 == 0) else 0.55
            add_wrapped(buf, pos, h * (1.0 - pan + 0.5), h * (pan + 0.5))

    # Gentle bus glue saturation
    buf = np.tanh(buf * 1.15)
    save_wav(os.path.join(OUT_DIR, "drums.wav"), buf)

# ---------------- 2. SYNTH (4 bars @ 108 BPM = 8.889s) ----------------
def build_synth():
    bars = 4
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    bar_len = int(round(4 * BEAT * SR))

    # Warm lush minor-9 / major-9 progression (Am9 -> Fmaj9 -> Dm9 -> Em7)
    chords = [
        [110.0, 220.0, 261.63, 329.63, 392.00, 493.88],
        [ 87.31, 174.61, 220.00, 261.63, 329.63, 392.00],
        [ 73.42, 146.83, 220.00, 261.63, 329.63, 349.23],
        [ 82.41, 164.81, 196.00, 246.94, 293.66, 392.00],
    ]

    note_dur = int(round(4.6 * BEAT * SR))
    t = np.arange(note_dur) / SR
    env = np.minimum(1.0, t / 0.08) * np.exp(-np.maximum(0.0, t - 3.2 * BEAT) * 3.2)

    for b_idx, notes in enumerate(chords):
        chord_l = np.zeros(note_dur, dtype=np.float64)
        chord_r = np.zeros(note_dur, dtype=np.float64)
        for v_idx, f0 in enumerate(notes):
            # 2 slightly detuned warm sawtooth oscillators per voice (bandlimited via 12 harmonics)
            for det, pan in ((-0.0032, 0.35), (0.0032, 0.65)):
                f = f0 * (1.0 + det)
                osc = np.zeros(note_dur, dtype=np.float64)
                max_h = min(14, int(11000 / f))
                for h in range(1, max_h + 1):
                    osc += ((-1) ** (h + 1)) * np.sin(2.0 * np.pi * f * h * t + v_idx * 0.7) / h
                gain = 0.24 if v_idx == 0 else 0.16
                chord_l += osc * gain * (1.0 - pan)
                chord_r += osc * gain * pan

        # Smooth resonant filter sweep per bar
        fc = 520.0 + 1150.0 * np.exp(-t * 1.1) + 180.0 * np.sin(2.0 * np.pi * 0.45 * t)
        chord_l = biquad_lp(chord_l * env, fc, q=1.25)
        chord_r = biquad_lp(chord_r * env, fc, q=1.25)
        add_wrapped(buf, b_idx * bar_len, chord_l, chord_r)

    buf = np.tanh(buf * 1.1)
    save_wav(os.path.join(OUT_DIR, "synth.wav"), buf)

# ---------------- 3. KEYS (Rhodes EP, 4 bars @ 108 BPM = 8.889s) ----------------
def build_keys():
    bars = 4
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    beat_s = BEAT * SR

    def rhodes_note(freq, dur_s=1.8, vel=0.8):
        t = np.arange(int(dur_s * SR)) / SR
        # Classic Rhodes: pure warm fundamental + bell tine overtone + subtle bark
        attack = np.minimum(1.0, t / 0.005)
        fund = np.sin(2.0 * np.pi * freq * t) * np.exp(-t * 1.7)
        h2 = np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-t * 3.8) * 0.28 * vel
        tine = np.sin(2.0 * np.pi * freq * 7.0 * t) * np.exp(-t * 18.0) * 0.16 * vel
        sig = (fund + h2 + tine) * attack * vel
        return np.tanh(sig * 1.1)

    events = [
        # (beat_offset, notes_hz, vel, dur)
        (0.0,  [220.0, 261.63, 329.63, 392.0], 0.82, 2.1),
        (1.5,  [493.88],                        0.58, 1.2),
        (2.5,  [329.63, 392.0],                 0.64, 1.4),
        (4.0,  [174.61, 220.0, 261.63, 329.63], 0.80, 2.2),
        (6.0,  [392.0],                         0.60, 1.2),
        (7.0,  [329.63],                        0.56, 1.1),
        (8.0,  [146.83, 220.0, 261.63, 329.63], 0.82, 2.1),
        (10.0, [349.23, 440.0],                 0.62, 1.5),
        (12.0, [164.81, 196.0, 246.94, 293.66], 0.78, 2.2),
        (14.5, [392.0],                         0.55, 1.3),
        (15.25,[329.63],                        0.50, 1.1),
    ]

    for b_off, notes, vel, dur in events:
        pos = int(round(b_off * beat_s))
        for idx, f in enumerate(notes):
            sig = rhodes_note(f, dur, vel) * (0.36 if len(notes) > 1 else 0.45)
            pan = 0.38 + 0.24 * (idx / max(1, len(notes) - 1))
            add_wrapped(buf, pos, sig * (1.0 - pan + 0.5), sig * (pan + 0.5))

    # Gentle stereo Rhodes autopan / tremolo synced to loop (4 cycles across 4 bars = seamless!)
    t_all = np.arange(N) / SR
    lfo = np.sin(2.0 * np.pi * (4.0 / (N / SR)) * t_all)
    buf[0] *= (0.86 + 0.14 * lfo)
    buf[1] *= (0.86 - 0.14 * lfo)

    save_wav(os.path.join(OUT_DIR, "keys.wav"), buf)

# ---------------- 4. GUITAR (Fingerpicked Karplus-Strong, 4 bars @ 108 BPM = 8.889s) ----------------
def build_guitar():
    bars = 4
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    step = (BEAT / 2.0) * SR  # 8th notes

    def pluck_string(freq, dur_s=2.2, brightness=0.55, vel=0.8):
        L = int(dur_s * SR)
        delay_f = SR / freq
        d_int = int(delay_f)
        frac = delay_f - d_int
        # Warm plucked excitation (filtered burst, pick position comb)
        exc = rng.standard_normal(d_int + 4)
        exc = one_pole_lp(exc, 2200 + brightness * 3800)
        # Pick-position comb notch (simulates plucking ~1/5 from bridge)
        pick_d = max(2, d_int // 5)
        exc[pick_d:] -= 0.55 * exc[:-pick_d]
        exc -= np.mean(exc)

        ring = np.zeros(d_int + 4, dtype=np.float64)
        ring[:len(exc)] = exc * vel
        out = np.empty(L, dtype=np.float64)
        # Loss factor + 1-pole string damping
        damp = 0.25 + 0.30 * (1.0 - brightness)
        decay = 0.9968 if freq < 260 else 0.9955
        idx = 0
        prev_lp = 0.0
        n_ring = len(ring)
        for i in range(L):
            r0 = ring[idx]
            r1 = ring[(idx + 1) % n_ring]
            val = r0 * (1.0 - frac) + r1 * frac
            out[i] = val
            lp = (1.0 - damp) * val + damp * prev_lp
            prev_lp = lp
            ring[idx] = lp * decay
            idx = (idx + 1) % n_ring

        # Gentle fade-in (2ms) and warm body filter
        fade = min(96, L)
        out[:fade] *= np.linspace(0.0, 1.0, fade)
        out = one_pole_hp(one_pole_lp(out, 5200), 85)
        return out

    # Warm fingerpicked arpeggio in A minor (32 8th notes across 4 bars)
    # (8th_step, freq_hz, vel, brightness)
    arp = [
        # Bar 1: Am9
        (0, 110.00, 0.88, 0.48), (1, 164.81, 0.68, 0.52), (2, 220.00, 0.72, 0.58), (3, 261.63, 0.65, 0.60),
        (4, 329.63, 0.76, 0.66), (5, 261.63, 0.58, 0.54), (6, 246.94, 0.68, 0.60), (7, 220.00, 0.56, 0.50),
        # Bar 2: Fmaj7
        (8,  87.31, 0.88, 0.45), (9, 174.61, 0.66, 0.52), (10,220.00, 0.70, 0.56), (11,261.63, 0.64, 0.60),
        (12,329.63, 0.78, 0.66), (13,261.63, 0.56, 0.54), (14,220.00, 0.64, 0.56), (15,174.61, 0.54, 0.48),
        # Bar 3: Dm9
        (16,146.83, 0.86, 0.50), (17,220.00, 0.68, 0.56), (18,261.63, 0.72, 0.60), (19,329.63, 0.68, 0.64),
        (20,349.23, 0.76, 0.68), (21,329.63, 0.58, 0.58), (22,261.63, 0.64, 0.56), (23,220.00, 0.55, 0.50),
        # Bar 4: Em7
        (24, 82.41, 0.88, 0.44), (25,164.81, 0.66, 0.52), (26,196.00, 0.70, 0.56), (27,246.94, 0.66, 0.60),
        (28,293.66, 0.76, 0.64), (29,246.94, 0.58, 0.56), (30,196.00, 0.64, 0.54), (31,164.81, 0.52, 0.48),
    ]

    for s_idx, freq, vel, br in arp:
        pos = int(round(s_idx * step))
        sig = pluck_string(freq, 2.3, br, vel) * 0.52
        pan = 0.42 + 0.16 * (s_idx % 4) / 3.0
        add_wrapped(buf, pos, sig * (1.0 - pan + 0.5), sig * (pan + 0.5))

    buf = np.tanh(buf * 1.1)
    save_wav(os.path.join(OUT_DIR, "guitar.wav"), buf)

# ---------------- 5. BASS (Warm muted analog/upright bassline in A minor, 4 bars @ 108 BPM) ----------------
def build_bass():
    bars = 4
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    step = (BEAT / 4.0) * SR  # 16th notes

    def bass_note(freq, dur_s, vel=0.85, slide_from=None):
        L = int(round(dur_s * SR))
        t = np.arange(L) / SR
        if slide_from is not None:
            slide_env = np.exp(-t * 28.0)
            f_arr = freq + (slide_from - freq) * slide_env
            ph = np.cumsum(f_arr / SR)
        else:
            ph = freq * t
        # Warm analog sub + filtered saw + woody thumb attack
        tri = 2.0 * np.abs(2.0 * (ph % 1.0) - 1.0) - 1.0
        saw = 2.0 * (ph % 1.0) - 1.0
        raw = 0.65 * tri + 0.35 * saw
        # Plucky lowpass envelope (opens on attack, settles warm)
        bright = one_pole_lp(raw, 920.0)
        warm = one_pole_lp(raw, 240.0)
        filt_env = np.exp(-t * 9.5)
        sig = warm * (1.0 - 0.65 * filt_env) + bright * (0.65 * filt_env)
        # Subtle muted finger thump
        thump = one_pole_lp(rng.standard_normal(L), 360.0) * np.exp(-t * 75.0) * 0.18
        env = np.minimum(1.0, t / 0.004) * np.exp(-t * 2.1)
        fade = min(240, L // 4)
        if fade > 0:
            env[-fade:] *= np.linspace(1.0, 0.0, fade)
        sig = (sig + thump) * env * vel
        sig = one_pole_hp(sig, 38.0)
        return sig

    # Syncopated warm bassline matching Am9 -> Fmaj7 -> Dm9 -> Em7 (64 16th steps)
    notes = [
        # Bar 1: Am
        (0,  55.00, 0.72, 0.95, None),
        (6,  55.00, 0.42, 0.72, None),
        (10, 65.41, 0.45, 0.80, 55.00),
        (14, 73.42, 0.35, 0.75, None),
        # Bar 2: Fmaj7
        (16, 43.65, 0.80, 0.95, None),
        (22, 43.65, 0.40, 0.70, None),
        (26, 55.00, 0.48, 0.82, None),
        (30, 65.41, 0.34, 0.72, None),
        # Bar 3: Dm9
        (32, 73.42, 0.72, 0.92, None),
        (38, 73.42, 0.42, 0.70, None),
        (42, 65.41, 0.45, 0.78, 73.42),
        (46, 55.00, 0.38, 0.75, None),
        # Bar 4: Em7 -> turnaround
        (48, 41.20, 0.76, 0.95, None),
        (54, 49.00, 0.44, 0.76, None),
        (58, 61.74, 0.46, 0.82, None),
        (62, 49.00, 0.32, 0.72, None),
    ]
    for st, freq, dur_s, vel, sl in notes:
        pos = int(round(st * step))
        sig = bass_note(freq, dur_s, vel, sl) * 0.68
        # Centered sub with tiny warm stereo bloom on upper harmonics
        hi = one_pole_hp(sig, 180.0)
        lo = sig - hi
        add_wrapped(buf, pos, lo + hi * 1.03, lo + np.roll(hi, 9) * 0.97)

    buf = np.tanh(buf * 1.25)
    save_wav(os.path.join(OUT_DIR, "bass.wav"), buf)

# ---------------- 6. KALIMBA (Sparse wooden/metallic thumb-piano tines in A minor, 4 bars @ 108 BPM) ----------------
def build_kalimba():
    bars = 4
    N = int(round(bars * 4 * BEAT * SR))
    buf = np.zeros((2, N), dtype=np.float64)
    step = (BEAT / 2.0) * SR  # 8th notes

    def tine(freq, vel=0.85):
        dur_s = 2.4
        L = int(round(dur_s * SR))
        t = np.arange(L) / SR
        # Fundamental tine resonance + characteristic inharmonic metal tine overtones (2.82x, 5.4x)
        f1 = np.sin(2.0 * np.pi * freq * t) * np.exp(-t * 2.2)
        f2 = np.sin(2.0 * np.pi * freq * 2.82 * t) * np.exp(-t * 14.0) * 0.28
        f3 = np.sin(2.0 * np.pi * freq * 5.42 * t) * np.exp(-t * 34.0) * 0.12
        # Soft wooden resonator box knock + thumbnail click
        knock = one_pole_lp(one_pole_hp(rng.standard_normal(L), 220.0), 1100.0) * np.exp(-t * 55.0) * 0.30
        click = one_pole_hp(one_pole_lp(rng.standard_normal(L), 4800.0), 1800.0) * np.exp(-t * 140.0) * 0.14
        env = np.minimum(1.0, t / 0.0018)
        sig = (f1 + f2 + f3 + knock + click) * env * vel
        sig = one_pole_hp(one_pole_lp(sig, 6200.0), 90.0)
        return sig

    # Sparse, breathable A-minor pentatonic kalimba motif (plenty of air for echoes/shimmer/reverse)
    hits = [
        (0,  440.00, 0.90, 0.38),  # A4
        (3,  523.25, 0.74, 0.62),  # C5
        (6,  659.25, 0.80, 0.45),  # E5
        (10, 587.33, 0.68, 0.58),  # D5
        (14, 329.63, 0.82, 0.42),  # E4
        (16, 349.23, 0.88, 0.55),  # F4
        (19, 523.25, 0.72, 0.36),  # C5
        (22, 783.99, 0.76, 0.66),  # G5
        (27, 659.25, 0.70, 0.48),  # E5
        (30, 523.25, 0.64, 0.54),  # C5
    ]
    for s_idx, freq, vel, pan in hits:
        pos = int(round(s_idx * step))
        sig = tine(freq, vel) * 0.56
        add_wrapped(buf, pos, sig * (1.0 - pan * 0.55), sig * (0.45 + pan * 0.55))

    buf = np.tanh(buf * 1.05)
    save_wav(os.path.join(OUT_DIR, "kalimba.wav"), buf)

if __name__ == "__main__":
    build_drums()
    build_synth()
    build_keys()
    build_guitar()
    build_bass()
    build_kalimba()
