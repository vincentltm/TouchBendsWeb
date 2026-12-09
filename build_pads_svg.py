#!/usr/bin/env python3
"""
Extracts Vincent's authentic hand-drawn labels & icons directly from faceplate.svg
and builds an SVG symbol sprite + organic copper-etched Touch 2 pad SVG.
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

tree = ET.parse(FACEPLATE_PATH)
root = tree.getroot()
page = root.find(f".//{{{SVG_NS}}}g[@id='Page-1']")
fmask = page.find(f"{{{SVG_NS}}}g[@id='F.Mask']")
fmask_children = list(fmask)
page_children = list(page)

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
    # Remove invisible Affinity Designer helper paths (fill-opacity:0 / fill:none)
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

# Exact mapping of hand-drawn symbols in faceplate.svg
GLYPH_SPECS = {
    "txt-mix":  [page_children[27]],
    "ico-mix":  [fmask_children[7]],
    "txt-clk":  [page_children[28], page_children[30], page_children[31], page_children[32], page_children[33]],
    "ico-clk":  [fmask_children[5]],
    "txt-osc":  [page_children[23], page_children[24], page_children[25]],
    "ico-osc":  [fmask_children[9]],
    "txt-flt":  [page_children[26]],
    "ico-flt":  [page_children[19]],
    "txt-gnd":  [fmask_children[11]],
    "ico-gnd":  [fmask_children[3]],
    "txt-dly":  [page_children[29]],
    "ico-dly":  [fmask_children[10]],
    "txt-vcc":  [page_children[35]],
    "ico-vcc":  [page_children[16]],
    "txt-amp":  [page_children[22]],
    "ico-amp":  [page_children[18]],
    "txt-fbk":  [page_children[34]],
    "ico-fbk":  [fmask_children[4]],
    "txt-in":   [fmask_children[13], fmask_children[14]],
    "ico-in":   [page_children[21]],
    "txt-out":  [fmask_children[15], fmask_children[16], fmask_children[17]],
    "ico-out":  [page_children[20]],
    "ico-rnd":  [fmask_children[2]],
    "ico-saw":  [fmask_children[8]],
    "ico-sin":  [fmask_children[9]],
    "ico-lock": [page_children[11], page_children[12]],
    "ico-dash": [page_children[13]],
    "ico-inf":  [page_children[14]],
    "logo-touch": [fmask_children[18]],
    "logo-bends": [fmask_children[12]],
}

symbols_svg = []
for name, elems in GLYPH_SPECS.items():
    x0, y0, x1, y1 = bbox_of_elements(elems)
    pad = 4
    vx, vy, vw, vh = x0 - pad, y0 - pad, (x1 - x0) + pad * 2, (y1 - y0) + pad * 2
    inner = "".join(ET.tostring(recolor_gold_to_current(e), encoding="unicode") for e in elems)
    # Strip redundant ns0 prefixes if any
    inner = inner.replace("ns0:", "").replace("xmlns:ns0=", "xmlns:x=")
    sym = (
        f'<symbol id="{name}" viewBox="{vx:.1f} {vy:.1f} {vw:.1f} {vh:.1f}">'
        f'<g transform="matrix(4.166667,0,0,4.166667,0,0)">{inner}</g>'
        f'</symbol>'
    )
    symbols_svg.append(sym)
    print(f"{name:10s}  vb=({vx:.1f}, {vy:.1f}, {vw:.1f}, {vh:.1f})")

# Compose authentic handwritten RST directly from Vincent's own P (AMP), K-leg (CLK), S (OSC), and T (OUT)!
def extract_inner(el):
    s = ET.tostring(recolor_gold_to_current(el), encoding="unicode")
    return s.replace("ns0:", "").replace("xmlns:ns0=", "xmlns:x=")

amp_mat = page_children[22].attrib.get("transform", "")
p_glyph = extract_inner(list(page_children[22])[2])
kleg_glyph = extract_inner(page_children[33])
s_glyph = extract_inner(page_children[24])
t_glyph = extract_inner(fmask_children[17])

# Each letter translated into a unified 0..92 x 0..46 viewBox:
# R: P (356..382, 620..655) -> (4..30, 5..40) + K-leg (704..721, 410..428) -> (14..31, 22..40)
# S: (155.5..176.8, 721.6..760.7) -> (36..57, 3..42)
# T: (168.6..190.1, 221.7..255.6) -> (64..86, 6..40)
symbols_svg.append(f'''<symbol id="txt-rst" viewBox="0 0 92 46">
  <g transform="translate(-352,-615)"><g transform="matrix(4.166667,0,0,4.166667,0,0)"><g transform="{amp_mat}">{p_glyph}</g></g></g>
  <g transform="translate(-690,-388)"><g transform="matrix(4.166667,0,0,4.166667,0,0)">{kleg_glyph}</g></g>
  <g transform="translate(-119,-718)"><g transform="matrix(4.166667,0,0,4.166667,0,0)">{s_glyph}</g></g>
  <g transform="translate(-105,-216)"><g transform="matrix(4.166667,0,0,4.166667,0,0)">{t_glyph}</g></g>
</symbol>''')

def edge_curve_points(a, b, steps=None):
    """Returns points from a to b (excluding b). Outer frame edges stay straight;
    internal seams get a gentle organic curve shared identically by both neighboring pads."""
    x1, y1 = a
    x2, y2 = b
    # Keep outer PCB frame edges straight
    if (x1 == x2 == 12) or (x1 == x2 == 988) or (y1 == y2 == 10) or (y1 == y2 == 608):
        return [a]

    # Canonicalize undirected edge so both pads generate the exact same seam curve
    rev = a > b
    u, v = (b, a) if rev else (a, b)
    dx, dy = v[0] - u[0], v[1] - u[1]
    L = math.hypot(dx, dy)
    if L < 24:
        return [a]
    if steps is None:
        steps = max(4, min(10, round(L / 28)))

    # Unit normal
    nx, ny = -dy / L, dx / L
    # Deterministic organic arch + subtle S-wave per edge
    mx, my = (u[0] + v[0]) * 0.5, (u[1] + v[1]) * 0.5
    phase = math.sin(mx * 0.017 + my * 0.023)
    arch = phase * min(16.0, L * 0.065)
    swave = math.cos(mx * 0.031 - my * 0.019) * min(9.0, L * 0.038)

    pts = [u]
    for k in range(1, steps):
        t = k / steps
        # Smooth organic offset vanishing with zero slope at endpoints so acute corners stay clean
        env = math.sin(math.pi * t) ** 2
        offset = env * (arch + swave * math.cos(math.pi * t))
        px = u[0] + dx * t + nx * offset
        py = u[1] + dy * t + ny * offset
        pts.append((px, py))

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
    """Uniformly insets a clockwise polygon inward by distance d so every shared edge has an exact 2*d parallel gap."""
    n = len(pts)
    lines = []
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy)
        if L < 1e-6:
            continue
        # For clockwise polygon in SVG (+y down), inward normal is (-dy/L, dx/L)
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
        # Keep every inset point strictly inside the outer frame [19, 981] x [17, 601]
        px = max(19.0, min(981.0, px))
        py = max(17.0, min(601.0, py))
        out.append((px, py))
    return out

def poly_to_organic_path(pts, corner_radius=20.0):
    """Converts a dense inset polygon to an SVG path, rounding sharp corners with smooth quadratic arcs."""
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
        angle = math.acos(dot)  # pi = straight line, smaller = sharper corner

        if angle < math.radians(160):
            # Round sharp corners (original polygon vertices)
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

# Full-bleed angular Touch 2 tessellation with tight, snug switch pockets (zero stray gaps):
#   SW A: ~(374, 106), angle -12deg  (snug pocket framed by MIX, RST, FLT)
#   SW B: ~(553, 178), angle -64deg  (snug pocket framed by RST, CLK, GND, DLY)
# Outer frame: x in [12, 988], y in [10, 608]
PAD_POLYS = [
    # 0: MIX (upper-left — wraps snugly over & left of Switch A, meets RST cleanly at x=426)
    (0, "MIX",
     [(12,10), (426,10), (426,64), (316,86), (324,152), (274,162), (174,210), (12,136)],
     '<use href="#ico-mix" x="150" y="84" width="78" height="48"/>',
     '<use href="#txt-mix" x="152" y="34" width="72" height="36"/>'),

    # 1: RST (top center — meets MIX, FLT, GND, CLK cleanly with zero holes around switches)
    (1, "RST",
     [(426,10), (578,10), (578,118), (534,126), (510,162), (438,162), (426,64)],
     '',
     '<use href="#txt-rst" x="458" y="54" width="88" height="42"/>'),

    # 2: CLK (upper-right — meets RST at (578,118) and hugs top-right of Switch B)
    (2, "CLK",
     [(578,10), (988,10), (988,136), (826,210), (726,162), (602,150), (578,118)],
     '<use href="#ico-clk" x="742" y="84" width="78" height="48"/>',
     '<use href="#txt-clk" x="748" y="34" width="68" height="38"/>'),

    # 3: OSC (far-left wing — fills down to bottom-left corner cleanly)
    (3, "OSC",
     [(12,136), (174,210), (198,468), (12,608)],
     '<use href="#ico-osc" x="62" y="330" width="62" height="44"/>',
     '<use href="#txt-osc" x="58" y="382" width="70" height="38"/>'),

    # 4: FLT (tall upright left-center tablet — hugs cleanly right under Switch A)
    (4, "FLT",
     [(174,210), (274,162), (324,152), (438,162), (424,452), (336,474), (198,468)],
     '<use href="#ico-flt" x="272" y="284" width="78" height="44"/>',
     '<use href="#txt-flt" x="282" y="340" width="58" height="36"/>'),

    # 5: GND (tall center spine — meets RST cleanly along (438,162)->(510,162), hugs bottom-left of Switch B)
    (5, "GND",
     [(438,162), (510,162), (506,214), (566,244), (576,452), (554,608), (446,608), (424,452)],
     '<use href="#ico-gnd" x="468" y="346" width="64" height="62"/>',
     '<use href="#txt-gnd" x="464" y="416" width="72" height="42"/>'),

    # 6: DLY (tall upright right-center tablet — hugs cleanly right of Switch B)
    (6, "DLY",
     [(602,150), (726,162), (826,210), (802,468), (664,474), (576,452), (566,244), (602,162)],
     '<use href="#ico-dly" x="656" y="284" width="82" height="48"/>',
     '<use href="#txt-dly" x="660" y="340" width="74" height="42"/>'),

    # 7: VCC (far-right wing, exact mirror of OSC — fills down to bottom-right corner cleanly)
    (7, "VCC",
     [(826,210), (988,136), (988,608), (802,468)],
     '<use href="#ico-vcc" x="892" y="302" width="30" height="88"/>',
     '<use href="#txt-vcc" x="872" y="396" width="64" height="34"/>'),

    # 8: AMP (bottom-left — meets OSC cleanly at bottom-left corner)
    (8, "AMP",
     [(198,468), (336,474), (424,452), (446,608), (12,608)],
     '<use href="#ico-amp" x="206" y="518" width="72" height="50"/>',
     '<use href="#txt-amp" x="288" y="538" width="80" height="36"/>'),

    # 9: FBK (bottom-right, exact mirror of AMP)
    (9, "FBK",
     [(576,452), (664,474), (802,468), (988,608), (554,608)],
     '<use href="#ico-fbk" x="716" y="516" width="58" height="50"/>',
     '<use href="#txt-fbk" x="630" y="536" width="72" height="42"/>'),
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
