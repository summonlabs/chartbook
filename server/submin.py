"""Local: the history of a 1s or tick chart. No free feed sends one, but every 1-minute bar holds four prices that traded in
that minute. They are put along the minute (open, the low and the high, close: the low first in a minute that rose), so the
chart and its indicators are full from the moment it opens; the trades heard since then come after them."""

FILL_BARS = 2400                # the page keeps 3,000 (js/stream-model.js MAX_SUBMIN_BARS)
AT = (0.0, 1 / 3, 2 / 3, 59 / 60)


def fill(rows, iv, until, limit=FILL_BARS):
    """1-minute `rows` [(ts, open, high, low, close, volume)], ascending, up to second `until` (the newest price's) ->
    [(ts, open, high, low, close, volume)] for `iv`: "tick" the prices themselves, "1s" the moves between them."""
    out = []
    for k, (t, o, h, l, c, v) in enumerate(rows):
        if None in (t, o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        end = min(t + 60, until, rows[k + 1][0] if k + 1 < len(rows) else until)
        span = end - t
        if span < 4:                    # the quote's own row, or a minute that has only begun
            continue
        pts = []
        for x, p in zip(AT, (o, l, h, c) if c >= o else (o, h, l, c)):
            pts.append((int(t + span * x), p))
        if iv == "tick":
            use = [pts[0]] + [b for a, b in zip(pts, pts[1:]) if b[1] != a[1]]
            bars = [(s, p, p, p, p) for s, p in use]
        else:
            bars = [(b[0], a[1], max(a[1], b[1]), min(a[1], b[1]), b[1]) for a, b in zip(pts, pts[1:])]
        part = (v or 0) / len(bars)
        out.extend((*b, part) for b in bars)
    return out[-limit:]


def columns(bars):
    """Those bars as Yahoo's chart answer holds them -> (timestamps, quote)."""
    return [b[0] for b in bars], {k: [b[i] for b in bars] for i, k in enumerate(("open", "high", "low", "close", "volume"), 1)}
