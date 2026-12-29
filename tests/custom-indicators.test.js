/* Local addition: the user's own TradingView indicators (js/custom-indicators.js), each against its Pine script written
   out line by line here (Pine's na as NaN: a comparison with it is false, max / min with it is na), a live tick against
   a full recompute, and what each draws on the chart (labels, fills, gradients, the bars MACD Crossover colours). */
import { CUSTOM_KINDS, PINE } from "../js/custom-indicators.js";
import { kindOf, dialogGroups, pickTone, plotsOf, newInstance, normInstance, noneOk } from "../js/indicator-model.js";
import { track, updateLast } from "../js/indicators.js";
import { createChartView } from "../js/chart.js";
import { mergeLive } from "../js/candles.js";
import { fakeLwc, frames, model, bars, paneOf } from "./chart.test.js";
import { IV_MAIN } from "../js/state.js";
import { pal } from "./css-tokens.js";

const NA = NaN, na = v => v == null || Number.isNaN(v);
const nz = (v, d) => na(v) ? d : v;
/** A seeded random walk with volume (long enough for pivots, divergences and every trend turn). */
function walk(n, seed = 7){
  let s = seed, p = 100;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return bars(n).map((b, i) => {
    const o = p, c = Math.max(5, o + (rnd() - 0.5) * 4 + 1.5 * Math.sin(i / 23));
    const hi = Math.max(o, c) + rnd() * 1.5, lo = Math.min(o, c) - rnd() * 1.5;
    p = c;
    return { ...b, open: o, high: hi, low: lo, close: c, volume: Math.round(500 + rnd() * 2000) };
  });
}
const col = (tr, k) => tr.vals[k];
/** Tracker values vs reference values (NaN / null both "no value"). */
function same(a, got, want, label, tol = 1e-9){
  for(let i = 0; i < want.length; i++){
    const g = got[i], w = want[i];
    if(na(w)){ a.ok(na(g), `${label} at ${i}: no value (got ${g})`); continue; }
    a.near(g, w, tol * Math.max(1, Math.abs(w)), `${label} at ${i}`);
  }
}
// Pine's built-ins as the scripts use them
const smaP = (a, i, n) => { if(i < n - 1) return NA; let s = 0; for(let j = i - n + 1; j <= i; j++) s += a[j]; return s / n; };   // NaN in, NaN out
const rmaP = (src, n) => { const out = []; for(let i = 0; i < src.length; i++) out[i] = na(out[i - 1]) ? smaP(src, i, n) : (src[i] + (n - 1) * out[i - 1]) / n; return out; };
/** Chartbook's EMA convention (the built-in EMA's): seeded with the first value, shown from the n-th; na skipped. */
const emaP = (src, n) => { const k = 2 / (n + 1), out = []; let e = NA, c = 0;
  for(let i = 0; i < src.length; i++){ if(!na(src[i])){ e = na(e) ? src[i] : src[i] * k + e * (1 - k); c++; } out[i] = c >= n ? e : NA; } return out; };
const stdevP = (a, i, n) => { const m = smaP(a, i, n); if(na(m)) return NA; let q = 0; for(let j = i - n + 1; j <= i; j++) q += (a[j] - m) ** 2; return Math.sqrt(q / n); };
const highest = (a, i, n) => { if(i < n - 1) return NA; let m = -Infinity; for(let j = i - n + 1; j <= i; j++){ if(na(a[j])) return NA; m = Math.max(m, a[j]); } return m; };
const lowest = (a, i, n) => { if(i < n - 1) return NA; let m = Infinity; for(let j = i - n + 1; j <= i; j++){ if(na(a[j])) return NA; m = Math.min(m, a[j]); } return m; };
const trOf = (cs, i, handle) => i ? Math.max(cs[i].high - cs[i].low, Math.abs(cs[i].high - cs[i - 1].close), Math.abs(cs[i].low - cs[i - 1].close)) : handle ? cs[i].high - cs[i].low : NA;

/** KivancOzbilgic's Supertrend, as written. */
function supertrendPine(cs, Periods = 10, Multiplier = 3, changeATR = true){
  const N = cs.length, trT = cs.map((_, i) => trOf(cs, i, true)), trF = cs.map((_, i) => trOf(cs, i, false));
  const atrR = rmaP(trT, Periods), atr = cs.map((_, i) => changeATR ? atrR[i] : smaP(trF, i, Periods));
  const up = [], dn = [], trend = [], o = { up: [], dn: [], buy: [], sell: [] };
  for(let i = 0; i < N; i++){
    const c = cs[i], src = (c.high + c.low) / 2, c1 = i ? cs[i - 1].close : NA;
    let u = src - Multiplier * atr[i]; const u1 = nz(up[i - 1], u);
    u = c1 > u1 ? (na(u) || na(u1) ? NA : Math.max(u, u1)) : u;
    let d = src + Multiplier * atr[i]; const d1 = nz(dn[i - 1], d);
    d = c1 < d1 ? (na(d) || na(d1) ? NA : Math.min(d, d1)) : d;
    up[i] = u; dn[i] = d;
    let t = 1; t = nz(trend[i - 1], t);
    t = t === -1 && c.close > d1 ? 1 : t === 1 && c.close < u1 ? -1 : t;
    trend[i] = t;
    o.up[i] = t === 1 ? u : NA; o.dn[i] = t === 1 ? NA : d;
    o.buy[i] = t === 1 && trend[i - 1] === -1 ? u : NA; o.sell[i] = t === -1 && trend[i - 1] === 1 ? d : NA;
  }
  return o;
}
/** Ankit_1618's Cumulative Volume Delta, as written. */
function cvdPine(cs, len = 14){
  const buy = [], sell = [];
  cs.forEach((c, i) => {
    const upper = c.close > c.open ? c.high - c.close : c.high - c.open, lower = c.close > c.open ? c.open - c.low : c.close - c.low;
    const spread = c.high - c.low, body = spread - (upper + lower);
    const pu = upper / spread, pl = lower / spread, pb = body / spread;        // 0 / 0: NaN, as Pine's na
    buy[i] = c.close > c.open ? (pb + (pu + pl) / 2) * c.volume : ((pu + pl) / 2) * c.volume;
    sell[i] = c.close < c.open ? (pb + (pu + pl) / 2) * c.volume : ((pu + pl) / 2) * c.volume;
  });
  const cb = emaP(buy, len), cs2 = emaP(sell, len);
  const wave = cb.map((b, i) => na(b) || na(cs2[i]) ? NA : b > cs2[i] ? b : cs2[i]);
  return { buy: cb, sell: cs2, wave: emaP(wave, len), cvd: cb.map((b, i) => b - cs2[i]) };
}
/** HPotter's MACD Crossover, as written. */
function macdxPine(cs, fastLength = 8, slowLength = 16, signalLength = 11){
  const close = cs.map(c => c.close);
  const fast = emaP(close, fastLength), slow = emaP(close, slowLength);
  const macd = close.map((_, i) => fast[i] - slow[i]), signal = macd.map((_, i) => smaP(macd, i, signalLength)), pos = [];
  for(let i = 0; i < cs.length; i++) pos[i] = signal[i] < macd[i] ? 1 : signal[i] > macd[i] ? -1 : nz(pos[i - 1], 0);
  return { macd, signal, pos };
}
/** TradingView's RSI (v6), as written: the RSI, its smoothing MA and the regular divergences. */
function rsiPine(cs, { len = 14, ma = "sma", maLen = 14, mult = 2 } = {}){
  const src = cs.map(c => c.close), N = cs.length;
  const change = src.map((v, i) => i ? v - src[i - 1] : NA);
  const upS = rmaP(change.map(c => na(c) ? NA : Math.max(c, 0)), len), dnS = rmaP(change.map(c => na(c) ? NA : -Math.min(c, 0)), len);
  const rsi = upS.map((u, i) => na(u) || na(dnS[i]) ? NA : dnS[i] === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / dnS[i]));
  const wma = i => { if(i < maLen - 1) return NA; let s = 0, w = 0; for(let k = 1; k <= maLen; k++){ const v = rsi[i - maLen + k]; s += v * k; w += k; } return s / w; };
  const vw = rsi.map((r, i) => r * cs[i].volume), vol = cs.map(c => c.volume);
  const rm = rmaP(rsi, maLen), em = emaP(rsi, maLen);
  const sm = rsi.map((_, i) => ma === "sma" || ma === "bb" ? smaP(rsi, i, maLen) : ma === "ema" ? em[i] : ma === "rma" ? rm[i] : ma === "wma" ? wma(i)
                                  : ma === "vwma" ? smaP(vw, i, maLen) / smaP(vol, i, maLen) : NA);
  const sd = rsi.map((_, i) => ma === "bb" ? stdevP(rsi, i, maLen) * mult : NA);
  // ta.pivotlow / pivothigh (rsi, 5, 5)
  const pivot = (i, low) => { const c = i - 5; if(c - 5 < 0) return false; const x = rsi[c]; if(na(x)) return false;
    for(let j = c - 5; j <= i; j++){ if(j === c) continue; const y = rsi[j]; if(na(y)) return false;
      if(low ? (j < c ? y <= x : y < x) : (j < c ? y >= x : y > x)) return false; } return true; };
  const pl = [], ph = [], bull = [], bear = [];
  const valuewhen = (cond, src2, i, occ) => { let k = 0; for(let j = i; j >= 0; j--) if(cond[j]){ if(k === occ) return src2[j]; k++; } return NA; };
  const barssince = (cond, i) => { for(let j = i; j >= 0; j--) if(cond[j]) return i - j; return NA; };
  const plPrev = [], phPrev = [], rsiLBR = [], lowLBR = [], highLBR = [];
  for(let i = 0; i < N; i++){
    pl[i] = pivot(i, true); ph[i] = pivot(i, false);
    rsiLBR[i] = i >= 5 ? rsi[i - 5] : NA; lowLBR[i] = i >= 5 ? cs[i - 5].low : NA; highLBR[i] = i >= 5 ? cs[i - 5].high : NA;
    plPrev[i] = i ? pl[i - 1] : false; phPrev[i] = i ? ph[i - 1] : false;
    const inR = cond => { const b = barssince(cond, i); return 5 <= b && b <= 60; };
    bull[i] = lowLBR[i] < valuewhen(pl, lowLBR, i, 1) && rsiLBR[i] > valuewhen(pl, rsiLBR, i, 1) && inR(plPrev) && pl[i];
    bear[i] = highLBR[i] > valuewhen(ph, highLBR, i, 1) && rsiLBR[i] < valuewhen(ph, rsiLBR, i, 1) && inR(phPrev) && ph[i];
  }
  return { rsi, ma: sm, bbu: sm.map((m, i) => m + sd[i]), bbl: sm.map((m, i) => m - sd[i]), bull, bear, pl, ph, rsiLBR,
           prevPl: i => valuewhen(pl, rsiLBR, i, 1), prevPh: i => valuewhen(ph, rsiLBR, i, 1) };
}
/** ChrisMoody's CM_Williams_Vix_Fix, as written. */
function wvfPine(cs, pd = 22, bbl = 20, mult = 2, lb = 50, ph = 0.85, pl = 1.01){
  const close = cs.map(c => c.close);
  const wvf = cs.map((c, i) => { const h = highest(close, i, pd); return (h - c.low) / h * 100; });
  return cs.map((_, i) => {
    const upperBand = smaP(wvf, i, bbl) + mult * stdevP(wvf, i, bbl), rangeHigh = highest(wvf, i, lb) * ph, rangeLow = lowest(wvf, i, lb) * pl;
    return { wvf: wvf[i], upperBand, rangeHigh, rangeLow, lime: wvf[i] >= upperBand || wvf[i] >= rangeHigh };
  });
}

/** A fake primitive target whose context records calls and answers measureText / createLinearGradient. */
const target = () => {
  const log = [];
  const ctx = new Proxy({ log }, { get: (o, k) => k in o ? o[k]
    : k === "measureText" ? s => ({ width: String(s).length * 6 })
    : k === "createLinearGradient" ? (...args) => { const g = { stops: [], addColorStop(p, c){ this.stops.push([p, c]); } }; log.push(["createLinearGradient", ...args, g]); return g; }
    : (...args) => { log.push([k, ...args]); },
    set: (o, k, v) => { o[k] = v; log.push(["set " + String(k), v]); return true; } });
  return { log, ctx, useBitmapCoordinateSpace: fn => fn({ context: ctx, bitmapSize: { width: 4000, height: 600 }, horizontalPixelRatio: 1, verticalPixelRatio: 1 }) };
};
function view(indicators, candles){
  const raf = frames(), f = fakeLwc({ raf });
  const m = model({ indicators, candles, ind: { vol: false, events: false } });
  const H = { main: { id: "main" }, pane: key => ({ id: "pane-" + key, hidden: true, classList: { add(){}, remove(){} } }), order(){}, release(){} };
  const v = createChartView({ hosts: H, model: m, handlers: {}, lwc: f.lwc, raf, palette: (th, sc) => pal(th, sc) });
  v.setData({ prec: 2, range: "fit" }); raf.flush();
  const chart = f.charts.filter(c => !c.removed)[0];
  return { raf, f, m, v, chart };
}
const inst = (id, kind, params = {}) => ({ ...newInstance(kind, []), id, params: { ...newInstance(kind, []).params, ...params } });

export default function(t){
  t.test("local: the five kinds are in 'My indicators' with their trackers and the scripts' defaults", a => {
    a.eq(CUSTOM_KINDS.join(), "kst,acvd,hpmacd,rsitv,cmwvf");
    const g = dialogGroups("", []).find(x => x.id === "custom");
    a.eq(g?.label, "My indicators"); a.eq(g.kinds.map(k => k.id).sort().join(), [...CUSTOM_KINDS].sort().join());
    for(const id of CUSTOM_KINDS) a.ok(track(id, walk(5)), id + " has a tracker");
    a.eq(JSON.stringify(newInstance("kst", []).params), '{"n":10,"src":"hl2","m":3,"rma":true,"sig":true,"hl":true}');
    a.eq(JSON.stringify(newInstance("hpmacd", []).params), '{"f":8,"s":16,"sig":11,"bars":true}');
    a.eq(JSON.stringify(newInstance("rsitv", []).params), '{"n":14,"src":"close","ma":"sma","len":14,"mult":2,"div":false}');
    a.eq(JSON.stringify(newInstance("cmwvf", []).params), '{"pd":22,"bbl":20,"mult":2,"lb":50,"ph":0.85,"pl":1.01,"hp":false,"sd":false}');
    a.eq(newInstance("acvd", []).params.n, 14);
    a.eq(kindOf("kst").place, "overlay"); for(const id of ["acvd", "hpmacd", "rsitv", "cmwvf"]) a.eq(kindOf(id).place, "pane", id);
    a.ok(dialogGroups("vix fix", []).some(x => x.kinds.some(k => k.id === "cmwvf")), "found by search");
  });

  t.test("local: Supertrend equals KivancOzbilgic's script (both ATR methods): lines, trend turns, Buy / Sell", a => {
    const cs = walk(900);
    for(const rma of [true, false]){
      const tr = track("kst", cs, { n: 10, m: 3, src: "hl2", rma }), ref = supertrendPine(cs, 10, 3, rma);
      for(const k of ["up", "dn", "buy", "sell"]) same(a, col(tr, k), ref[k], `${k} (${rma ? "RMA" : "SMA"})`);
      const buys = ref.buy.filter(x => !na(x)).length, sells = ref.sell.filter(x => !na(x)).length;
      a.ok(buys >= 5 && sells >= 5, `turns both ways (${buys} Buy, ${sells} Sell)`);
      a.near(col(tr, "m")[500], (cs[500].open + cs[500].high + cs[500].low + cs[500].close) / 4, 1e-12, "ohlc4 for the highlighter");
    }
  });

  t.test("local: Cumulative Volume Delta equals Ankit_1618's script; a bar with no range is skipped by the EMAs", a => {
    const cs = walk(400);
    cs[200] = { ...cs[200], high: cs[200].close, low: cs[200].close, open: cs[200].close };          // high = low: 0 / 0
    const tr = track("acvd", cs, { n: 14 }), ref = cvdPine(cs, 14);
    for(const k of ["buy", "sell", "wave", "cvd"]) same(a, col(tr, k), ref[k], k);
    a.near(col(tr, "buy")[200], col(tr, "buy")[199], 0, "carried over the bar with no range");
    const c = { open: 10, high: 14, low: 8, close: 13, volume: 600 };                               // by hand: body 3, wicks 1 and 2
    const one = track("acvd", [{ ...bars(1)[0], ...c }], { n: 1 }).vals;
    a.near(one.buy[0], (3 / 6 + (1 / 6 + 2 / 6) / 2) * 600, 1e-9, "up bar: the body and half the wicks buy");
    a.near(one.sell[0], ((1 / 6 + 2 / 6) / 2) * 600, 1e-9, "the other half of the wicks sell");
  });

  t.test("local: MACD Crossover equals HPotter's script: EMA 8 / 16, SMA 11 signal, the bar colour state", a => {
    const cs = walk(500), tr = track("hpmacd", cs, { f: 8, s: 16, sig: 11 }), ref = macdxPine(cs);
    // the MACD is shown from the slow EMA's 16th bar, as Chartbook's EMAs are
    same(a, col(tr, "macd").slice(15), ref.macd.slice(15), "macd");
    same(a, col(tr, "signal"), ref.signal.map((v, i) => i < 15 + 10 ? NA : v), "signal");
    const pos = col(tr, "pos");
    for(let i = 25; i < cs.length; i++) a.eq(pos[i], ref.pos[i], "pos at " + i);
    a.ok(pos.slice(0, 25).every(p => p === 0), "0 (blue) before the first signal");
    a.ok(pos.includes(1) && pos.includes(-1), "both colours");
  });

  t.test("local: RSI equals TradingView's v6 script: the RSI, each smoothing type, the Bollinger Bands, the divergences", a => {
    const cs = walk(1500, 11);
    for(const ma of ["sma", "ema", "rma", "wma", "vwma", "bb"]){
      const tr = track("rsitv", cs, { n: 14, src: "close", ma, len: 14, mult: 2, div: false }), ref = rsiPine(cs, { ma });
      same(a, col(tr, "rsi"), ref.rsi, "rsi " + ma);
      same(a, col(tr, "ma"), ref.ma, "ma " + ma);
      if(ma === "bb"){ same(a, col(tr, "bbu"), ref.bbu, "bb upper"); same(a, col(tr, "bbl"), ref.bbl, "bb lower"); }
    }
    const tr = track("rsitv", cs, { n: 14, src: "close", ma: "sma", len: 14, mult: 2, div: true }), ref = rsiPine(cs);
    const V = col(tr, "bullV"), PV = col(tr, "bullPV"), PB = col(tr, "bullPB"), BV = col(tr, "bearV"), BPV = col(tr, "bearPV"), BPB = col(tr, "bearPB");
    let bulls = 0, bears = 0;
    for(let i = 0; i < cs.length; i++){
      a.eq(V[i] != null, !!ref.bull[i], "bullish at " + i); a.eq(BV[i] != null, !!ref.bear[i], "bearish at " + i);
      if(ref.bull[i]){ bulls++; a.near(V[i], ref.rsiLBR[i], 1e-9); a.near(PV[i], ref.prevPl(i), 1e-9, "from the previous pivot low");
                       a.near(PV[i], ref.rsiLBR[i - PB[i]], 1e-9, "which is PB bars back"); }
      if(ref.bear[i]){ bears++; a.near(BV[i], ref.rsiLBR[i], 1e-9); a.near(BPV[i], ref.prevPh(i), 1e-9); a.near(BPV[i], ref.rsiLBR[i - BPB[i]], 1e-9); }
    }
    a.ok(bulls >= 2 && bears >= 2, `divergences both ways (${bulls} bullish, ${bears} bearish)`);
    a.ok(col(track("rsitv", cs, { div: false }), "bullV").every(v => v == null), "off: none");
  });

  t.test("local: CM_Williams_Vix_Fix equals ChrisMoody's script: lime and grey bars, the upper band, the range high and low", a => {
    const cs = walk(600, 3), tr = track("cmwvf", cs), ref = wvfPine(cs);
    same(a, col(tr, "w"), ref.map(r => r.wvf), "wvf");
    same(a, col(tr, "ub"), ref.map(r => r.upperBand), "upper band");
    same(a, col(tr, "rh"), ref.map(r => r.rangeHigh), "range high");
    same(a, col(tr, "rl"), ref.map(r => r.rangeLow), "range low");
    let lime = 0;
    ref.forEach((r, i) => { if(na(r.wvf)) return; if(r.lime) lime++;
      a.ok(r.lime ? col(tr, "hot")[i] === r.wvf && col(tr, "base")[i] == null : col(tr, "base")[i] === r.wvf && col(tr, "hot")[i] == null, "one part at " + i); });
    a.ok(lime > 5 && lime < 400, `some lime bars (${lime})`);
    a.eq(plotsOf({ kind: "cmwvf", params: {} }).filter(p => (p.type || "line") === "line" && !p.hide).length, 0, "range and band lines off by default");
    a.eq(plotsOf({ kind: "cmwvf", params: { hp: true, sd: true } }).filter(p => (p.type || "line") === "line" && !p.hide).map(p => p.lw).join(), "4,4,3", "on: orange 4 px, aqua 3 px");
  });

  t.test("local: a live tick (the last bar replaced, then one appended) gives what a full recompute gives", a => {
    for(const [id, p] of [["kst", {}], ["kst", { rma: false }], ["acvd", {}], ["hpmacd", {}], ["rsitv", { ma: "bb", div: true }], ["rsitv", { ma: "vwma" }], ["cmwvf", {}]]){
      const cs = walk(400, 5), tr = track(id, cs.slice(0, 399), p);
      const last = { ...cs[398], close: cs[398].close - 3, low: cs[398].low - 4 };
      updateLast(tr, last); updateLast(tr, cs[399]);
      const full = track(id, [...cs.slice(0, 398), last, cs[399]], p);
      a.eq(JSON.stringify(tr.vals), JSON.stringify(full.vals), id + " " + JSON.stringify(p));
    }
  });

  t.test("local: Supertrend on the chart: green and red 2 px lines, circles and Buy / Sell labels at the turns, the trend shaded", a => {
    const cs = walk(300), I = inst("s1", "kst"), { v, chart, raf } = view([I], cs);
    const lines = chart.series.filter(s => s.kind === "Line");
    a.eq(lines.length, 2); a.eq(lines.map(s => s.options.color).join(), `${PINE.green},${PINE.red}`); a.ok(lines.every(s => s.options.lineWidth === 2), "2 px");
    const prim = v.indicatorPrimitive("s1"), s = prim.spec();
    a.eq(s.marks.map(m => `${m.shape}:${m.text}`).join(), "circle:,circle:,labelup:Buy,labeldown:Sell");
    a.eq(s.fills.length, 2); a.ok(s.fills.every(f => /,\s*0\.1\)$/.test(f.up)), "10% fills: " + s.fills[0].up);
    chart.timeScale().setVisibleLogicalRange({ from: 0, to: 299 }); raf.flush();
    const T2 = target(); prim.renderers().normal.draw(T2);
    const texts = T2.log.filter(c => c[0] === "fillText").map(c => c[1]), ref = supertrendPine(cs);
    a.eq(texts.filter(x => x === "Buy").length, ref.buy.filter(x => !na(x)).length, "a Buy label per turn up");
    a.eq(texts.filter(x => x === "Sell").length, ref.sell.filter(x => !na(x)).length, "a Sell label per turn down");
    a.eq(T2.log.filter(c => c[0] === "arc").length, texts.length, "and a circle each");
    const T1 = target(); prim.renderers().bottom.draw(T1); a.ok(T1.log.some(c => c[0] === "fill"), "the highlighter");
    I.params = { ...I.params, sig: false, hl: false }; v.syncIndicators?.();
    a.eq(prim.spec().marks.length, 2, "labels off: the circles stay"); a.eq(prim.spec().fills.length, 0, "highlighter off");
    v.dispose();
  });

  t.test("local: MACD Crossover colours the main chart's candles green / red / blue by its state, live too, and stops when off", a => {
    const cs = walk(300), I = inst("m1", "hpmacd"), { v, chart, m } = view([I], cs);
    const main = chart.series.find(s => s.kind === "Candlestick"), ref = macdxPine(cs);
    const want = i => ref.pos[i] === 1 ? PINE.green : ref.pos[i] === -1 ? PINE.red : PINE.blue;
    for(let i = 26; i < 300; i++){ const p = main.data[i]; a.eq(p.color, want(i), "body at " + i); a.eq(p.wickColor, want(i)); a.eq(p.borderColor, want(i)); }
    a.eq(main.data[3].color, PINE.blue, "blue before the signal");
    const guide = chart.series.find(s => s.kind === "Line" && s.lines?.length)?.lines?.[0];
    a.eq(guide?.options.color, PINE.purple, "the purple zero line");
    // a live tick that turns the state: the last candle follows
    const l = m.candles[299], up = ref.pos[299] !== 1, b = { ...l, close: l.close + (up ? 60 : -60), high: l.high + 60, low: l.low - 60 };
    v.tickBars(mergeLive(m.candles, [b]));
    a.eq(main.data[299].color, up ? PINE.green : PINE.red, "the ticked bar's colour");
    I.params = { ...I.params, bars: false }; v.syncIndicators?.();
    a.ok(main.data.every(p => p.color !== PINE.blue), "off: the theme's candles again");
    v.dispose();
  });

  t.test("local: None on a bar colour: those bars keep the chart's own colours (Pine's barcolor(na)); only a bar colour takes it", a => {
    const cs = walk(300), I = { ...inst("m1", "hpmacd"), colors: { bdn: "none" } }, { v, chart } = view([I], cs);
    const main = chart.series.find(s => s.kind === "Candlestick"), ref = macdxPine(cs);
    let under = 0;
    for(let i = 26; i < 300; i++){
      const p = main.data[i];
      if(ref.pos[i] === -1){ under++; a.eq(p.color, undefined, "the chart's own colour at " + i); }
      else a.eq(p.color, ref.pos[i] === 1 ? PINE.green : PINE.blue, "tinted at " + i);
    }
    a.ok(under > 20, "bars under the signal: " + under);
    I.colors = { bup: "none", bdn: "none", bmid: "none" }; v.syncIndicators?.();
    a.ok(main.data.every(p => p.color === undefined), "all three None: the chart's own candles");
    v.dispose();
    a.eq(JSON.stringify(normInstance({ ...I, colors: { signal: "none", macd: "#ABCDEF", bdn: "none" } }).colors), '{"macd":"#abcdef","bdn":"none"}',
         "None stays on a bar colour only");
    a.eq(normInstance({ ...inst("s1", "kst"), colors: { up: "none" } }).colors, undefined, "a line's colour has no None");
    a.ok(noneOk("hpmacd", "bmid") && !noneOk("hpmacd", "macd") && !noneOk("kst", "up"));
  });

  t.test("local: CVD's pane: translucent lines, the buy / sell band, columns green over 0 and red under; RSI's gradients and divergence labels", a => {
    const cs = walk(400, 11), C = inst("c1", "acvd"), R = inst("r1", "rsitv", { div: true }), { v, chart, raf } = view([C, R], cs);
    const tr = track("acvd", cs, { n: 14 }), hist = chart.series.find(s => s.kind === "Histogram" && s.data.some(p => p.color));
    const pts = hist.data.filter(p => p.value !== undefined);
    a.ok(pts.length > 300 && pts.every(p => p.color === (p.value > 0 ? "rgba(76, 175, 80, 0.39)" : "rgba(255, 82, 82, 0.39)")), "columns by sign at 39%: " + pts[0].color);
    a.near(pts.at(-1).value, col(tr, "cvd")[399], 1e-9, "the delta");
    const cvdLines = chart.series.filter(s => s.kind === "Line" && /0\.(3|2)\)$/.test(s.options.color));
    a.eq(cvdLines.length, 3, "buying and selling at 30%, the wave at 20%");
    const cp = v.indicatorPrimitive("c1").spec();
    a.eq(cp.fills.length, 1); a.ok(cp.fills[0].sign && cp.fills[0].up !== cp.fills[0].dn, "green where buying leads, red where selling does");
    chart.timeScale().setVisibleLogicalRange({ from: 0, to: 399 }); raf.flush();
    const rp = v.indicatorPrimitive("r1"), rs = rp.spec();
    a.ok(rs.levels.grad && rs.levels.top === 100 && rs.levels.bottom === 0, "gradients to 100 and 0");
    a.eq(rs.levels.band, "rgba(126, 87, 194, 0.1)", "the 70-30 band");
    const T1 = target(); rp.renderers().bottom.draw(T1);
    const grads = T1.log.filter(c => c[0] === "createLinearGradient");
    a.eq(grads.length, 2, "over 70 and under 30");
    a.eq(JSON.stringify(grads[0].at(-1).stops), JSON.stringify([[0, "rgb(76, 175, 80)"], [1, "rgba(76, 175, 80, 0)"]]), "solid green at 100, clear at 70");
    const T2 = target(); rp.renderers().normal.draw(T2);
    const ref = rsiPine(cs), labels = T2.log.filter(c => c[0] === "fillText").map(c => c[1]);
    a.eq(labels.filter(x => x === "Bull").length, ref.bull.filter(Boolean).length, "a Bull label per bullish divergence");
    a.eq(labels.filter(x => x === "Bear").length, ref.bear.filter(Boolean).length, "a Bear label per bearish one");
    a.ok(labels.length > 0, "some divergences in view (" + labels.length + ")");
    v.dispose();
  });
  t.test("the Vix Fix's axis label follows the last bar as live trades turn it lime or gray", a => {
    const cs = walk(300), { v, chart, raf } = view([inst("w1", "cmwvf")], cs), last = cs.at(-1);
    const tag = () => { raf.flush(); const on = chart.series.filter(s => s.kind === "Histogram" && s.options.priceScaleId !== "vol" && s.options.lastValueVisible); return on.map(s => s.data.at(-1).value > 0 ? s.data.at(-1).value.toFixed(6) : "old"); };
    const top = Math.max(...cs.slice(-22).map(c => c.close)), live = low => { Object.assign(last, { low }); v.tickBars([last]); return ((top - low) / top * 100).toFixed(6); };
    const deep = live(top * 0.5); a.eq(tag().join(), deep, "a deep low: the lime bar's label alone");
    const calm = live(top * 0.9999); a.eq(tag().join(), calm, "a calm one: the gray bar's");
    const again = live(top * 0.4); a.eq(tag().join(), again, "and back");
    v.dispose();
  });
  t.test("local: 1m and 30m are interval buttons; Alt+R's resetView: default bar width at the latest bar, every pane's price scale auto-fit", a => {
    a.eq(IV_MAIN.join(), "1m,5m,15m,30m,60m,1d,1wk,1mo");
    const { v, chart, raf } = view([inst("c1", "acvd"), inst("w1", "cmwvf")], walk(300));
    const scales = () => [0, 1, 2].map(i => chart.priceScale("right", i));
    scales().forEach(s => s.applyOptions({ autoScale: false }));               // the user dragged each axis
    const auto = () => scales().map(s => { const o = typeof s.options === "function" ? s.options() : s.options; return o.autoScale !== false; }).join();
    a.eq(auto(), "false,false,false");
    v.resetView(); raf.flush();
    a.eq(auto(), "true,true,true", "the main pane and both indicator panes");
    a.eq(chart.timeResets, 1, "the time scale back to the default bar width at the latest bar (resetTimeScale)");
    v.dispose();
  });
}
