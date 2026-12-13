// Pad metadata & dynamic bend patches derived directly from TouchBends/src/bends/table.h.

export const PADS = [
  { id: 0,  code: 'P00', name: 'MIX', desc: 'Dry / wet summing' },
  { id: 1,  code: 'P01', name: 'RST', desc: 'Memory reset bus' },
  { id: 2,  code: 'P02', name: 'CLK', desc: 'Delay clock & sample rate' },
  { id: 3,  code: 'P03', name: 'OSC', desc: 'Probe oscillator' },
  { id: 4,  code: 'P04', name: 'FLT', desc: 'Filter cutoff' },
  { id: 5,  code: 'P05', name: 'GND', desc: 'Ground (0V)' },
  { id: 6,  code: 'P06', name: 'DLY', desc: 'Delay read head' },
  { id: 7,  code: 'P07', name: 'VCC', desc: 'Power rail' },
  { id: 8,  code: 'P08', name: 'AMP', desc: 'Preamp drive' },
  { id: 9,  code: 'P09', name: 'FBK', desc: 'Feedback loop' },
  { id: 10, code: 'P10', name: 'IN',  desc: 'Live input tip (tap / rub)' },
  { id: 11, code: 'P11', name: 'OUT', desc: 'Output probe' },
];

export const PAIR_HINTS = {
  '3-8':  'osc -> preamp',
  '3-4':  'osc -> filter fm',
  '3-2':  'osc -> clock fm / chorus',
  '3-1':  'osc sync / rungler lock',
  '3-6':  'osc -> delay scrub',
  '3-0':  'osc -> mix trem / ring mod',
  '2-5':  'clock brake',
  '2-6':  'clock beat chop',
  '2-7':  'octave-up shimmer',
  '6-7':  'stereo cloud wash',
  '6-9':  'feedback micro-loop',
  '5-6':  'buffer address skip',
  '7-8':  'wavefold + drive',
  '8-6':  'preamp -> delay phase mod',
  '4-6':  'delay env -> filter',
  '11-2': 'output env -> clock sag',
  '10-11':'no-input feedback',
  '1-2':  'reverse delay',
  '1-5':  'flush memory',
  '5-7':  'power sag / crackle',
  '4-8':  'filter -> preamp loop',
};

export function describeBridge(a, b) {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const key = `${lo}-${hi}`;
  const label = `${PADS[a]?.name ?? a} — ${PADS[b]?.name ?? b}`;
  return PAIR_HINTS[key] ? `${label}  ·  ${PAIR_HINTS[key]}` : label;
}

export const RECIPES = [
  {
    name: 'KARPLUS / PLUCK',
    pads: [[2, 3, 0.90], [3, 8, 0.88]],
    note: 'OSC + CLK + AMP — tap IN (or press 3) to pluck.',
    source: 'off',
    knobs: { 0: 0.58, 1: 0.44, 2: 0.82, 3: 0.29, 4: 0.13, 5: 0.08, 6: 0.00, 7: 0.52 },
    oscMode: 2,
  },
  {
    name: 'SELF MOD (STARVED)',
    pads: [[3, 8, 0.90], [3, 4, 0.90], [2, 3, 0.90]],
    note: 'OSC + AMP + FLT + CLK — dying-battery self-modulating synth.',
    source: 'off',
    knobs: { 0: 0.72, 1: 0.28, 2: 0.74, 3: 0.12, 4: 0.19, 5: 0.58, 6: 0.34, 7: 0.18 },
    oscMode: 2,
  },
  {
    name: 'NO-INPUT FEEDBACK',
    pads: [[10, 11, 0.86]],
    note: 'IN + OUT — pure circuit resonance; sweep FLT & DLY.',
    source: 'off',
    knobs: { 0: 0.56, 1: 0.34, 2: 0.78, 3: 0.46, 4: 0.38, 5: 0.16, 6: 0.25, 7: 0.50 },
    oscMode: 0,
  },
  {
    name: 'AUDIO-RATE RING MOD',
    pads: [[0, 3, 0.90]],
    note: 'OSC + MIX — 48 kHz bipolar stereo ring mod on kalimba.',
    source: 'kalimba',
    knobs: { 0: 0.52, 1: 0.48, 2: 0.72, 3: 0.50, 4: 0.46, 5: 0.78, 6: 0.88, 7: 0.52 },
    oscMode: 0,
  },
  {
    name: 'OSC + FLT + MIX',
    pads: [[3, 4, 0.90], [0, 3, 0.90]],
    note: 'slow sine filter FM + stereo tremolo on synth.',
    source: 'synth',
    knobs: { 0: 0.54, 1: 0.28, 2: 0.65, 3: 0.46, 4: 0.50, 5: 0.82, 6: 0.08, 7: 0.50 },
    oscMode: 0,
  },
  {
    name: 'CLK + VCC (SHIMMER)',
    pads: [[2, 7, 0.72]],
    note: 'CLK + VCC for continuous octave-up shimmer on keys.',
    source: 'keys',
    knobs: { 0: 0.50, 1: 0.48, 2: 0.68, 3: 0.50, 4: 0.48, 5: 0.84, 6: 0.25, 7: 0.54 },
    oscMode: 0,
  },
  {
    name: 'REVERSE TAPE',
    pads: [[1, 2, 0.90]],
    note: 'CLK + RST — backwards delay wash on guitar.',
    source: 'guitar',
    knobs: { 0: 0.52, 1: 0.42, 2: 0.72, 3: 0.46, 4: 0.58, 5: 0.80, 6: 0.20, 7: 0.46 },
    oscMode: 0,
  },
  {
    name: 'CLK + DLY + GND',
    pads: [[2, 6, 0.88], [6, 5, 0.88]],
    note: 'beat chop + buffer address skip on drums + bass.',
    source: 'drums+bass',
    knobs: { 0: 0.56, 1: 0.50, 2: 0.68, 3: 0.44, 4: 0.44, 5: 0.82, 6: 0.30, 7: 0.50 },
    oscMode: 1,
  },
  {
    name: 'OUT + CLK (PUMP)',
    pads: [[11, 2, 0.88], [8, 6, 0.88]],
    note: 'output envelope pulls clock down on every drum + bass hit.',
    source: 'drums+bass',
    knobs: { 0: 0.58, 1: 0.48, 2: 0.72, 3: 0.50, 4: 0.42, 5: 0.80, 6: 0.30, 7: 0.52 },
    oscMode: 0,
  },
  {
    name: 'VCC + AMP / DLY + FBK',
    pads: [[7, 8, 0.88], [6, 9, 0.88]],
    note: 'wavefolder drive + feedback micro-loops on bass + kalimba.',
    source: 'bass+kalimba',
    knobs: { 0: 0.66, 1: 0.44, 2: 0.65, 3: 0.42, 4: 0.36, 5: 0.16, 6: 0.30, 7: 0.58 },
    oscMode: 1,
  },
  {
    name: 'DYING BATTERY',
    pads: [[4, 6, 0.72]],
    note: 'low-voltage sag + random self-bends on shortwave voice.',
    source: 'voice',
    knobs: { 0: 0.60, 1: 0.42, 2: 0.76, 3: 0.44, 4: 0.54, 5: 0.82, 6: 0.28, 7: 0.14 },
    oscMode: 2,
  },
  {
    name: '18V OVERVOLT',
    pads: [[2, 6, 0.76]],
    note: 'high-voltage distortion, static pops & random self-bends.',
    source: 'drums+synth',
    knobs: { 0: 0.60, 1: 0.50, 2: 0.70, 3: 0.50, 4: 0.44, 5: 0.80, 6: 0.42, 7: 0.93 },
    oscMode: 1,
  },
];
