/* Local addition: the user's own indicators (ported from TradingView), in the "My indicators" group.
   Each kind is one registerKind call (js/indicator-model.js: the dialog, legend, colours, templates) and one tracker
   (registerTracker: js/indicators.js). Trackers follow the Arr convention: step(i, bar) reads only indexes below i
   and writes index i, so a live tick that replaces the last bar recomputes it from the same base.
   Imported once by js/main.js before anything restores a saved layout. Tests: tests/custom-indicators.test.js. */
import { registerKind, autoPivotPeriod } from "./indicator-model.js";
import { registerTracker, Arr, hiOf, loOf, smaAt, periodKey } from "./indicators.js";

/* ---------------- CM_Williams_VIX_FIX (ChrisMoody) ----------------
   wvf = (highest(close, pd) − low) / highest(close, pd) × 100; upper band = SMA(wvf, bbl) + mult × stdev(wvf, bbl)
   (Pine's ta.stdev: biased); range high = highest(wvf, lb) × ph. A bar is "hot" (lime in the original) where
   wvf ≥ upper band or wvf ≥ range high, else grey. Two histogram parts, one empty at each bar. */
class WVF extends Arr {
  reset(){ this.keys = ["hot", "base", "ub", "rh"]; this.w = []; this.out = { hot: [], base: [], ub: [], rh: [] }; this.ubv = []; this.rhv = []; }
  step(i, c){
    const { pd, bbl, mult, lb, ph } = this.p;
    let w = null;
    if(i >= pd - 1){ const hc = hiOf(this.closes, i - pd + 1, i); w = hc > 0 ? (hc - c.low) / hc * 100 : null; }
    this.w[i] = w;
    const mid = smaAt(this.w, i, bbl);
    let ub = null;
    if(mid != null){ let q = 0; for(let j = i - bbl + 1; j <= i; j++) q += (this.w[j] - mid) ** 2; ub = mid + mult * Math.sqrt(q / bbl); }
    let rh = null;
    if(i - lb + 1 >= pd - 1) rh = hiOf(this.w, i - lb + 1, i) * ph;
    this.ubv[i] = ub; this.rhv[i] = rh;
  }
  value(i){
    const w = this.w[i]; if(w == null) return null;
    const ub = this.ubv[i], rh = this.rhv[i], hot = (ub != null && w >= ub) || (rh != null && w >= rh);
    return { hot: hot ? w : null, base: hot ? null : w, ub, rh };
  }
}
registerTracker("wvf", WVF, { pd: 22, bbl: 20, mult: 2, lb: 50, ph: 0.85 });
registerKind("wvf", { name: "CM Williams Vix Fix", short: "WVF", group: "custom", place: "pane", calc: "wvf", needs: "hlc",
  keywords: "williams vix fix wvf cm chris moody bottom fear volatility custom", desc: "Larry Williams' synthetic VIX: how far the low sits under the highest close of the last 22 bars. Bars over the upper Bollinger band or the range high are highlighted (market bottoms).",
  params: [{ key: "pd", label: "Lookback for the highest close", def: 22, min: 1, max: 500, step: 1 },
           { key: "bbl", label: "Bollinger length", def: 20, min: 2, max: 500, step: 1 },
           { key: "mult", label: "Bollinger standard deviations", def: 2, min: 1, max: 5, step: 0.1 },
           { key: "lb", label: "Lookback for the percentile high", def: 50, min: 1, max: 500, step: 1 },
           { key: "ph", label: "Highest percentile (0.85 = 85%)", def: 0.85, min: 0.5, max: 0.99, step: 0.01 }],
  plots: [{ part: "hot", type: "hist", paint: "slot", slot: "hot" }, { part: "base", type: "hist", paint: "slot", slot: "base" },
          { part: "ub", slot: "ub", style: "dotted", dec: 2 }, { part: "rh", slot: "rh", style: "dotted", dec: 2 }],
  slots: [{ id: "ub", label: "Upper band", tone: "sma20" }, { id: "rh", label: "Range high", tone: "sma50" },
          { id: "hot", label: "Signal bars", tone: "up" }, { id: "base", label: "Other bars", tone: "bb" }],
  tones: ["sma20"], width: 1, margins: { top: 0.1, bottom: 0 } });

/* ---------------- Cumulative volume delta ----------------
   Yahoo has no trades or bid/ask, so each bar's delta is estimated from its own range: buying volume v × (close − low) /
   (high − low), selling the rest, delta = v × (2·close − high − low) / (high − low) (a bar with no range: ±v by its
   direction against the open, 0 if flat). The delta is summed from the start of each anchor period (Auto: TradingView's
   pivot periods by interval, as the pivots use them) or over every bar loaded ("None"). Histogram: each bar's delta. */
class CVD extends Arr {
  reset(){ this.keys = ["delta", "cvd"]; this.d = []; this.cum = []; this.key = []; this.out = { delta: [], cvd: [] }; }
  step(i, c){
    const v = c.volume || 0, r = c.high - c.low;
    const d = r > 0 ? v * (2 * c.close - c.high - c.low) / r : v * Math.sign(c.close - c.open);
    const k = this.p.per === "none" ? 0 : periodKey(c.time, this.p.per, this.p.rule || null);
    this.d[i] = d; this.key[i] = k;
    this.cum[i] = (i && this.key[i - 1] === k ? this.cum[i - 1] : 0) + d;
  }
  value(i){ return { delta: this.d[i], cvd: this.cum[i] }; }
}
registerTracker("cvd", CVD, { per: "day", rule: null });
registerKind("cvd", { name: "Cumulative volume delta (estimated)", short: "CVD", group: "custom", place: "pane", calc: "cvd", needs: "hlcv",
  keywords: "cumulative volume delta cvd order flow buying selling pressure custom", desc: "Buying minus selling volume summed from the start of each period. Each bar's split is estimated from where it closed in its range (Yahoo has no tick data).",
  params: [{ key: "per", label: "Anchor period", type: "select", def: "auto",
             options: [["auto", "Auto (by interval)", "Auto"], ["day", "Session", "D"], ["week", "Week", "W"], ["month", "Month", "M"], ["year", "Year", "Y"], ["none", "None (all bars)", "All"]] }],
  plots: [{ part: "delta", type: "hist", fmt: "vol" }, { part: "cvd", slot: "main", fmt: "vol", last: true }],
  slots: [{ id: "main", label: "CVD" }], tones: ["sma20", "ema9"], width: 1.6,
  guides: [{ price: 0, style: "dotted" }], margins: { top: 0.1, bottom: 0.1 },
  calcParams: (p, ctx) => ({ per: p.per === "auto" ? autoPivotPeriod(ctx?.interval) : p.per, rule: ctx?.trade || null }) });

/* ---------------- MACD crossover ----------------
   The built-in MACD's arithmetic (EMAs seeded with the first close, emitted from bar slow − 1) with a dot on the MACD
   line at every bar where it crosses its signal line: up (MACD from at or under the signal to over it) or down. */
class MACDX extends Arr {
  reset(){ this.keys = ["hist", "line", "signal", "xup", "xdn"]; this.ef = []; this.es = []; this.m = []; this.sg = [];
           this.out = { hist: [], line: [], signal: [], xup: [], xdn: [] }; }
  step(i){
    const { f, s, sig } = this.p, v = this.closes[i], a = 2 / (f + 1), b = 2 / (s + 1), g = 2 / (sig + 1);
    const ef = this.ef[i] = i ? v * a + this.ef[i - 1] * (1 - a) : v;
    const es = this.es[i] = i ? v * b + this.es[i - 1] * (1 - b) : v;
    const m = this.m[i] = ef - es;
    this.sg[i] = i ? m * g + this.sg[i - 1] * (1 - g) : m;
  }
  value(i){
    if(i < this.p.s - 1) return null;
    const m = this.m[i], sg = this.sg[i], ok = i >= this.p.s;
    const up = ok && this.m[i - 1] <= this.sg[i - 1] && m > sg, dn = ok && this.m[i - 1] >= this.sg[i - 1] && m < sg;
    return { hist: m - sg, line: m, signal: sg, xup: up ? m : null, xdn: dn ? m : null };
  }
}
registerTracker("macdx", MACDX, { f: 12, s: 26, sig: 9 });
registerKind("macdx", { name: "MACD crossover", short: "MACD X", group: "custom", place: "pane", calc: "macdx",
  keywords: "macd crossover cross signal bullish bearish custom", desc: "MACD with a dot wherever the MACD line crosses its signal line: green crossing up, red crossing down.",
  params: [{ key: "f", label: "Fast length", def: 12, min: 1, max: 500, step: 1 }, { key: "s", label: "Slow length", def: 26, min: 1, max: 500, step: 1 },
           { key: "sig", label: "Signal smoothing", def: 9, min: 1, max: 500, step: 1 }],
  plots: [{ part: "hist", type: "hist" }, { part: "line", slot: "main", dec: 3 }, { part: "signal", slot: "signal", dec: 3 },
          { part: "xup", slot: "xup", dots: true, r: 3.5, legend: false }, { part: "xdn", slot: "xdn", dots: true, r: 3.5, legend: false }],
  slots: [{ id: "main", label: "MACD" }, { id: "signal", label: "Signal", tone: "macdSignal" },
          { id: "xup", label: "Cross up", tone: "up" }, { id: "xdn", label: "Cross down", tone: "down" }],
  tones: ["macd"], width: 1.5 });

export const CUSTOM_KINDS = Object.freeze(["wvf", "cvd", "macdx"]);
