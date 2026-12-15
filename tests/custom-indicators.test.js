/* Local addition: the user's own indicators (js/custom-indicators.js): CM Williams Vix Fix, cumulative volume delta
   (estimated) and MACD crossover. Each tracker against a plain reference loop, a live tick against a full recompute,
   and the pane they make on the chart. */
import { CUSTOM_KINDS } from "../js/custom-indicators.js";
import { kindOf, dialogGroups, pickTone } from "../js/indicator-model.js";
import { track, updateLast, macdOf } from "../js/indicators.js";
import { createChartView } from "../js/chart.js";
import { fakeLwc, frames, model, bars } from "./chart.test.js";
import { pal } from "./css-tokens.js";

const vals = (pts, n) => { const m = new Map(pts.map(p => [p.time, p.value])); return n.map(b => m.has(b.time) ? m.get(b.time) ?? null : null); };
/** Bars that fall hard and recover (so the Vix Fix spikes), with volume. */
function swings(n){
  return bars(n).map((b, i) => {
    const c = 100 + 15 * Math.sin(i / 9) + (i % 37 === 20 ? -12 : 0);
    return { ...b, open: c + (i % 2 ? 0.8 : -0.6), high: c + 1.5, low: c - 1.5 - (i % 37 === 20 ? 6 : 0), close: c, volume: 1000 + 37 * i };
  });
}
/** CM_Williams_VIX_FIX's Pine, line by line (pd 22, bbl 20, mult 2, lb 50, ph 0.85). */
function wvfRef(cs, pd = 22, bbl = 20, mult = 2, lb = 50, ph = 0.85){
  const w = cs.map((c, i) => { if(i < pd - 1) return null; const hc = Math.max(...cs.slice(i - pd + 1, i + 1).map(x => x.close)); return (hc - c.low) / hc * 100; });
  return cs.map((c, i) => {
    if(w[i] == null) return null;
    let ub = null, rh = null;
    const win = w.slice(i - bbl + 1, i + 1);
    if(i - bbl + 1 >= 0 && win.every(x => x != null)){ const m = win.reduce((s, x) => s + x, 0) / bbl; ub = m + mult * Math.sqrt(win.reduce((s, x) => s + (x - m) ** 2, 0) / bbl); }
    const lw = w.slice(i - lb + 1, i + 1);
    if(i - lb + 1 >= 0 && lw.every(x => x != null)) rh = Math.max(...lw) * ph;
    return { w: w[i], ub, rh, hot: (ub != null && w[i] >= ub) || (rh != null && w[i] >= rh) };
  });
}

export default function(t){
  t.test("local: the three kinds are registered in 'My indicators' with their trackers and default parameters", a => {
    a.eq(CUSTOM_KINDS.join(), "wvf,cvd,macdx");
    const g = dialogGroups("", []).find(x => x.id === "custom");
    a.eq(g?.label, "My indicators"); a.eq(g.kinds.map(k => k.id).join(), "wvf,cvd,macdx");
    for(const id of CUSTOM_KINDS){ a.eq(kindOf(id).place, "pane", id); a.ok(track(id, swings(5)), id + " has a tracker"); }
    a.ok(dialogGroups("vix fix", []).some(x => x.kinds.some(k => k.id === "wvf")), "found by search");
  });

  t.test("local: CM Williams Vix Fix equals the Pine script's arithmetic, signal bars and other bars split exactly", a => {
    const cs = swings(300), out = track("wvf", cs).out, ref = wvfRef(cs);
    const hot = vals(out.hot, cs), base = vals(out.base, cs), ub = vals(out.ub, cs), rh = vals(out.rh, cs);
    let nHot = 0;
    cs.forEach((c, i) => {
      const r = ref[i];
      if(!r){ a.ok(hot[i] == null && base[i] == null, "warm-up at " + i); return; }
      if(r.hot) nHot++;
      a.near(r.hot ? hot[i] : base[i], r.w, 1e-9, "wvf at " + i);
      a.ok(r.hot ? base[i] == null : hot[i] == null, "one part only at " + i);
      if(r.ub != null) a.near(ub[i], r.ub, 1e-9, "upper band at " + i);
      if(r.rh != null) a.near(rh[i], r.rh, 1e-9, "range high at " + i);
    });
    a.ok(nHot > 3 && nHot < 200, "some bars are signal bars (" + nHot + ")");
  });

  t.test("local: CVD sums an estimated delta per bar and starts again at each anchor period", a => {
    const cs = swings(90), out = track("cvd", cs, { per: "month" }).out;
    const d = vals(out.delta, cs), cum = vals(out.cvd, cs);
    let run = 0;
    cs.forEach((c, i) => {
      const est = c.volume * (2 * c.close - c.high - c.low) / (c.high - c.low);
      a.near(d[i], est, 1e-9, "delta at " + i);
      if(i && c.time.slice(0, 7) !== cs[i - 1].time.slice(0, 7)) run = 0;
      run += est; a.near(cum[i], run, 1e-6, "cvd at " + i);
    });
    const all = vals(track("cvd", cs, { per: "none" }).out.cvd, cs);
    a.near(all.at(-1), d.reduce((s, x) => s + x, 0), 1e-6, "None: every bar loaded");
    const flat = track("cvd", [{ time: "2025-01-01", open: 10, high: 11, low: 11, close: 11, volume: 500 }], { per: "none" }).out.cvd[0].value;
    a.eq(flat, 500, "a bar with no range: its volume by its direction against the open");
    a.eq(kindOf("cvd").calcParams({ per: "auto" }, { interval: "5m" }).per, "day", "Auto on 5m: the session");
    a.eq(kindOf("cvd").calcParams({ per: "auto" }, { interval: "1d" }).per, "month", "Auto on D: the month");
  });

  t.test("local: MACD crossover's lines equal the built-in MACD and a dot marks every crossing, up or down", a => {
    const cs = swings(250), out = track("macdx", cs).out, ref = macdOf(cs);
    for(const k of ["line", "signal", "hist"]){
      a.eq(out[k].length, ref[k].length, k);
      out[k].forEach((p, i) => a.near(p.value, ref[k][i].value, 1e-12, `${k} at ${i}`));
    }
    const L = out.line.map(p => p.value), S = out.signal.map(p => p.value);
    let ups = 0, dns = 0;
    for(let i = 1; i < L.length; i++){
      const u = L[i - 1] <= S[i - 1] && L[i] > S[i], dn = L[i - 1] >= S[i - 1] && L[i] < S[i];
      a.eq(out.xup[i].value ?? null, u ? L[i] : null, "up at " + i); a.eq(out.xdn[i].value ?? null, dn ? L[i] : null, "down at " + i);
      ups += u; dns += dn;
    }
    a.ok(ups >= 2 && dns >= 2, `crossings both ways (${ups} up, ${dns} down)`);
  });

  t.test("local: a live tick (the last bar replaced, then one appended) gives what a full recompute gives", a => {
    for(const [id, p] of [["wvf", {}], ["cvd", { per: "week" }], ["macdx", {}]]){
      const cs = swings(160), tr = track(id, cs.slice(0, 159), p);
      const last = { ...cs[158], close: cs[158].close - 4, low: cs[158].low - 5 };
      updateLast(tr, last); updateLast(tr, cs[159]);
      const full = track(id, [...cs.slice(0, 158), last, cs[159]], p);
      a.eq(JSON.stringify(tr.vals), JSON.stringify(full.vals), id);
    }
  });

  t.test("local: the Vix Fix pane draws its two histograms in their slots' colours (no per-bar colour) and its band lines", a => {
    const raf = frames(), f = fakeLwc({ raf });
    const m = model({ indicators: [{ id: "w1", kind: "wvf", params: {}, tone: pickTone("wvf", []) }], candles: swings(200) });
    const H = { main: { id: "main" }, pane: key => ({ id: "pane-" + key, hidden: true, classList: { add(){}, remove(){} } }), order(){}, release(){} };
    const v = createChartView({ hosts: H, model: m, handlers: {}, lwc: f.lwc, raf, palette: (th, sc) => pal(th, sc) });
    v.setData({ prec: 2, range: "fit" }); raf.flush();
    const ser = f.charts.filter(c => !c.removed)[0].series;
    const hists = ser.filter(s => s.kind === "Histogram" && s.data.some(p => p.value != null && p.value > 0 && p.value < 60));
    a.eq(hists.length, 2, "signal bars and other bars");
    a.ok(hists.every(s => s.data.every(p => p.color === undefined)), "the series colour, not a colour per bar");
    a.ok(hists[0].options.color && hists[1].options.color && hists[0].options.color !== hists[1].options.color, "two different colours");
    a.ok(ser.filter(s => s.kind === "Line").length >= 2, "upper band and range high");
  });
}
