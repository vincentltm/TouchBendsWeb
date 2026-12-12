#!/usr/bin/env python3
"""
Builds the SVG symbol sprite + organic copper-etched Touch 2 pad_field.svg
using our new unified Option 4 icons and custom license-free hand-lettered
vector alphabet (while keeping Vincent's authentic TOUCH BENDS logo symbols
for the manual drawer).
"""
import xml.etree.ElementTree as ET
from pathlib import Path
import re, math, copy

SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)

BASE = Path(__file__).resolve().parent
SUB_FP = BASE / "deps" / "TouchBends" / "manual" / "touchbends_faceplate.svg"
SIB_FP = BASE.parent / "TouchBends" / "manual" / "touchbends_faceplate.svg"
FACEPLATE_PATH = SUB_FP if SUB_FP.exists() else SIB_FP

# =========================================================================
# 1. EXTRACT AUTHENTIC HAND-DRAWN LOGO SYMBOLS (TOUCH & BENDS) FOR MANUAL
# =========================================================================
tree = ET.parse(FACEPLATE_PATH)
root = tree.getroot()
page = root.find(f".//{{{SVG_NS}}}g[@id='Page-1']")
fmask = page.find(f"{{{SVG_NS}}}g[@id='F.Mask']")
fmask_children = list(fmask)

def parse_matrix(t):
    if not t: return (1,0,0,1,0,0)
    m = re.search(r"matrix\(([^)]+)\)", t)
    if m:
        return tuple(float(x) for x in re.split(r"[,\s]+", m.group(1).strip()))
    return (1,0,0,1,0,0)

def mul(m1, m2):
    a1,b1,c1,d1,e1,f1 = m1
    a2,b2,c2,d2,e2,f2 = m2
    return (a1*a2+c1*b2, b1*a2+d1*b2, a1*c2+c1*d2, b1*c2+d1*d2, a1*e2+c1*f2+e1, b1*e2+d1*f2+f1)

def apply(m, x, y):
    a,b,c,d,e,f = m
    return (a*x+c*y+e, b*x+d*y+f)

pmat = parse_matrix(page.attrib.get("transform", ""))

def bbox_of_elements(elems):
    xs, ys = [], []
    def rec(node, cur):
        m = mul(cur, parse_matrix(node.attrib.get("transform", "")))
        if node.tag.endswith("path") and "d" in node.attrib:
            if "rgb(245,205,100)" in node.attrib.get("style", ""):
                nums = [float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", node.attrib["d"])]
                for i in range(0, len(nums)-1, 2):
                    tx, ty = apply(m, nums[i], nums[i+1])
                    xs.append(tx); ys.append(ty)
        for ch in node:
            rec(ch, m)
    for el in elems:
        rec(el, pmat)
    return (min(xs), min(ys), max(xs), max(ys))

def recolor_gold_to_current(el):
    c = copy.deepcopy(el)
    for parent in list(c.iter()):
        for child in list(parent):
            if child.tag.endswith("path"):
                st = child.attrib.get("style", "")
                if "rgb(245,205,100)" not in st:
                    parent.remove(child)
    for node in c.iter():
        st = node.attrib.get("style", "")
        if "rgb(245,205,100)" in st:
            node.attrib["style"] = st.replace("rgb(245,205,100)", "currentColor")
    return c

symbols_svg = []
for name, elems in (("logo-touch", [fmask_children[18]]), ("logo-bends", [fmask_children[12]])):
    x0, y0, x1, y1 = bbox_of_elements(elems)
    pad = 4
    vx, vy, vw, vh = x0 - pad, y0 - pad, (x1 - x0) + pad * 2, (y1 - y0) + pad * 2
    inner = "".join(ET.tostring(recolor_gold_to_current(e), encoding="unicode") for e in elems)
    inner = inner.replace("ns0:", "").replace("xmlns:ns0=", "xmlns:x=")
    symbols_svg.append(
        f'<symbol id="{name}" viewBox="{vx:.1f} {vy:.1f} {vw:.1f} {vh:.1f}">'
        f'<g transform="matrix(4.166667,0,0,4.166667,0,0)">{inner}</g>'
        f'</symbol>'
    )

# =========================================================================
# 2. NEW UNIFIED OPTION 4 ICONS (stroke="currentColor", crisp vector paths)
# =========================================================================
def chevron_path(tip_x, tip_y, angle_deg, arm=2.2):
    rad = math.radians(angle_deg)
    a1 = rad + math.radians(145)
    a2 = rad - math.radians(145)
    x1, y1 = tip_x + arm * math.cos(a1), tip_y + arm * math.sin(a1)
    x2, y2 = tip_x + arm * math.cos(a2), tip_y + arm * math.sin(a2)
    return f'M {x1:.2f} {y1:.2f} L {tip_x:.2f} {tip_y:.2f} L {x2:.2f} {y2:.2f}'

def make_icon_symbol(sym_id, vb, inner_paths, sw=1.35):
    return (
        f'<symbol id="{sym_id}" viewBox="{vb}">'
        f'<g fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">'
        f'{inner_paths}'
        f'</g></symbol>'
    )

# Smooth horizontal exponential chirp for OSC pad icon
osc_pts = []
n_pts = 120
k = 1.85
denom = math.exp(k) - 1.0
for i in range(n_pts):
    t = i / (n_pts - 1)
    xx = 2.0 + t * 20.0
    phase = 2.0 * math.pi * 3.5 * (math.exp(k * t) - 1.0) / denom
    yy = 7.0 - math.sin(phase) * 4.2
    osc_pts.append(f"{'M' if i == 0 else 'L'} {xx:.2f} {yy:.2f}")
osc_d = " ".join(osc_pts)

# Feedback loop arc (rotated 90° left/CCW, clean circle without center dot + tangent chevron)
fbk_r = 4.5
fbk_sx = 8.0 + fbk_r * math.sin(math.radians(315))
fbk_sy = 8.0 - fbk_r * math.cos(math.radians(315))
fbk_ex = 8.0 + fbk_r * math.sin(math.radians(255))
fbk_ey = 8.0 - fbk_r * math.cos(math.radians(255))

ICON_SYMBOLS = [
    # FILTER: bipolar LP/HP crossover
    make_icon_symbol("ico-flt", "0 0 20 12",
        '<path d="M 2.5 3.0 Q 5.0 2.7 7.2 3.0 C 9.2 3.0, 10.8 6.6, 12.8 9.4"/>'
        '<path d="M 17.5 3.0 Q 15.0 3.3 12.8 3.0 C 10.8 3.0, 9.2 6.6, 7.2 9.4"/>', sw=1.35),
    # MIXER: 2->1 signal merge
    make_icon_symbol("ico-mix", "0 0 20 12",
        '<path d="M 2.2 2.6 Q 5.8 2.4 7.6 3.2 Q 9.6 4.6 10.8 6.0"/>'
        '<path d="M 2.2 9.4 Q 5.8 9.2 7.6 8.8 Q 9.6 7.4 10.8 6.0"/>'
        '<path d="M 10.8 6.0 Q 14.0 5.7 17.0 6.0"/>'
        f'<path d="{chevron_path(17.2, 6.0, 0, arm=2.2)}"/>', sw=1.35),
    # CLOCK: accelerating pulse train
    make_icon_symbol("ico-clk", "0 0 20 12",
        '<path d="M 2.3 9.2 L 2.3 2.8 Q 4.6 2.5 6.8 2.8 L 6.8 9.2 L 9.6 9.2 L 9.6 2.8 L 12.0 2.8 L 12.0 9.2 L 14.0 9.2 L 14.0 2.8 L 15.7 2.8 L 15.7 9.2 L 17.5 9.2"/>', sw=1.35),
    # DELAY: impulse <-> echo time gap
    make_icon_symbol("ico-dly", "0 0 20 12",
        '<path d="M 2.6 9.6 Q 2.3 6.0 2.6 2.2"/>'
        '<path d="M 17.4 9.6 Q 17.7 7.2 17.4 4.8"/>'
        '<path d="M 5.6 7.0 Q 10.0 6.6 14.4 7.0"/>'
        f'<path d="{chevron_path(5.4, 7.0, 180, arm=2.0)}"/>'
        f'<path d="{chevron_path(14.6, 7.0, 0, arm=2.0)}"/>', sw=1.35),
    # AMPLIFIER: clean Op-Amp triangle (no +/-)
    make_icon_symbol("ico-amp", "0 0 22 15",
        '<line x1="2.0" y1="5.3" x2="5.6" y2="5.3"/>'
        '<line x1="2.0" y1="9.7" x2="5.6" y2="9.7"/>'
        '<path d="M 5.6 1.9 Q 5.2 7.5 5.6 13.1 Q 11.5 10.5 17.2 7.5 Q 11.5 4.8 5.6 1.9 Z"/>'
        '<line x1="17.2" y1="7.5" x2="20.2" y2="7.5"/>', sw=1.35),
    # FEEDBACK (F2): unified parallel-to-crossed rails (CCW Dual Stereo / CW Ping-Pong)
    make_icon_symbol("ico-fbk", "0 0 22 12",
        '<path d="M 3.6 3.6 L 9.6 3.6 C 11.8 3.6, 12.6 8.4, 14.8 8.4 L 18.4 8.4"/>'
        '<path d="M 3.6 8.4 L 9.6 8.4 C 11.8 8.4, 12.6 3.6, 14.8 3.6 L 18.4 3.6"/>'
        f'<path d="{chevron_path(3.4, 3.6, 180, arm=1.7)}"/>'
        f'<path d="{chevron_path(3.4, 8.4, 180, arm=1.7)}"/>'
        f'<path d="{chevron_path(18.6, 3.6, 0, arm=1.7)}"/>'
        f'<path d="{chevron_path(18.6, 8.4, 0, arm=1.7)}"/>', sw=1.30),
    # GND: hand-inked ground symbol
    make_icon_symbol("ico-gnd", "0 0 16 15",
        '<path d="M 8.0 1.8 Q 8.2 4.8 8.0 7.4"/>'
        '<path d="M 2.4 7.4 Q 8.0 7.1 13.6 7.4"/>'
        '<path d="M 4.4 10.2 Q 8.0 10.0 11.6 10.2"/>'
        '<path d="M 6.4 13.0 Q 8.0 12.8 9.6 13.0"/>', sw=1.35),
    # OSC: silky exponential chirp (sleek weight matching custom lettering)
    make_icon_symbol("ico-osc", "0 0 24 14", f'<path d="{osc_d}"/>', sw=1.00),
    # VCC: crisp lightning bolt with bottom arrowhead (sleek weight matching custom lettering)
    make_icon_symbol("ico-vcc", "0 0 12 22",
        '<path d="M 8.2 2.0 L 3.0 10.2 L 7.6 10.2 L 4.6 18.2"/>'
        f'<path d="{chevron_path(4.5, 18.4, 112, arm=2.3)}"/>', sw=1.10),
    # IN: arrow entering open jack ring
    make_icon_symbol("ico-in", "0 0 16 12",
        '<line x1="1.8" y1="6.0" x2="8.8" y2="6.0"/>'
        f'<path d="{chevron_path(9.0, 6.0, 0, arm=2.1)}"/>'
        '<path d="M 10.0 2.6 A 3.5 3.5 0 1 1 10.0 9.4"/>', sw=1.25),
    # OUT: compact speaker cone + sound waves
    make_icon_symbol("ico-out", "0 0 16 12",
        '<polygon points="2.2,4.6 4.6,4.6 6.8,2.9 6.8,9.1 4.6,7.4 2.2,7.4"/>'
        '<path d="M 9.0 4.2 A 2.3 2.3 0 0 1 9.0 7.8"/>'
        '<path d="M 11.0 3.0 A 3.9 3.9 0 0 1 11.0 9.0"/>', sw=1.25),
    # Bottom switch legends (SW A & SW B)
    make_icon_symbol("ico-rnd", "0 0 18 12",
        '<path d="M 2.0 3.5 L 5.0 3.5 L 5.0 7.0 L 7.8 7.0 L 7.8 10.0 L 10.2 10.0 L 10.2 2.8 L 13.0 2.8 L 13.0 6.0 L 16.0 6.0"/>', sw=1.45),
    make_icon_symbol("ico-saw", "0 0 16 12",
        '<path d="M 2.5 9.8 L 7.5 2.2 L 7.5 9.8 L 12.5 2.2 L 12.5 9.8"/>', sw=1.45),
    make_icon_symbol("ico-sin", "0 0 16 12",
        '<path d="M 2.0 6.0 C 4.0 0.8, 6.0 0.8, 8.0 6.0 C 10.0 11.2, 12.0 11.2, 14.0 6.0"/>', sw=1.45),
    make_icon_symbol("ico-lock", "0 0 14 14",
        '<rect x="3.5" y="6.2" width="7.0" height="5.6" rx="1.0"/>'
        '<path d="M 5.0 6.2 L 5.0 4.2 A 2.0 2.0 0 0 1 9.0 4.2 L 9.0 6.2"/>', sw=1.35),
    make_icon_symbol("ico-dash", "0 0 12 10",
        '<line x1="2.5" y1="5.0" x2="9.5" y2="5.0"/>', sw=1.45),
    make_icon_symbol("ico-inf", "0 0 18 12",
        '<path d="M 9.0 6.0 C 7.0 2.2, 3.0 2.6, 3.0 6.0 C 3.0 9.4, 7.0 9.8, 9.0 6.0 C 11.0 2.2, 15.0 2.6, 15.0 6.0 C 15.0 9.4, 11.0 9.8, 9.0 6.0 Z"/>', sw=1.35),
]
symbols_svg.extend(ICON_SYMBOLS)

# =========================================================================
# 3. CUSTOM LICENSE-FREE HAND-LETTERED VECTOR ALPHABET FOR PAD LABELS
# =========================================================================
HAND_GLYPHS = {
    'A': (0.56, ['M 0.04 1.00 Q 0.14 0.50 0.28 0.01 Q 0.42 0.48 0.52 1.00', 'M 0.12 0.66 Q 0.28 0.63 0.44 0.65']),
    'B': (0.52, ['M 0.08 0.02 Q 0.06 0.52 0.08 1.00', 'M 0.08 0.03 C 0.38 0.00, 0.48 0.12, 0.46 0.26 C 0.44 0.40, 0.30 0.47, 0.08 0.48', 'M 0.08 0.48 C 0.40 0.46, 0.51 0.60, 0.48 0.78 C 0.45 0.95, 0.30 1.01, 0.08 0.99']),
    'C': (0.50, ['M 0.45 0.14 C 0.34 -0.02, 0.10 0.04, 0.06 0.48 C 0.03 0.88, 0.24 1.04, 0.46 0.89']),
    'D': (0.54, ['M 0.08 0.02 Q 0.06 0.50 0.08 1.00', 'M 0.08 0.03 C 0.38 0.00, 0.51 0.22, 0.50 0.50 C 0.49 0.80, 0.35 1.01, 0.08 0.99']),
    'E': (0.48, ['M 0.10 0.02 Q 0.08 0.50 0.10 1.00', 'M 0.10 0.03 Q 0.28 0.01 0.44 0.04', 'M 0.09 0.48 Q 0.24 0.46 0.38 0.48', 'M 0.10 0.99 Q 0.28 0.97 0.45 0.99']),
    'F': (0.46, ['M 0.10 0.02 Q 0.08 0.50 0.10 1.00', 'M 0.10 0.03 Q 0.28 0.01 0.43 0.04', 'M 0.09 0.49 Q 0.23 0.47 0.36 0.49']),
    'G': (0.54, ['M 0.47 0.15 C 0.36 -0.02, 0.10 0.04, 0.06 0.48 C 0.03 0.90, 0.26 1.04, 0.48 0.88 L 0.48 0.54 Q 0.38 0.53 0.28 0.54']),
    'H': (0.52, ['M 0.08 0.02 Q 0.06 0.50 0.08 1.00', 'M 0.45 0.02 Q 0.47 0.50 0.45 1.00', 'M 0.08 0.50 Q 0.26 0.47 0.45 0.50']),
    'I': (0.24, ['M 0.12 0.02 Q 0.10 0.50 0.12 1.00']),
    'K': (0.52, ['M 0.08 0.02 Q 0.06 0.50 0.08 1.00', 'M 0.46 0.03 Q 0.26 0.30 0.09 0.52', 'M 0.17 0.44 Q 0.34 0.72 0.48 1.00']),
    'L': (0.44, ['M 0.09 0.02 Q 0.07 0.54 0.09 0.99 Q 0.26 0.97 0.42 0.99']),
    'M': (0.64, ['M 0.06 1.00 Q 0.07 0.48 0.09 0.02 Q 0.20 0.36 0.32 0.58 Q 0.44 0.34 0.55 0.02 Q 0.57 0.50 0.58 1.00']),
    'N': (0.54, ['M 0.08 1.00 Q 0.07 0.50 0.08 0.02 Q 0.28 0.52 0.46 0.99 Q 0.47 0.50 0.46 0.02']),
    'O': (0.54, ['M 0.27 0.02 C 0.08 0.03, 0.04 0.28, 0.05 0.52 C 0.06 0.82, 0.14 1.00, 0.28 1.00 C 0.44 1.00, 0.50 0.76, 0.49 0.48 C 0.48 0.20, 0.41 0.02, 0.27 0.02']),
    'P': (0.50, ['M 0.08 1.00 Q 0.06 0.50 0.08 0.02', 'M 0.08 0.03 C 0.38 0.00, 0.48 0.14, 0.46 0.30 C 0.44 0.46, 0.30 0.53, 0.08 0.52']),
    'R': (0.52, ['M 0.08 1.00 Q 0.06 0.50 0.08 0.02', 'M 0.08 0.03 C 0.38 0.00, 0.47 0.13, 0.45 0.29 C 0.43 0.44, 0.29 0.51, 0.08 0.50', 'M 0.22 0.50 Q 0.36 0.74 0.48 1.00']),
    'S': (0.50, ['M 0.44 0.14 C 0.34 -0.02, 0.09 0.02, 0.07 0.22 C 0.05 0.42, 0.26 0.46, 0.38 0.56 C 0.50 0.66, 0.48 0.92, 0.32 0.99 C 0.18 1.03, 0.07 0.94, 0.05 0.84']),
    'T': (0.50, ['M 0.03 0.04 Q 0.25 0.01 0.47 0.04', 'M 0.25 0.03 Q 0.24 0.52 0.25 1.00']),
    'U': (0.52, ['M 0.07 0.02 Q 0.06 0.56 0.09 0.80 C 0.13 1.02, 0.39 1.02, 0.44 0.78 Q 0.46 0.52 0.45 0.02']),
    'V': (0.54, ['M 0.04 0.02 Q 0.16 0.54 0.27 1.00 Q 0.39 0.52 0.50 0.02']),
    'X': (0.50, ['M 0.06 0.02 Q 0.25 0.50 0.45 1.00', 'M 0.44 0.02 Q 0.25 0.50 0.05 1.00']),
    'Y': (0.50, ['M 0.05 0.02 Q 0.15 0.28 0.25 0.48 Q 0.36 0.26 0.46 0.02', 'M 0.25 0.48 Q 0.24 0.74 0.25 1.00']),
}

def _scale_glyph_path(d, ox, oy, scale, width_scale=1.24):
    tokens = re.findall(r'[A-Za-z]|[-+]?\d*\.?\d+', d)
    out = []
    i = 0
    while i < len(tokens):
        t = tokens[i]
        if t.isalpha():
            out.append(t)
            i += 1
        else:
            gx = ox + float(tokens[i]) * scale * width_scale
            gy = oy + float(tokens[i + 1]) * scale
            out.append(f'{gx:.2f}')
            out.append(f'{gy:.2f}')
            i += 2
    return ' '.join(out)

def make_text_symbol(sym_id, text, height=20.0, sw=2.35, tracking=0.17, width_scale=1.24):
    text = text.upper()
    widths = [HAND_GLYPHS[ch][0] * width_scale for ch in text]
    total_w = (sum(widths) + tracking * max(0, len(text) - 1)) * height
    pad = 4.0
    cur_x = pad
    paths = []
    for ch, gw in zip(text, widths):
        for st in HAND_GLYPHS[ch][1]:
            paths.append(f'<path d="{_scale_glyph_path(st, cur_x, pad, height, width_scale)}"/>')
        cur_x += (gw + tracking) * height
    vw = total_w + pad * 2
    vh = height + pad * 2
    return (
        f'<symbol id="{sym_id}" viewBox="0 0 {vw:.1f} {vh:.1f}">'
        f'<g fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">'
        f'{"".join(paths)}'
        f'</g></symbol>'
    )

for sid, label in [
    ("txt-mix", "MIX"),
    ("txt-rst", "RST"),
    ("txt-clk", "CLK"),
    ("txt-osc", "OSC"),
    ("txt-flt", "FLT"),
    ("txt-gnd", "GND"),
    ("txt-dly", "DLY"),
    ("txt-vcc", "VCC"),
    ("txt-amp", "AMP"),
    ("txt-fbk", "FBK"),
    ("txt-in",  "IN"),
    ("txt-out", "OUT"),
]:
    symbols_svg.append(make_text_symbol(sid, label))

# =========================================================================
# 4. ORGANIC COPPER-ETCHED TOUCH 2 PAD TESSELLATION
# =========================================================================
def edge_curve_points(a, b, steps=None):
    x1, y1 = a
    x2, y2 = b
    if (x1 == x2 == 12) or (x1 == x2 == 988) or (y1 == y2 == 10) or (y1 == y2 == 608):
        return [a]
    rev = a > b
    u, v = (b, a) if rev else (a, b)
    dx, dy = v[0] - u[0], v[1] - u[1]
    L = math.hypot(dx, dy)
    if L < 24:
        return [a]
    if steps is None:
        steps = max(4, min(10, round(L / 28)))
    nx, ny = -dy / L, dx / L
    mx, my = (u[0] + v[0]) * 0.5, (u[1] + v[1]) * 0.5
    phase = math.sin(mx * 0.017 + my * 0.023)
    arch = phase * min(16.0, L * 0.065)
    swave = math.cos(mx * 0.031 - my * 0.019) * min(9.0, L * 0.038)
    pts = [u]
    for k_i in range(1, steps):
        t = k_i / steps
        env = math.sin(math.pi * t) ** 2
        offset = env * (arch + swave * math.cos(math.pi * t))
        pts.append((u[0] + dx * t + nx * offset, u[1] + dy * t + ny * offset))
    if rev:
        pts = [v] + list(reversed(pts[1:]))
    return pts

def expand_organic_poly(poly):
    out = []
    n = len(poly)
    for i in range(n):
        out.extend(edge_curve_points(poly[i], poly[(i + 1) % n]))
    return out

def inset_polygon(pts, d):
    n = len(pts)
    lines = []
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy)
        if L < 1e-6:
            continue
        nx, ny = -dy / L, dx / L
        lines.append((x1 + nx * d, y1 + ny * d, dx, dy))
    out = []
    m = len(lines)
    for i in range(m):
        ax, ay, adx, ady = lines[(i - 1) % m]
        bx, by, bdx, bdy = lines[i]
        det = adx * bdy - ady * bdx
        if abs(det) < 1e-6:
            px, py = bx, by
        else:
            t = ((bx - ax) * bdy - (by - ay) * bdx) / det
            px, py = ax + t * adx, ay + t * ady
        px = max(19.0, min(981.0, px))
        py = max(17.0, min(601.0, py))
        out.append((px, py))
    return out

def poly_to_organic_path(pts, corner_radius=20.0):
    n = len(pts)
    cmds = []
    first_pt = None
    for i in range(n):
        p_prev = pts[(i - 1) % n]
        p_cur = pts[i]
        p_next = pts[(i + 1) % n]
        v1x, v1y = p_prev[0] - p_cur[0], p_prev[1] - p_cur[1]
        v2x, v2y = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        l1 = math.hypot(v1x, v1y)
        l2 = math.hypot(v2x, v2y)
        if l1 < 1e-4 or l2 < 1e-4:
            continue
        dot = max(-1.0, min(1.0, (v1x * v2x + v1y * v2y) / (l1 * l2)))
        angle = math.acos(dot)
        if angle < math.radians(160):
            r = min(corner_radius, l1 * 0.42, l2 * 0.42)
            a_pt = (p_cur[0] + v1x / l1 * r, p_cur[1] + v1y / l1 * r)
            b_pt = (p_cur[0] + v2x / l2 * r, p_cur[1] + v2y / l2 * r)
            if first_pt is None:
                first_pt = a_pt
                cmds.append(f"M {a_pt[0]:.1f},{a_pt[1]:.1f}")
            else:
                cmds.append(f"L {a_pt[0]:.1f},{a_pt[1]:.1f}")
            cmds.append(f"Q {p_cur[0]:.1f},{p_cur[1]:.1f} {b_pt[0]:.1f},{b_pt[1]:.1f}")
        else:
            if first_pt is None:
                first_pt = p_cur
                cmds.append(f"M {p_cur[0]:.1f},{p_cur[1]:.1f}")
            else:
                cmds.append(f"L {p_cur[0]:.1f},{p_cur[1]:.1f}")
    cmds.append("Z")
    return " ".join(cmds)

PAD_POLYS = [
    # 0: MIX
    (0, "MIX",
     [(12,10), (426,10), (426,64), (316,86), (324,152), (274,162), (174,210), (12,136)],
     '<use href="#ico-mix" x="148" y="84" width="80" height="48"/>',
     '<use href="#txt-mix" x="150" y="34" width="76" height="36"/>'),
    # 1: RST
    (1, "RST",
     [(426,10), (578,10), (578,118), (534,126), (510,162), (438,162), (426,64)],
     '',
     '<use href="#txt-rst" x="462" y="54" width="80" height="38"/>'),
    # 2: CLK
    (2, "CLK",
     [(578,10), (988,10), (988,136), (826,210), (726,162), (602,150), (578,118)],
     '<use href="#ico-clk" x="742" y="84" width="80" height="48"/>',
     '<use href="#txt-clk" x="746" y="34" width="72" height="36"/>'),
    # 3: OSC
    (3, "OSC",
     [(12,136), (174,210), (198,468), (12,608)],
     '<use href="#ico-osc" x="48" y="328" width="90" height="48"/>',
     '<use href="#txt-osc" x="56" y="384" width="74" height="36"/>'),
    # 4: FLT
    (4, "FLT",
     [(174,210), (274,162), (324,152), (438,162), (424,452), (336,474), (198,468)],
     '<use href="#ico-flt" x="272" y="282" width="80" height="48"/>',
     '<use href="#txt-flt" x="278" y="340" width="68" height="36"/>'),
    # 5: GND
    (5, "GND",
     [(438,162), (510,162), (506,214), (566,244), (576,452), (554,608), (446,608), (424,452)],
     '<use href="#ico-gnd" x="468" y="346" width="64" height="60"/>',
     '<use href="#txt-gnd" x="464" y="416" width="72" height="38"/>'),
    # 6: DLY
    (6, "DLY",
     [(602,150), (726,162), (826,210), (802,468), (664,474), (576,452), (566,244), (602,162)],
     '<use href="#ico-dly" x="656" y="282" width="82" height="48"/>',
     '<use href="#txt-dly" x="660" y="340" width="74" height="36"/>'),
    # 7: VCC
    (7, "VCC",
     [(826,210), (988,136), (988,608), (802,468)],
     '<use href="#ico-vcc" x="884" y="316" width="44" height="66"/>',
     '<use href="#txt-vcc" x="868" y="390" width="74" height="36"/>'),
    # 8: AMP
    (8, "AMP",
     [(198,468), (336,474), (424,452), (446,608), (12,608)],
     '<use href="#ico-amp" x="200" y="516" width="82" height="52"/>',
     '<use href="#txt-amp" x="292" y="528" width="78" height="36"/>'),
    # 9: FBK
    (9, "FBK",
     [(576,452), (664,474), (802,468), (988,608), (554,608)],
     '<use href="#ico-fbk" x="708" y="520" width="84" height="48"/>',
     '<use href="#txt-fbk" x="626" y="528" width="74" height="36"/>'),
]

pad_groups = []
for pid, pname, poly, ico, txt in PAD_POLYS:
    organic_poly = expand_organic_poly(poly)
    dpath = poly_to_organic_path(inset_polygon(organic_poly, 6.5), corner_radius=15.0)
    pad_groups.append(f'''
            <!-- P{pid:02d}: {pname} -->
            <g class="copper-pad" data-pad="{pid}">
              <path class="pad-shape" d="{dpath}"/>
              <g class="pad-ink">{ico}{txt}</g>
            </g>''')

out_svg = BASE / "web" / "assets" / "pad_field.svg"
with open(out_svg, "w") as f:
    f.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 620">\n<defs>\n')
    f.write("\n".join(symbols_svg))
    f.write("\n</defs>\n")
    f.write("\n".join(pad_groups))
    f.write("\n</svg>\n")

print(f"Wrote {out_svg} successfully!")
