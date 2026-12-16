/* ---------------- portfolio planning: targets, stress tests, net worth (local) ----------------
   Pure (no DOM, no requests). `rows` are portfolio-model.js portfolioView's rows ({sym, shares, last, value}). */
import { barDay } from "./research-model.js";
const fin = v => typeof v === "number" && Number.isFinite(v);

/* ---------------- targets ---------------- */
/** Stored targets ({SYM: percent}) -> clean: numbers from 0 to 100. */
export function cleanTargets(t){
  const out = {};
  for(const [k, v] of Object.entries(t && typeof t === "object" && !Array.isArray(t) ? t : {})) if(fin(v) && v >= 0 && v <= 100 && k !== "__proto__") out[k] = v;
  return out;
}
/** What to buy and sell to reach the targets. Cash is what no target takes (100 - their sum). `add`: new money put
    in; `buyOnly`: nothing is sold, so the money available goes to what is below its target. `prices`: {SYM: price}
    for a target not held yet. -> {total, sum, cashAfter, rows: [{sym, value, price, weight, target, trade, shares,
    after}]}; a holding without a target has target null and is left alone. */
export function rebalance(rows, cash, targets, { add = 0, buyOnly = false, prices = {} } = {}){
  const t = cleanTargets(targets), held = new Map(rows.map(r => [r.sym, r]));
  const syms = [...held.keys(), ...Object.keys(t).filter(s => !held.has(s))];
  const total = rows.reduce((s, r) => s + (r.value ?? 0), 0) + cash + add;
  const out = syms.map(sym => {
    const r = held.get(sym), v = r ? r.value : 0, target = sym in t ? t[sym] : null;
    const price = r && fin(r.last) ? r.last : fin(prices[sym]) ? prices[sym] : null;
    return { sym, value: v, price, weight: total > 0 && v != null ? v / total * 100 : null, target, trade: target == null || v == null ? 0 : total * target / 100 - v };
  });
  if(buyOnly){
    const need = out.reduce((s, x) => s + Math.max(0, x.trade), 0), have = Math.max(0, cash + add), k = need > have && need > 0 ? have / need : 1;
    for(const x of out) x.trade = Math.max(0, x.trade) * k;
  }
  for(const x of out){ x.shares = x.price > 0 ? x.trade / x.price : null; x.after = total > 0 && x.value != null ? (x.value + x.trade) / total * 100 : null; }
  return { total, sum: Object.values(t).reduce((a, b) => a + b, 0), cashAfter: cash + add - out.reduce((s, x) => s + x.trade, 0), rows: out };
}

/** Each priced holding's weight now (percent of the holdings and the cash, to 0.1): the targets to start from. */
export function currentWeights(rows, cash){
  const priced = (rows || []).filter(r => fin(r.value) && r.value > 0), total = priced.reduce((s, r) => s + r.value, 0) + Math.max(0, fin(cash) ? cash : 0), out = {};
  if(total > 0) for(const r of priced) out[r.sym] = Math.round(r.value / total * 1000) / 10;
  return out;
}
/** A typed target: "" -> null (none), "12.5" or "12.5%" -> 12.5 (from 0 to 100, to 0.01), anything else -> undefined. */
export function parsePercent(text){
  const s = String(text ?? "").trim().replace(/\s*%$/, "");
  if(s === "") return null;
  if(!/^(\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  const v = Number(s);
  return v <= 100 ? Math.round(v * 100) / 100 : undefined;
}

/* ---------------- stress tests ---------------- */
/** The past falls replayed: from the market's top to its bottom (S&P 500, percent). */
export const CRISES = [
  { id: "2008", label: "2008 financial crisis", from: "2007-10-09", to: "2009-03-09", spx: -56.8 },
  { id: "2000", label: "Dot-com crash", from: "2000-03-24", to: "2002-10-09", spx: -49.1 },
  { id: "2020", label: "Covid crash", from: "2020-02-19", to: "2020-03-23", spx: -33.9 },
  { id: "2022", label: "2022 rate rise", from: "2022-01-03", to: "2022-10-12", spx: -25.4 },
];
export const RATE_SHOCKS = [1, 2];
/** The index of the last bar on or before `day`, or -1. */
function at(bars, day){
  let lo = 0, hi = bars.length - 1, i = -1;
  while(lo <= hi){ const m = (lo + hi) >> 1; if(barDay(bars[m]) <= day){ i = m; lo = m + 1; } else hi = m - 1; }
  return i;
}
/** The change (percent) of a history between two days, or null when it does not reach back to the first. */
export function changeBetween(bars, from, to){
  if(!bars?.length) return null;
  const a = at(bars, from), b = at(bars, to);
  if(a < 0 || b <= a || !(bars[a].close > 0) || !fin(bars[b].close)) return null;
  return (bars[b].close / bars[a].close - 1) * 100;
}
/** The last close of each week over the last `years`: Map week number -> close. */
function weekly(bars, years){
  const out = new Map(); if(!bars?.length) return out;
  const ms = b => Date.parse(barDay(b) + "T00:00:00Z"), start = ms(bars[bars.length - 1]) - years * 365.25 * 86400000;
  for(let i = bars.length - 1; i >= 0 && ms(bars[i]) >= start; i--){
    const w = Math.floor((ms(bars[i]) + 3 * 86400000) / (7 * 86400000));
    if(!out.has(w) && fin(bars[i].close)) out.set(w, bars[i].close);
  }
  return out;
}
/** How a holding moves with an index: the slope of its weekly changes (percent) on the index's, over 5 years, from a
    year of common weeks up. `points`: the index's change in points (a yield), not percent. null when too few. */
export function slope(bars, index, { points = false, years = 5 } = {}){
  const a = weekly(bars, years), b = weekly(index, years), xs = [], ys = [];
  for(const [w, v] of a){
    const v0 = a.get(w - 1), x1 = b.get(w), x0 = b.get(w - 1);
    if(v0 > 0 && fin(x1) && x0 > 0){ ys.push((v / v0 - 1) * 100); xs.push(points ? x1 - x0 : (x1 / x0 - 1) * 100); }
  }
  const n = xs.length; if(n < 52) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  for(let i = 0; i < n; i++){ sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  return sxx > 0 ? sxy / sxx : null;
}
/** Every test on the portfolio. `hist`: SYM -> bars; `spx`, `tnx`: the S&P 500's and the 10-year yield's bars. A
    holding that did not trade then falls by its beta times the index's fall (est). Cash does not move. ->
    [{id, label, pct, change, rows: [{sym, pct, change, est}], missing: [SYM]}] */
export function stressTests(rows, cash, hist, spx, tnx){
  const priced = rows.filter(r => fin(r.value)), total = priced.reduce((s, r) => s + r.value, 0) + cash;
  const memo = fn => { const m = new Map(); return s => { if(!m.has(s)) m.set(s, fn(s)); return m.get(s); }; };
  const beta = memo(s => slope(hist[s], spx)), rate = memo(s => slope(hist[s], tnx, { points: true }));
  const test = (id, label, of) => {
    const out = [], missing = [];
    for(const r of priced){
      const x = of(r.sym); if(!x || !fin(x.pct)){ missing.push(r.sym); continue; }
      const pct = Math.max(-100, x.pct);
      out.push({ sym: r.sym, pct, change: r.value * pct / 100, est: !!x.est });
    }
    const change = out.reduce((s, x) => s + x.change, 0);
    return { id, label, change: out.length ? change : null, pct: out.length && total > 0 ? change / total * 100 : null, rows: out.sort((a, b) => a.change - b.change), missing };
  };
  return [...CRISES.map(c => test(c.id, c.label, s => {
    const real = changeBetween(hist[s], c.from, c.to); if(real != null) return { pct: real };
    const b = beta(s); return b == null ? null : { pct: b * c.spx, est: true };
  })), ...RATE_SHOCKS.map(p => test("rate" + p, `Long-term rates up ${p} point${p === 1 ? "" : "s"}`, s => {
    const b = rate(s); return b == null ? null : { pct: b * p, est: true };
  }))];
}

/* ---------------- net worth ---------------- */
export const WORTH_TYPES = [
  { id: "cash", label: "Cash and savings", side: 1 }, { id: "property", label: "Property", side: 1 }, { id: "pension", label: "Pension or retirement", side: 1 },
  { id: "vehicle", label: "Vehicle", side: 1 }, { id: "other", label: "Other asset", side: 1 },
  { id: "mortgage", label: "Mortgage", side: -1 }, { id: "loan", label: "Loan", side: -1 }, { id: "card", label: "Credit card", side: -1 }, { id: "debt", label: "Other debt", side: -1 },
];
export const worthType = id => WORTH_TYPES.find(t => t.id === id) || WORTH_TYPES[4];
/** Stored items -> clean: {id, name, type, value (at least 0)}, at most 200. */
export function cleanItems(list){
  return (Array.isArray(list) ? list : []).filter(x => x && typeof x.id === "string" && fin(x.value) && x.value >= 0).slice(0, 200)
    .map(x => ({ id: x.id, name: String(x.name || "").slice(0, 60), type: worthType(x.type).id, value: x.value }));
}
/** {assets, debts, net, parts: [{label, value, side}]}: the portfolio and the items by type, largest first. */
export function netWorth(portfolio, items){
  const by = new Map();
  if(fin(portfolio) && portfolio !== 0) by.set("pf", { label: "Portfolio", value: Math.abs(portfolio), side: portfolio < 0 ? -1 : 1 });
  for(const x of cleanItems(items)){ const t = worthType(x.type), e = by.get(t.id) || { label: t.label, value: 0, side: t.side }; e.value += x.value; by.set(t.id, e); }
  const parts = [...by.values()].filter(x => x.value > 0).sort((a, b) => b.side - a.side || b.value - a.value);
  const sum = s => parts.filter(x => x.side === s).reduce((a, x) => a + x.value, 0);
  return { assets: sum(1), debts: sum(-1), net: sum(1) - sum(-1), parts };
}
export const WORTH_LOG_MAX = 1500;
/** The daily record with today's figure in it ([[day, net]], ascending); the same list when nothing changed. */
export function recordWorth(log, day, net){
  const l = (Array.isArray(log) ? log : []).filter(x => Array.isArray(x) && typeof x[0] === "string" && fin(x[1])), v = Math.round(net), last = l[l.length - 1];
  if(last && last[0] === day && last[1] === v) return log;
  return [...l.filter(x => x[0] !== day), [day, v]].sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-WORTH_LOG_MAX);
}
/** The record's line in a w x h box, x by date: {d (an SVG path), first, last ([day, net]), min, max}, or null below two days. */
export function worthPath(log, w, h){
  const l = (Array.isArray(log) ? log : []).filter(x => Array.isArray(x) && typeof x[0] === "string" && fin(x[1]));
  if(l.length < 2) return null;
  const t = l.map(x => Date.parse(x[0] + "T00:00:00Z")), span = t[t.length - 1] - t[0] || 1, vs = l.map(x => x[1]);
  const min = Math.min(...vs), max = Math.max(...vs), pad = 2, y = v => max === min ? h / 2 : pad + (max - v) / (max - min) * (h - 2 * pad);
  return { d: l.map((x, i) => (i ? "L" : "M") + ((t[i] - t[0]) / span * w).toFixed(1) + " " + y(x[1]).toFixed(1)).join(""), first: l[0], last: l[l.length - 1], min, max };
}
/** A typed amount: "250,000", "$1.2m", "40k" -> a number, or null. */
export function parseAmount(text){
  const m = /^\$?\s*(-?[\d,]*\.?\d+)\s*([kmb])?$/i.exec(String(text ?? "").trim()); if(!m) return null;
  const v = parseFloat(m[1].replace(/,/g, "")) * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] || "").toLowerCase()] || 1);
  return fin(v) && Math.abs(v) < 1e13 ? v : null;
}
