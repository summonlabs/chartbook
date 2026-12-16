/* Local addition: the user's own TradingView indicators, ported from their Pine source, in the "My indicators" group.
   Each kind is one registerKind call (js/indicator-model.js: the dialog, legend, colours, templates) and one tracker
   (registerTracker: js/indicators.js). Trackers follow the Arr convention: step(i, bar) reads only indexes below i
   and writes index i, so a live tick that replaces the last bar recomputes it from the same base.
   Colours are Pine's named colours (color.green #4CAF50, color.red #FF5252, ...) as slot defaults the user can change.
   Imported once by js/main.js before anything restores a saved layout. Tests: tests/custom-indicators.test.js. */
import { registerKind } from "./indicator-model.js";
import { registerTracker, Arr, hiOf, loOf, smaAt, rmaAt, trueRange } from "./indicators.js";

/** Pine's named colours (v4 and later). */
export const PINE = Object.freeze({ green: "#4caf50", red: "#ff5252", blue: "#2196f3", purple: "#9c27b0", lime: "#00e676",
  gray: "#787b86", orange: "#ff9800", aqua: "#00bcd4", yellow: "#ffeb3b" });
const ON_OFF = [[true, "On", ""], [false, "Off", ""]];
/** Pine's price sources. */
export const SOURCES = Object.freeze([["close", "Close", "close"], ["open", "Open", "open"], ["high", "High", "high"], ["low", "Low", "low"],
  ["hl2", "(H + L)/2", "hl2"], ["hlc3", "(H + L + C)/3", "hlc3"], ["ohlc4", "(O + H + L + C)/4", "ohlc4"], ["hlcc4", "(H + L + C + C)/4", "hlcc4"]]);
export function srcOf(c, s){
  switch(s){
    case "open": return c.open; case "high": return c.high; case "low": return c.low;
    case "hl2": return (c.high + c.low) / 2; case "hlc3": return (c.high + c.low + c.close) / 3;
    case "ohlc4": return (c.open + c.high + c.low + c.close) / 4; case "hlcc4": return (c.high + c.low + 2 * c.close) / 4;
    default: return c.close;
  }
}
/** Pine's ta.ema as ChartDesk's built-in EMA computes it (seeded with the first value, shown from the n-th), over a
    source that may start late or have holes: `e` / `cnt` the arrays of the EMA and of the values it has taken; a missing
    value (Pine's na) leaves both where they were. Writes index i; returns the value shown at i (null while warming up). */
function emaPut(e, cnt, i, v, n){
  const pe = i ? e[i - 1] : null, pc = i ? cnt[i - 1] : 0, k = 2 / (n + 1);
  if(v == null || !Number.isFinite(v)){ e[i] = pe; cnt[i] = pc; }
  else { e[i] = pe == null ? v : v * k + pe * (1 - k); cnt[i] = pc + 1; }
  return cnt[i] >= n ? e[i] : null;
}
/** Pine's ta.wma at i (null when a value in the window is missing). */
function wmaAt(a, i, n){
  if(i - n + 1 < 0) return null;
  let s = 0, w = 0;
  for(let j = i - n + 1, k = 1; j <= i; j++, k++){ const v = a[j]; if(v == null) return null; s += v * k; w += k; }
  return s / w;
}
/** Pine's ta.stdev at i (biased: the population deviation), around `mean` (null: none). */
function stdevAt(a, i, n, mean){
  if(mean == null) return null;
  let q = 0; for(let j = i - n + 1; j <= i; j++) q += (a[j] - mean) ** 2;
  return Math.sqrt(q / n);
}

/* ---------------- Supertrend (KivancOzbilgic, Pine v4) ----------------
   atr = changeATR ? atr(Periods) : sma(tr, Periods); up = src − m·atr, ratcheted up while close[1] > up[1];
   dn = src + m·atr, ratcheted down while close[1] < dn[1]; the trend turns up when close > dn[1], down when close < up[1]
   (the previous bar's bands, as the script compares them). Up trend: the green line under price, down trend: the red one
   over it; a circle and a Buy / Sell label where it turns; the bars' ohlc4 to the line shaded (the "highlighter"). */
class KST extends Arr {
  reset(){ this.keys = ["up", "dn", "buy", "sell", "m"]; this.trT = []; this.trF = []; this.atr = []; this.ub = []; this.db = []; this.tr = [];
           this.o4 = []; this.out = { up: [], dn: [], buy: [], sell: [], m: [] }; }
  step(i, c){
    const { n, m, rma } = this.p, pc = i ? this.closes[i - 1] : null;
    this.trT[i] = trueRange(c, pc);                                   // ta.atr's: the first bar's high − low
    this.trF[i] = pc == null ? null : trueRange(c, pc);               // v4's `tr`: na on the first bar
    const atr = this.atr[i] = rma ? rmaAt(i ? this.atr[i - 1] : null, this.trT, i, n) : smaAt(this.trF, i, n);
    const s = srcOf(c, this.p.src);
    let up = atr == null ? null : s - m * atr, dn = atr == null ? null : s + m * atr;
    const pu = i ? this.ub[i - 1] : null, pd = i ? this.db[i - 1] : null;
    const up1 = pu ?? up, dn1 = pd ?? dn;                             // nz(up[1], up)
    if(up != null && pc != null && up1 != null && pc > up1) up = Math.max(up, up1);
    if(dn != null && pc != null && dn1 != null && pc < dn1) dn = Math.min(dn, dn1);
    let t = i ? this.tr[i - 1] : 1;
    t = t === -1 && dn1 != null && c.close > dn1 ? 1 : t === 1 && up1 != null && c.close < up1 ? -1 : t;
    this.ub[i] = up; this.db[i] = dn; this.tr[i] = t;
    this.o4[i] = (c.open + c.high + c.low + c.close) / 4;
  }
  value(i){
    if(this.atr[i] == null) return null;
    const t = this.tr[i], pt = i ? this.tr[i - 1] : null, up = t === 1 ? this.ub[i] : null, dn = t === 1 ? null : this.db[i];
    return { up, dn, buy: t === 1 && pt === -1 ? up : null, sell: t === -1 && pt === 1 ? dn : null, m: this.o4[i] };
  }
}
registerTracker("kst", KST, { n: 10, m: 3, src: "hl2", rma: true });
registerKind("kst", { name: "Supertrend", short: "Supertrend", group: "custom", place: "overlay", calc: "kst", needs: "hlc",
  keywords: "supertrend super trend atr kivanc ozbilgic buy sell signals custom",
  desc: "KivancOzbilgic's Supertrend: an ATR trailing line with Buy and Sell labels where the trend turns, and the trend shaded.",
  params: [{ key: "n", label: "ATR period", def: 10, min: 1, max: 500, step: 1 },
           { key: "src", label: "Source", type: "select", def: "hl2", options: SOURCES },
           { key: "m", label: "ATR multiplier", def: 3, min: 0.1, max: 50, step: 0.1 },
           { key: "rma", label: "ATR method", type: "select", def: true, options: [[true, "ATR (RMA)", ""], [false, "SMA of true range", "SMA"]] },
           { key: "sig", label: "Buy / Sell labels", type: "select", def: true, options: ON_OFF },
           { key: "hl", label: "Highlighter", type: "select", def: true, options: ON_OFF }],
  args: p => `${p.n} ${p.m}`,
  plots: [{ part: "up", slot: "up" }, { part: "dn", slot: "dn" }],
  slots: [{ id: "up", label: "Up trend", color: PINE.green }, { id: "dn", label: "Down trend", color: PINE.red }],
  tones: ["up"], width: 2,
  calcParams: p => ({ n: p.n, m: p.m, src: p.src, rma: p.rma }),
  fillsFor: p => p.hl ? [{ a: "m", b: "up", slot: "up", alpha: 0.1 }, { a: "m", b: "dn", slot: "dn", alpha: 0.1 }] : [],
  marksFor: p => [{ part: "buy", shape: "circle", slot: "up" }, { part: "sell", shape: "circle", slot: "dn" },
                  ...(p.sig ? [{ part: "buy", shape: "labelup", text: "Buy", slot: "up" }, { part: "sell", shape: "labeldown", text: "Sell", slot: "dn" }] : [])] });

/* ---------------- Cumulative Volume Delta (Ankit_1618, Pine v4) ----------------
   Each bar's volume split by its candle: the body goes to its direction, the wicks half to each side (percent of the
   high − low range); buying and selling are each smoothed by an EMA (cumulation length), their difference the delta
   columns, and the EMA of the larger one the grey "strength wave". A bar with no range has no split (Pine's 0 / 0 = na):
   the EMAs carry over it. */
class ACVD extends Arr {
  reset(){ this.keys = ["buy", "sell", "wave", "cvd"]; this.eb = []; this.cb = []; this.es = []; this.cs = []; this.ew = []; this.cw = [];
           this.v = []; this.out = { buy: [], sell: [], wave: [], cvd: [] }; }
  step(i, c){
    const n = this.p.n, sp = c.high - c.low, vol = c.volume ?? 0;
    let bv = null, sv = null;
    if(sp > 0){
      const uw = c.close > c.open ? c.high - c.close : c.high - c.open, lw = c.close > c.open ? c.open - c.low : c.close - c.low;
      const pb = (sp - (uw + lw)) / sp, half = (uw / sp + lw / sp) / 2;
      bv = c.close > c.open ? (pb + half) * vol : half * vol;
      sv = c.close < c.open ? (pb + half) * vol : half * vol;
    }
    const b = emaPut(this.eb, this.cb, i, bv, n), s = emaPut(this.es, this.cs, i, sv, n);
    const w = b == null || s == null ? null : b > s ? b : s;
    this.v[i] = { b, s, w: emaPut(this.ew, this.cw, i, w, n) };
  }
  value(i){
    const { b, s, w } = this.v[i];
    return b == null || s == null ? null : { buy: b, sell: s, wave: w, cvd: b - s };
  }
}
registerTracker("acvd", ACVD, { n: 14 });
registerKind("acvd", { name: "Cumulative Volume Delta", short: "CVD", group: "custom", place: "pane", calc: "acvd", needs: "hlcv",
  keywords: "cumulative volume delta cvd ankit buying selling pressure volume strength wave custom",
  desc: "Ankit_1618's Cumulative Volume Delta: buying and selling volume estimated from each candle's body and wicks, smoothed, with their difference as columns.",
  params: [{ key: "n", label: "Cumulation length", def: 14, min: 1, max: 500, step: 1 }],
  plots: [{ part: "buy", slot: "buy", alpha: 0.3, fmt: "vol" }, { part: "sell", slot: "sell", alpha: 0.3, fmt: "vol" },
          { part: "wave", slot: "wave", alpha: 0.2, fmt: "vol" },
          { part: "cvd", type: "hist", paint: "sign", slot: "pos", dnSlot: "neg", alpha: 0.39, fmt: "vol", legend: true, name: "Delta" }],
  slots: [{ id: "buy", label: "Buying volume", color: PINE.green }, { id: "sell", label: "Selling volume", color: PINE.red },
          { id: "wave", label: "Strength wave", color: PINE.gray }, { id: "pos", label: "Delta over 0", color: PINE.green },
          { id: "neg", label: "Delta at or under 0", color: PINE.red }],
  tones: ["up"], width: 1, margins: { top: 0.1, bottom: 0.1 },
  fills: [{ a: "buy", b: "sell", slot: "buy", dnSlot: "sell", sign: true, alpha: 0.1 }] });

/* ---------------- MACD Crossover (HPotter) ----------------
   macd = EMA(close, 8) − EMA(close, 16), signal = SMA(macd, 11) (a simple average, not the usual EMA); pos = 1 while the
   MACD is over its signal, −1 under it, else it holds (0 before the first signal): the main chart's bars are coloured
   green / red / blue by it (Pine's barcolor). */
class HPMACD extends Arr {
  reset(){ this.keys = ["signal", "macd", "pos"]; this.ef = []; this.es = []; this.m = []; this.sg = []; this.pos = [];
           this.out = { signal: [], macd: [], pos: [] }; }
  step(i){
    const { f, s, sig } = this.p, v = this.closes[i], a = 2 / (f + 1), b = 2 / (s + 1);
    const ef = this.ef[i] = i ? v * a + this.ef[i - 1] * (1 - a) : v;
    const es = this.es[i] = i ? v * b + this.es[i - 1] * (1 - b) : v;
    const m = this.m[i] = i >= Math.max(f, s) - 1 ? ef - es : null;
    const g = this.sg[i] = smaAt(this.m, i, sig);
    const prev = i ? this.pos[i - 1] : 0;
    this.pos[i] = g != null && m != null && g < m ? 1 : g != null && m != null && g > m ? -1 : prev;
  }
  value(i){ return { signal: this.sg[i], macd: this.m[i], pos: this.pos[i] }; }
}
registerTracker("hpmacd", HPMACD, { f: 8, s: 16, sig: 11 });
registerKind("hpmacd", { name: "MACD Crossover", short: "MACD Crossover", group: "custom", place: "pane", calc: "hpmacd",
  keywords: "macd crossover hpotter signal bar color barcolor custom",
  desc: "HPotter's MACD Crossover: MACD 8 / 16 with an 11-bar simple signal line; the chart's bars turn green above the signal and red below it.",
  params: [{ key: "f", label: "Fast length", def: 8, min: 1, max: 500, step: 1 }, { key: "s", label: "Slow length", def: 16, min: 1, max: 500, step: 1 },
           { key: "sig", label: "Signal length", def: 11, min: 1, max: 500, step: 1 },
           { key: "bars", label: "Colour the bars", type: "select", def: true, options: ON_OFF }],
  args: p => `${p.f} ${p.s} ${p.sig}`,
  plots: [{ part: "signal", slot: "signal", dec: 3 }, { part: "macd", slot: "macd", dec: 3 }],
  slots: [{ id: "signal", label: "Signal", color: PINE.red }, { id: "macd", label: "MACD", color: PINE.blue },
          { id: "bup", label: "Bars over the signal", color: PINE.green }, { id: "bdn", label: "Bars under the signal", color: PINE.red },
          { id: "bmid", label: "Bars before the signal", color: PINE.blue }],
  tones: ["macd"], width: 1, guides: [{ price: 0, style: "dashed", color: PINE.purple }],
  calcParams: p => ({ f: p.f, s: p.s, sig: p.sig }),
  barColor: { part: "pos", param: "bars", slots: { "1": "bup", "-1": "bdn", "0": "bmid" } } });

/* ---------------- Relative Strength Index (TradingView's built-in, Pine v6) ----------------
   rsi = 100 − 100 / (1 + RMA(gain) / RMA(loss)) over `Source` (down = 0: 100, up = 0: 0); 70 / 50 / 30 bands, the
   70–30 band shaded, gradients beyond 70 and 30; a smoothing MA of the RSI (SMA 14 by default; SMA + Bollinger Bands
   adds the bands and their fill); regular divergences (off by default): pivots of the RSI 5 bars left and right, a
   bullish one where the RSI's pivot low is higher than the previous one (5 to 60 bars before) while the low is lower, a
   bearish one the other way round; the line and the Bull / Bear label at the pivot, 5 bars back. */
const LB_L = 5, LB_R = 5, RANGE_LO = 5, RANGE_HI = 60;
class TVRSI extends Arr {
  reset(){
    this.keys = ["rsi", "ma", "bbu", "bbl", "bullV", "bullPV", "bullPB", "bearV", "bearPV", "bearPB"];
    this.out = Object.fromEntries(this.keys.map(k => [k, []]));
    this.src = []; this.g = []; this.l = []; this.ag = []; this.al = []; this.r = []; this.me = []; this.mc = []; this.rv = []; this.vv = [];
    this.lo = []; this.hi = []; this.lastPl = []; this.lastPh = []; this.d = [];
  }
  step(i, c){
    const { n, src, ma, len, mult, div } = this.p;
    const v = this.src[i] = srcOf(c, src), pv = i ? this.src[i - 1] : null, ch = pv == null ? null : v - pv;
    this.g[i] = ch == null ? null : Math.max(ch, 0); this.l[i] = ch == null ? null : -Math.min(ch, 0);
    const up = this.ag[i] = rmaAt(i ? this.ag[i - 1] : null, this.g, i, n), dn = this.al[i] = rmaAt(i ? this.al[i - 1] : null, this.l, i, n);
    const r = this.r[i] = up == null || dn == null ? null : dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn);
    this.lo[i] = c.low; this.hi[i] = c.high;
    let m = null;
    if(ma === "sma" || ma === "bb") m = smaAt(this.r, i, len);
    else if(ma === "ema") m = emaPut(this.me, this.mc, i, r, len);
    else if(ma === "rma") m = this.me[i] = rmaAt(i ? this.me[i - 1] : null, this.r, i, len);
    else if(ma === "wma") m = wmaAt(this.r, i, len);
    else if(ma === "vwma"){
      this.rv[i] = r == null ? null : r * (c.volume ?? 0); this.vv[i] = c.volume ?? 0;
      const a = smaAt(this.rv, i, len), b = smaAt(this.vv, i, len); m = a == null || !b ? null : a / b;
    }
    const sd = ma === "bb" ? stdevAt(this.r, i, len, m) : null;
    const d = this.d[i] = { ma: m, bbu: sd == null ? null : m + sd * mult, bbl: sd == null ? null : m - sd * mult,
                            bullV: null, bullPV: null, bullPB: null, bearV: null, bearPV: null, bearPB: null };
    // ta.pivotlow / pivothigh(rsi, 5, 5): the value 5 bars back under (over) the 5 before it, not over (under) the 5 after
    const cI = i - LB_R;
    let pl = false, ph = false;
    if(div && cI - LB_L >= 0 && this.r[cI] != null){
      const x = this.r[cI]; pl = ph = true;
      for(let j = cI - LB_L; j <= i; j++){
        if(j === cI) continue;
        const y = this.r[j]; if(y == null){ pl = ph = false; break; }
        if(j < cI){ if(y <= x) pl = false; if(y >= x) ph = false; }
        else { if(y < x) pl = false; if(y > x) ph = false; }
      }
    }
    const lpl = i ? this.lastPl[i - 1] : null, lph = i ? this.lastPh[i - 1] : null;
    this.lastPl[i] = pl ? i : lpl; this.lastPh[i] = ph ? i : lph;
    // _inRange(plFound[1]): the bars since the previous pivot's bar, counted from the bar before this one
    if(pl && lpl != null){
      const bars = i - 1 - lpl, k = lpl - LB_R;
      if(bars >= RANGE_LO && bars <= RANGE_HI && this.r[cI] > this.r[k] && this.lo[cI] < this.lo[k]){ d.bullV = this.r[cI]; d.bullPV = this.r[k]; d.bullPB = i - lpl; }
    }
    if(ph && lph != null){
      const bars = i - 1 - lph, k = lph - LB_R;
      if(bars >= RANGE_LO && bars <= RANGE_HI && this.r[cI] < this.r[k] && this.hi[cI] > this.hi[k]){ d.bearV = this.r[cI]; d.bearPV = this.r[k]; d.bearPB = i - lph; }
    }
  }
  value(i){ const r = this.r[i]; return r == null ? null : { rsi: r, ...this.d[i] }; }
}
registerTracker("rsitv", TVRSI, { n: 14, src: "close", ma: "sma", len: 14, mult: 2, div: false });
const MA_TYPES = [["none", "None", ""], ["sma", "SMA", "SMA"], ["bb", "SMA + Bollinger Bands", "SMA+BB"], ["ema", "EMA", "EMA"],
                  ["rma", "SMMA (RMA)", "RMA"], ["wma", "WMA", "WMA"], ["vwma", "VWMA", "VWMA"]];
const rsiPlots = p => [{ part: "rsi", slot: "main", dec: 2, last: true },
                       ...(p.ma !== "none" ? [{ part: "ma", slot: "ma", dec: 2 }] : []),
                       ...(p.ma === "bb" ? [{ part: "bbu", slot: "bb", dec: 2 }, { part: "bbl", slot: "bb", dec: 2 }] : [])];
registerKind("rsitv", { name: "Relative Strength Index", short: "RSI", group: "custom", place: "pane", calc: "rsitv", needs: "close",
  keywords: "rsi relative strength index momentum overbought oversold divergence smoothing tradingview custom",
  desc: "TradingView's RSI: 70 / 30 bands with gradient fills, an RSI-based moving average and optional regular divergences.",
  params: [{ key: "n", label: "RSI length", def: 14, min: 1, max: 500, step: 1 },
           { key: "src", label: "Source", type: "select", def: "close", options: SOURCES },
           { key: "ma", label: "Smoothing type", type: "select", def: "sma", options: MA_TYPES },
           { key: "len", label: "Smoothing length", def: 14, min: 1, max: 500, step: 1 },
           { key: "mult", label: "BB standard deviation", def: 2, min: 0.001, max: 50, step: 0.5 },
           { key: "div", label: "Divergences", type: "select", def: false, options: ON_OFF }],
  args: p => `${p.n}`,
  plots: rsiPlots({ ma: "sma" }), plotsFor: rsiPlots,
  slots: [{ id: "main", label: "RSI", color: "#7e57c2" }, { id: "ma", label: "RSI-based MA", color: PINE.yellow },
          { id: "bb", label: "Bollinger Bands", color: PINE.green }, { id: "ob", label: "Overbought gradient", color: PINE.green },
          { id: "os", label: "Oversold gradient", color: PINE.red }, { id: "bull", label: "Bullish divergence", color: PINE.green },
          { id: "bear", label: "Bearish divergence", color: PINE.red }],
  tones: ["rsi"], width: 1, margins: { top: 0.1, bottom: 0.1 },
  guides: [{ price: 70, style: "dashed", color: PINE.gray }, { price: 50, style: "dashed", color: PINE.gray, alpha: 0.5 }, { price: 30, style: "dashed", color: PINE.gray }],
  shade: { hi: 70, lo: 30, alpha: 0.1, grad: { over: "ob", under: "os" } },
  calcParams: p => ({ n: p.n, src: p.src, ma: p.ma, len: p.len, mult: p.mult, div: p.div }),
  fillsFor: p => p.ma === "bb" ? [{ a: "bbu", b: "bbl", slot: "bb", alpha: 0.1 }] : [],
  segsFor: p => p.div ? [{ part: "bullV", back: LB_R, from: "bullPV", fromBack: "bullPB", slot: "bull", width: 2 },
                         { part: "bearV", back: LB_R, from: "bearPV", fromBack: "bearPB", slot: "bear", width: 2 }] : [],
  marksFor: p => p.div ? [{ part: "bullV", back: LB_R, shape: "labelup", text: "Bull", slot: "bull" },
                          { part: "bearV", back: LB_R, shape: "labeldown", text: "Bear", slot: "bear" }] : [] });

/* ---------------- CM_Williams_Vix_Fix (ChrisMoody) ----------------
   wvf = (highest(close, pd) − low) / highest(close, pd) × 100; upper band = SMA(wvf, bbl) + mult × stdev(wvf, bbl)
   (biased); range high = highest(wvf, lb) × ph, range low = lowest(wvf, lb) × pl. A bar is lime where wvf ≥ the upper
   band or ≥ the range high, else grey. The range lines (orange) and the upper band (aqua) are off by default, as in the
   script. Two histogram parts, one empty at each bar; `w` is the value itself (a line that draws nothing: the legend). */
class WVF extends Arr {
  reset(){ this.keys = ["w", "hot", "base", "ub", "rh", "rl"]; this.w = []; this.ubv = []; this.rhv = []; this.rlv = [];
           this.out = Object.fromEntries(this.keys.map(k => [k, []])); }
  step(i, c){
    const { pd, bbl, mult, lb, ph, pl } = this.p;
    let w = null;
    if(i >= pd - 1){ const hc = hiOf(this.closes, i - pd + 1, i); w = hc > 0 ? (hc - c.low) / hc * 100 : null; }
    this.w[i] = w;
    const mid = smaAt(this.w, i, bbl), sd = stdevAt(this.w, i, bbl, mid);
    this.ubv[i] = sd == null ? null : mid + mult * sd;
    const ok = i - lb + 1 >= pd - 1;
    this.rhv[i] = ok ? hiOf(this.w, i - lb + 1, i) * ph : null;
    this.rlv[i] = ok ? loOf(this.w, i - lb + 1, i) * pl : null;
  }
  value(i){
    const w = this.w[i]; if(w == null) return null;
    const ub = this.ubv[i], rh = this.rhv[i], hot = (ub != null && w >= ub) || (rh != null && w >= rh);
    return { w, hot: hot ? w : null, base: hot ? null : w, ub, rh, rl: this.rlv[i] };
  }
}
registerTracker("cmwvf", WVF, { pd: 22, bbl: 20, mult: 2, lb: 50, ph: 0.85, pl: 1.01 });
const wvfPlots = p => [{ part: "w", slot: "hot", hide: true, dec: 2 },
                       ...(p.hp ? [{ part: "rh", slot: "range", lw: 4, dec: 2, legend: false }, { part: "rl", slot: "range", lw: 4, dec: 2, legend: false }] : []),
                       { part: "hot", type: "hist", paint: "slot", slot: "hot" }, { part: "base", type: "hist", paint: "slot", slot: "base" },
                       ...(p.sd ? [{ part: "ub", slot: "ub", lw: 3, dec: 2, legend: false }] : [])];
registerKind("cmwvf", { name: "CM_Williams_Vix_Fix", short: "CM_Williams_Vix_Fix", group: "custom", place: "pane", calc: "cmwvf", needs: "hlc",
  keywords: "williams vix fix wvf cm chris moody bottom fear volatility custom",
  desc: "ChrisMoody's Williams Vix Fix: how far the low sits under the highest close of the last 22 bars. Lime bars are over the upper Bollinger band or the percentile high (market bottoms).",
  params: [{ key: "pd", label: "Lookback period standard deviation high", def: 22, min: 1, max: 500, step: 1 },
           { key: "bbl", label: "Bollinger Band length", def: 20, min: 1, max: 500, step: 1 },
           { key: "mult", label: "Bollinger Band standard deviation up", def: 2, min: 1, max: 5, step: 0.1 },
           { key: "lb", label: "Lookback period percentile high", def: 50, min: 1, max: 500, step: 1 },
           { key: "ph", label: "Highest percentile (0.90 = 90%)", def: 0.85, min: 0.01, max: 2, step: 0.01 },
           { key: "pl", label: "Lowest percentile (1.10 = 90%)", def: 1.01, min: 0.01, max: 2, step: 0.01 },
           { key: "hp", label: "Show high range", type: "select", def: false, options: ON_OFF },
           { key: "sd", label: "Show standard deviation line", type: "select", def: false, options: ON_OFF }],
  args: p => `${p.pd} ${p.bbl} ${p.mult} ${p.lb} ${p.ph} ${p.pl}`,
  plots: wvfPlots({}), plotsFor: wvfPlots,
  slots: [{ id: "hot", label: "Signal bars", color: PINE.lime }, { id: "base", label: "Other bars", color: PINE.gray },
          { id: "range", label: "Range high / low", color: PINE.orange }, { id: "ub", label: "Upper band", color: PINE.aqua }],
  tones: ["sma20"], width: 1, margins: { top: 0.1, bottom: 0 },
  calcParams: p => ({ pd: p.pd, bbl: p.bbl, mult: p.mult, lb: p.lb, ph: p.ph, pl: p.pl }) });

export const CUSTOM_KINDS = Object.freeze(["kst", "acvd", "hpmacd", "rsitv", "cmwvf"]);
