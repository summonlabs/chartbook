"""Draw every icon file from icons/chartbook.svg (Python's standard library only).

    python tools/make_icons.py            write the files
    python tools/make_icons.py --check    exit 1 when one of them is not what the drawing gives

icons/chartbook.svg is the default theme's icon. Every other theme gets the same drawing in its own colours
(THEME_ICON_PALETTES): icons/chartbook-<theme>.svg and .ico.

The drawing uses a small part of SVG: rects (rx), convex polygons, groups that hand on a fill, linear
gradients in the shape's own box, and strokes of rects. Anything else is refused (ValueError) rather than drawn
wrong. Coverage is by exact area, so an edge is as smooth as it can be at every size.
"""
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SVG = os.path.join(ROOT, "icons", "chartbook.svg")
ICO_SIZES = (16, 20, 24, 32, 40, 48, 64, 256)
ICNS = ((b"ic11", 32), (b"ic12", 64), (b"ic07", 128), (b"ic13", 256), (b"ic08", 256), (b"ic14", 512), (b"ic09", 512), (b"ic10", 1024))
NS = "{http://www.w3.org/2000/svg}"
RECT_ATTRS = {"x", "y", "width", "height", "rx", "fill", "stroke", "stroke-width", "stroke-opacity"}

# The non-default themes' icon colours, matched to css/tokens.css: a gradient's stops in order, the inner hairline's
# stroke, the ledger lines' fill.
THEME_ICON_PALETTES = {
    "bone-ink": {
        "cbBg": ("#29261f", "#161511", "#0d0c09"), "cbRim": ("#dfd4c2", "#a89a84", "#544d42"), "hairline": "#d0c2ab",
        "cbSpine": ("#c4b59d", "#7a7060"), "cbPageL": ("#f0ebe2", "#cbc3b5"), "cbPageR": ("#dcd5c8", "#f7f3ec"),
        "ledger": "#7d7568", "cbCandle": ("#e2d6c3", "#b8a890")},
    "midnight-blue": {
        "cbBg": ("#142747", "#071225", "#030814"), "cbRim": ("#9bc9f5", "#5c8ec2", "#244269"), "hairline": "#8fc0f0",
        "cbSpine": ("#7aaee0", "#3a6394"), "cbPageL": ("#e8f0fa", "#bccbdd"), "cbPageR": ("#d2dfef", "#f3f8ff"),
        "ledger": "#5f7591", "cbCandle": ("#96c6f5", "#5b90c7")},
    "amethyst-night": {
        "cbBg": ("#261937", "#0e0919", "#06030c"), "cbRim": ("#cbb6f2", "#8d6fc2", "#422d69"), "hairline": "#c4b0ea",
        "cbSpine": ("#a88cd9", "#5e458c"), "cbPageL": ("#efeaf8", "#c8bddb"), "cbPageR": ("#ddd4ee", "#f7f4fc"),
        "ledger": "#766691", "cbCandle": ("#c8b2f0", "#9474ca")},
    "lantern-green": {
        "cbBg": ("#173322", "#08130d", "#030805"), "cbRim": ("#b6e0c2", "#76a885", "#2e543c"), "hairline": "#a4d3b1",
        "cbSpine": ("#8ebd9b", "#497558"), "cbPageL": ("#edf3eb", "#c3d1c5"), "cbPageR": ("#d8e4da", "#f6faf5"),
        "ledger": "#627a6a", "cbCandle": ("#a9d9b7", "#75ab86")},
    "light": {
        "cbBg": ("#ffffff", "#f2f4fa", "#e2e7f4"), "cbRim": ("#4f7dff", "#2962ff", "#173eb5"), "hairline": "#2962ff",
        "cbSpine": ("#3a6cf5", "#1b46bf"), "cbPageL": ("#ffffff", "#dce2f0"), "cbPageR": ("#e8edf7", "#ffffff"),
        "ledger": "#6b758c", "cbCandle": ("#3b73ff", "#1e53e5")},
}
GRADIENTS = ("cbBg", "cbRim", "cbSpine", "cbPageL", "cbPageR", "cbCandle")


# ---- a theme's colours ----
def _recolour(text, pattern, colours, what):
    """`text` with the #rrggbb after each match of `pattern` replaced by `colours` in order (ValueError unless as many)."""
    left = list(colours)
    out, n = re.subn(f"({pattern})#[0-9a-fA-F]{{6}}", lambda m: m.group(1) + (left.pop(0) if left else ""), text)
    if n != len(colours):
        raise ValueError(f"{what}: {n} colours in the drawing, {len(colours)} in the palette")
    return out


def render_theme_svg(base_svg_text, palette):
    """The drawing in a theme's colours: the same text but for its colours, with LF line ends."""
    text = base_svg_text.replace("\r\n", "\n").replace("\r", "\n")
    for gid in GRADIENTS:
        m = re.search(rf'<linearGradient id="{gid}".*?</linearGradient>', text, re.S)
        if not m:
            raise ValueError(f"no gradient {gid}")
        text = text[:m.start()] + _recolour(m.group(0), 'stop-color="', palette[gid], gid) + text[m.end():]
    text = _recolour(text, ' stroke="', (palette["hairline"],), "hairline")
    return _recolour(text, '<g fill="', (palette["ledger"],), "ledger")


# ---- reading the drawing ----
def _only(el, allowed):
    extra = set(el.attrib) - set(allowed)
    if extra:
        raise ValueError(f"<{el.tag.replace(NS, '')}>: {', '.join(sorted(extra))} is not supported")


def _colour(text):
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", text or ""):
        raise ValueError(f"not a #rrggbb colour: {text!r}")
    return tuple(int(text[i:i + 2], 16) / 255 for i in (1, 3, 5))


def _gradients(defs):
    out = {}
    for g in defs:
        if g.tag != NS + "linearGradient":
            raise ValueError(f"{g.tag} is not supported in <defs>")
        _only(g, ("id", "x1", "y1", "x2", "y2"))
        stops = []
        for s in g:
            if s.tag != NS + "stop":
                raise ValueError(f"{s.tag} is not supported in a gradient")
            _only(s, ("offset", "stop-color"))
            stops.append((float(s.get("offset")), _colour(s.get("stop-color"))))
        if not stops:
            raise ValueError("a gradient without stops")
        out[g.get("id")] = (tuple(float(g.get(k, d)) for k, d in (("x1", 0), ("y1", 0), ("x2", 1), ("y2", 0))), tuple(stops))
    return out


def _paint(text, box, grads):
    m = re.fullmatch(r"url\(#([\w-]+)\)", text or "")
    if not m:
        return ("solid", _colour(text))
    if m.group(1) not in grads:
        raise ValueError(f"no gradient {m.group(1)}")
    vec, stops = grads[m.group(1)]
    return ("linear", box, vec, stops)


def _convex(pts):
    signs = set()
    for i in range(len(pts)):
        (ax, ay), (bx, by), (cx, cy) = pts[i], pts[(i + 1) % len(pts)], pts[(i + 2) % len(pts)]
        c = (bx - ax) * (cy - by) - (by - ay) * (cx - bx)
        if c:
            signs.add(c > 0)
    return len(signs) == 1


def parse_svg(text):
    """(side of the square view box, [op]): ("rect", (x0, y0, x1, y1, r), paint, opacity), ("ring", (outer, inner),
    paint, opacity) for a stroke, ("poly", points, paint, opacity)."""
    root = ET.fromstring(text)
    if root.tag != NS + "svg":
        raise ValueError("not an SVG drawing")
    box = [float(v) for v in (root.get("viewBox") or "").split()]
    if len(box) != 4 or box[:2] != [0, 0] or box[2] != box[3] or box[2] <= 0:
        raise ValueError("the view box must be a square from 0 0")
    grads, ops = {}, []

    def shape(el, fill):
        fill = el.get("fill", fill)
        if fill is None:
            raise ValueError("a shape without a fill")
        if el.tag == NS + "polygon":
            _only(el, ("points", "fill"))
            nums = [float(v) for v in re.split(r"[\s,]+", (el.get("points") or "").strip()) if v]
            pts = tuple(zip(nums[::2], nums[1::2]))
            if len(nums) % 2 or len(pts) < 3 or not _convex(pts):
                raise ValueError("a polygon must be convex, with three corners or more")
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            ops.append(("poly", pts, _paint(fill, (min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)), grads), 1.0))
            return
        if el.tag != NS + "rect":
            raise ValueError(f"{el.tag} is not supported")
        _only(el, RECT_ATTRS)
        x, y, w, h = (float(el.get(k, 0)) for k in ("x", "y", "width", "height"))
        r = min(float(el.get("rx", 0)), w / 2, h / 2)
        own, box = (x, y, x + w, y + h), (x, y, w, h)
        if fill != "none":
            ops.append(("rect", (*own, r), _paint(fill, box, grads), 1.0))
        if el.get("stroke") is None:
            if el.get("stroke-width") is not None or el.get("stroke-opacity") is not None:
                raise ValueError("a stroke's width or opacity without a stroke")
            return
        s = float(el.get("stroke-width", 1)) / 2
        outer = (x - s, y - s, x + w + s, y + h + s, r + s if r else 0.0)
        inner = (x + s, y + s, x + w - s, y + h - s, max(0.0, r - s))
        ops.append(("ring", (outer, inner), _paint(el.get("stroke"), box, grads), float(el.get("stroke-opacity", 1))))

    def walk(parent, fill):
        for el in parent:
            if el.tag == NS + "defs":
                grads.update(_gradients(el))
            elif el.tag == NS + "g":
                _only(el, ("fill",))
                walk(el, el.get("fill", fill))
            else:
                shape(el, fill)
    walk(root, None)
    return box[2], ops


# ---- how much of a pixel a shape covers ----
def _overlap(a, b, lo, hi):
    return max(0.0, min(b, hi) - max(a, lo))


def coverage(px, py, x0, y0, x1, y1, r):
    """The share of pixel (px, py) inside the rounded rect."""
    w, h = _overlap(px, px + 1, x0, x1), _overlap(py, py + 1, y0, y1)
    if w <= 0 or h <= 0:
        return 0.0
    if r <= 0 or (px >= x0 + r and px + 1 <= x1 - r) or (py >= y0 + r and py + 1 <= y1 - r):
        return w * h
    total, n = 0.0, 16
    for i in range(n):                      # thin rows, each one's own width exactly
        y = py + (i + 0.5) / n
        if not y0 < y < y1:
            continue
        d = max(y0 + r - y, y - (y1 - r), 0.0)
        inset = r - max(0.0, r * r - d * d) ** 0.5
        total += _overlap(px, px + 1, x0 + inset, x1 - inset)
    return total / n


def polygon_edges(pts):
    """A half plane (a, b, c) for each side: a x + b y + c >= 0 inside, scaled to a distance."""
    area = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
    sign, out = (1 if area > 0 else -1), []
    for i, (ax, ay) in enumerate(pts):
        bx, by = pts[(i + 1) % len(pts)]
        a, b = -(by - ay) * sign, (bx - ax) * sign
        n = (a * a + b * b) ** 0.5
        if n:
            out.append((a / n, b / n, -(a * ax + b * ay) / n))
    return out


def polygon_coverage(px, py, pts, edges):
    """The share of pixel (px, py) inside the convex polygon."""
    cut = []
    for a, b, c in edges:
        d = a * (px + 0.5) + b * (py + 0.5) + c
        reach = (abs(a) + abs(b)) / 2
        if d <= -reach:
            return 0.0
        if d < reach:
            cut.append((a, b, c))
    if not cut:
        return 1.0
    shape = [(px, py), (px + 1, py), (px + 1, py + 1), (px, py + 1)]
    for a, b, c in cut:
        nxt = []
        for i, p in enumerate(shape):
            q = shape[(i + 1) % len(shape)]
            dp, dq = a * p[0] + b * p[1] + c, a * q[0] + b * q[1] + c
            if dp >= 0:
                nxt.append(p)
            if (dp > 0 > dq) or (dp < 0 < dq):
                t = dp / (dp - dq)
                nxt.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
        shape = nxt
        if len(shape) < 3:
            return 0.0
    return abs(sum(shape[i][0] * shape[(i + 1) % len(shape)][1] - shape[(i + 1) % len(shape)][0] * shape[i][1]
                   for i in range(len(shape)))) / 2


# ---- colour ----
def paint_at(paint, scale):
    """f(x, y) -> (r, g, b) at a point given in pixels (`scale` pixels to a unit of the drawing)."""
    if paint[0] == "solid":
        return lambda x, y: paint[1]
    _, (bx0, by0, bw, bh), (gx1, gy1, gx2, gy2), stops = paint
    dx, dy = gx2 - gx1, gy2 - gy1
    n = dx * dx + dy * dy
    if not n:
        return lambda x, y: stops[-1][1]
    sx, sy = 1 / (scale * bw), 1 / (scale * bh)

    def at(x, y):
        t = ((x * sx - bx0 * sx * scale - gx1) * dx + (y * sy - by0 * sy * scale - gy1) * dy) / n
        if t <= stops[0][0]:
            return stops[0][1]
        for (o0, c0), (o1, c1) in zip(stops, stops[1:]):
            if t <= o1:
                k = (t - o0) / (o1 - o0) if o1 > o0 else 1.0
                return (c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k)
        return stops[-1][1]
    return at


def render(size, view, ops):
    """RGBA bytes (not premultiplied) of the drawing at size x size pixels."""
    k = size / view
    buf = [0.0] * (size * size * 4)                    # premultiplied
    for kind, geo, paint, opacity in ops:
        at = paint_at(paint, k)
        if kind == "poly":
            pts = tuple((x * k, y * k) for x, y in geo)
            edges = polygon_edges(pts)
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            box = (min(xs), min(ys), max(xs), max(ys))
            cover = lambda x, y, p=pts, e=edges: polygon_coverage(x, y, p, e)
        else:
            outer = tuple(v * k for v in (geo[0] if kind == "ring" else geo))
            box = outer[:4]
            if kind == "ring":
                inner = tuple(v * k for v in geo[1])
                cover = lambda x, y, o=outer, i=inner: coverage(x, y, *o) - coverage(x, y, *i)
            else:
                cover = lambda x, y, o=outer: coverage(x, y, *o)
        for y in range(max(0, int(box[1])), min(size, int(-(-box[3] // 1)))):
            for x in range(max(0, int(box[0])), min(size, int(-(-box[2] // 1)))):
                a = cover(x, y) * opacity
                if a <= 0:
                    continue
                r, g, b = at(x + 0.5, y + 0.5)
                i, rest = (y * size + x) * 4, 1 - a
                buf[i] = r * a + buf[i] * rest
                buf[i + 1] = g * a + buf[i + 1] * rest
                buf[i + 2] = b * a + buf[i + 2] * rest
                buf[i + 3] = a + buf[i + 3] * rest
    out = bytearray(size * size * 4)
    for i in range(0, len(buf), 4):
        a = buf[i + 3]
        alpha = int(min(1.0, a) * 255 + 0.5)
        if alpha:
            out[i + 3] = alpha
            for j in range(3):
                out[i + j] = int(min(1.0, buf[i + j] / a) * 255 + 0.5)
    return bytes(out)


# ---- the files ----
def png(size, rgba):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)
    rows, prev, stride = bytearray(), bytes(size * 4), size * 4
    for y in range(size):                              # each row less the one above it: gradients pack well
        row = rgba[y * stride:(y + 1) * stride]
        rows.append(2)
        rows += bytes((a - b) & 255 for a, b in zip(row, prev))
        prev = row
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


def bmp_entry(size, rgba):
    pixels, stride = bytearray(), (size + 31) // 32 * 4
    mask = bytearray(stride * size)
    for row in range(size):                            # from the bottom row up
        for x in range(size):
            r, g, b, a = rgba[((size - 1 - row) * size + x) * 4:((size - 1 - row) * size + x) * 4 + 4]
            pixels += bytes((b, g, r, a))
            if not a:
                mask[row * stride + x // 8] |= 0x80 >> (x % 8)
    return struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, 0, 0, 0, 0, 0) + bytes(pixels) + bytes(mask)


def ico_file(px):
    """The .ico of the ICO_SIZES images in `px` ({size: RGBA bytes}): BMP entries, PNG from 256 px up."""
    ico, blobs, at = struct.pack("<HHH", 0, 1, len(ICO_SIZES)), [], 6 + 16 * len(ICO_SIZES)
    for s in ICO_SIZES:
        blob = png(s, px[s]) if s >= 256 else bmp_entry(s, px[s])
        ico += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(blob), at)
        blobs.append(blob)
        at += len(blob)
    return ico + b"".join(blobs)


def build():
    """{path from the project's folder: bytes} of every icon file."""
    with open(SVG, encoding="utf-8", newline="") as f:
        base = f.read()
    view, ops = parse_svg(base)
    px = {s: render(s, view, ops) for s in sorted({*ICO_SIZES, 128, 192, 512, 1024})}
    pngs = {s: png(s, px[s]) for s in (32, 64, 128, 192, 256, 512, 1024)}
    entries = [(kind, pngs[s]) for kind, s in ICNS]
    toc = b"".join(kind + struct.pack(">I", len(b) + 8) for kind, b in entries)
    body = b"TOC " + struct.pack(">I", len(toc) + 8) + toc + b"".join(k + struct.pack(">I", len(b) + 8) + b for k, b in entries)
    out = {"icons/chartbook-192.png": pngs[192], "icons/chartbook-512.png": pngs[512],
           "icons/chartbook.ico": ico_file(px), "icons/chartbook.icns": b"icns" + struct.pack(">I", len(body) + 8) + body,
           "images/logo.png": pngs[256]}
    for theme, palette in THEME_ICON_PALETTES.items():
        text = render_theme_svg(base, palette)
        view, ops = parse_svg(text)
        out[f"icons/chartbook-{theme}.svg"] = text.encode("utf-8")
        out[f"icons/chartbook-{theme}.ico"] = ico_file({s: render(s, view, ops) for s in ICO_SIZES})
    return out


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if args not in ([], ["--check"]):
        print("usage: make_icons.py [--check]")
        return 2
    bad = 0
    for rel, data in build().items():
        path = os.path.join(ROOT, *rel.split("/"))
        if args:
            try:
                with open(path, "rb") as f:
                    same = f.read() == data
            except OSError:
                same = False
            bad += not same
            print(("same      " if same else "DIFFERENT ") + rel)
        else:
            with open(path, "wb") as f:
                f.write(data)
            print(f"wrote {rel} ({len(data)} bytes)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
