/* ---------------- Options Lab: automated strategy optimizer (pure, no DOM) ----------------
   Emulates OptionStrat's Optimizer: given a target price/outlook, target date, optional budget,
   strategy families, goal, and liquidity filter, scans candidate single-leg, vertical, condor,
   butterfly, volatility, and calendar strategies on real or synthetic chains and ranks the best. */
import {
  DEFAULT_RATE,
  legEntryPrice,
  newLegId,
  newStrategyId,
  evalStrategy,
  strategySummary,
} from "./optlab-model.js";
import { expiryClose } from "./options-model.js";

const pos = v => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
const fin = v => typeof v === "number" && Number.isFinite(v);

export const OUTLOOKS = Object.freeze([
  { id: "very-bearish", label: "Very Bearish", pct: -0.12 },
  { id: "bearish", label: "Bearish", pct: -0.05 },
  { id: "neutral", label: "Neutral", pct: 0 },
  { id: "bullish", label: "Bullish", pct: 0.05 },
  { id: "very-bullish", label: "Very Bullish", pct: 0.12 },
]);

/** Six OptionStrat sentiments for the simplified Recommendation Card optimizer. */
export const SENTIMENTS = Object.freeze([
  { id: "very-bearish", label: "Very Bearish", pct: -0.18, dir: -1 },
  { id: "bearish", label: "Bearish", pct: -0.08, dir: -1 },
  { id: "neutral", label: "Neutral", pct: 0, dir: 0 },
  { id: "directional", label: "Directional", pct: 0.15, dir: 0 },
  { id: "bullish", label: "Bullish", pct: 0.08, dir: 1 },
  { id: "very-bullish", label: "Very Bullish", pct: 0.18, dir: 1 },
]);

export const OPT_FAMILIES = Object.freeze([
  { id: "long-opt", label: "Long Call / Put" },
  { id: "vertical", label: "Verticals" },
  { id: "condor", label: "Condors / Iron Flies" },
  { id: "butterfly", label: "Butterflies" },
  { id: "volatility", label: "Straddles / Strangles" },
  { id: "calendar", label: "Calendars" },
]);

export const OPT_GOALS = Object.freeze([
  { id: "balanced", label: "Balanced" },
  { id: "roi", label: "Max ROI" },
  { id: "pop", label: "Chance of Profit" },
  { id: "rr", label: "Risk / Reward" },
  { id: "ev", label: "Expected Value" },
]);

function isLiquid(c, synthetic){
  if(!c) return false;
  if(!(c.price >= 0.05)) return false;
  if(synthetic) return true;
  if(c.bid != null && c.ask != null && c.mid > 0){
    if((c.ask - c.bid) / c.mid > 0.35) return false;
  }
  return true;
}

function liquidityScore(legs, synthetic){
  if(synthetic) return 1;
  let score = 0;
  for(const l of legs){
    const c = l._c;
    if(!c) continue;
    let s = 1;
    if(c.bid != null && c.ask != null && c.mid > 0){
      const sp = (c.ask - c.bid) / c.mid;
      s *= Math.max(0.5, 1 - sp);
    } else s *= 0.85;
    if(c.vol > 0) s *= 1.05;
    score += s;
  }
  return legs.length ? score / legs.length : 0.8;
}

function mkLeg(c, side, expiry, fillMode, qty = 1){
  return {
    id: newLegId(),
    kind: c.kind,
    side,
    qty,
    strike: c.strike,
    expiry,
    price: legEntryPrice(c, side, fillMode),
    iv: c.iv ?? 0.30,
    ivOffset: 0,
    enabled: true,
    _c: c,
  };
}

/** Pick up to `maxN` representative strikes spanning spot, targetPrice, and ~1.5σ. */
function selectStrikes(rows, spot, targetPrice, impliedMove, maxN = 12){
  if(!rows?.length) return [];
  const lo = Math.min(spot, targetPrice) - Math.max(spot * 0.06, impliedMove * 1.15);
  const hi = Math.max(spot, targetPrice) + Math.max(spot * 0.06, impliedMove * 1.15);
  let pool = rows.filter(r => r.strike >= lo && r.strike <= hi);
  if(pool.length < Math.min(6, rows.length)){
    pool = [...rows].sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot)).slice(0, maxN).sort((a, b) => a.strike - b.strike);
  }
  if(pool.length <= maxN) return pool;
  const out = [];
  const seen = new Set();
  for(let i = 0; i < maxN; i++){
    const idx = Math.round((i * (pool.length - 1)) / (maxN - 1));
    if(!seen.has(idx)){ seen.add(idx); out.push(pool[idx]); }
  }
  return out;
}

function sparkPayoff(strategy, spot, targetTs, r, q, off, n = 24){
  const lo = spot * 0.82, hi = spot * 1.18;
  const pts = [];
  for(let i = 0; i < n; i++){
    const p = lo + ((hi - lo) * i) / (n - 1);
    const e = evalStrategy(strategy, p, targetTs, { r, q, off });
    pts.push({ price: p, pnl: e.pnl });
  }
  return pts;
}

/** Scan candidate option strategies and return the top-ranked matches. */
export function optimizeStrategies(chainsByExpiry, opts = {}){
  const entries = chainsByExpiry instanceof Map ? [...chainsByExpiry.entries()] : Object.entries(chainsByExpiry || {}).map(([k, v]) => [+k, v]);
  entries.sort((a, b) => a[0] - b[0]);
  if(!entries.length) return [];

  const primaryExpiry = opts.primaryExpiry != null && entries.some(e => e[0] === opts.primaryExpiry) ? opts.primaryExpiry : entries[0][0];
  const primary = entries.find(e => e[0] === primaryExpiry)[1];
  const farEntry = entries.find(e => e[0] > primaryExpiry) || null;
  if(!primary?.rows?.length) return [];

  const spot = pos(opts.spot) ?? primary.spot;
  const targetPrice = pos(opts.targetPrice) ?? spot;
  const off = primary.off ?? -5 * 3600;
  const nowTs = opts.nowTs ?? Math.floor(Date.now() / 1000);
  const expClose = expiryClose(primaryExpiry, off);
  const targetTs = opts.targetTs != null ? Math.min(expClose, Math.max(nowTs, opts.targetTs)) : expClose;
  const budget = pos(opts.budget);
  const families = new Set(opts.families && opts.families.length ? opts.families : OPT_FAMILIES.map(f => f.id));
  const goal = OPT_GOALS.some(g => g.id === opts.goal) ? opts.goal : "balanced";
  const liquidOnly = opts.liquidOnly !== false;
  const r = opts.r ?? DEFAULT_RATE;
  const q = opts.q ?? primary.divYield ?? 0;
  const commission = fin(opts.commission) ? Math.max(0, opts.commission) : 0;
  const fillMode = opts.fillMode === "natural" || opts.fillMode === "last" ? opts.fillMode : "mid";
  const maxResults = opts.maxResults ?? 40;
  const synth = !!primary.synthetic;

  const T = Math.max(1 / 365, (expClose - nowTs) / (365 * 86400));
  const impliedMove = spot * (primary.atmIv || 0.30) * Math.sqrt(T);
  const strikes = selectStrikes(primary.rows, spot, targetPrice, impliedMove, 12);
  const cands = [];
  const dir = targetPrice >= spot ? 1 : -1;
  const movePct = Math.abs(targetPrice - spot) / spot;

  const okC = c => !!c && (!liquidOnly || isLiquid(c, synth));
  const push = (name, templateId, legs) => {
    if(!legs.length || legs.some(l => !l._c || (liquidOnly && !isLiquid(l._c, synth)))) return;
    cands.push({ name, templateId, legs });
  };

  // ATM index in selected strikes
  let atmI = 0, atmDist = Infinity;
  for(let i = 0; i < strikes.length; i++){
    const d = Math.abs(strikes[i].strike - spot);
    if(d < atmDist){ atmDist = d; atmI = i; }
  }

  // 1. Long Call / Put
  if(families.has("long-opt")){
    for(const row of strikes){
      if(row.call && okC(row.call) && (dir > 0 || movePct < 0.03))
        push("Long Call", "long-call", [mkLeg(row.call, 1, primaryExpiry, fillMode)]);
      if(row.put && okC(row.put) && (dir < 0 || movePct < 0.03))
        push("Long Put", "long-put", [mkLeg(row.put, 1, primaryExpiry, fillMode)]);
    }
  }

  // 2. Verticals (Bull Call, Bull Put, Bear Put, Bear Call)
  if(families.has("vertical")){
    for(let i = 0; i < strikes.length; i++){
      for(let j = i + 1; j < strikes.length && j <= i + 4; j++){
        const lo = strikes[i], hi = strikes[j];
        if(okC(lo.call) && okC(hi.call)){
          if(dir > 0 || movePct < 0.03) push("Bull Call Spread", "bull-call-spread", [mkLeg(lo.call, 1, primaryExpiry, fillMode), mkLeg(hi.call, -1, primaryExpiry, fillMode)]);
          if(dir < 0 || movePct < 0.03) push("Bear Call Spread", "bear-call-spread", [mkLeg(lo.call, -1, primaryExpiry, fillMode), mkLeg(hi.call, 1, primaryExpiry, fillMode)]);
        }
        if(okC(lo.put) && okC(hi.put)){
          if(dir > 0 || movePct < 0.03) push("Bull Put Spread", "bull-put-spread", [mkLeg(hi.put, -1, primaryExpiry, fillMode), mkLeg(lo.put, 1, primaryExpiry, fillMode)]);
          if(dir < 0 || movePct < 0.03) push("Bear Put Spread", "bear-put-spread", [mkLeg(hi.put, 1, primaryExpiry, fillMode), mkLeg(lo.put, -1, primaryExpiry, fillMode)]);
        }
      }
    }
  }

  // 3. Iron Condors & Iron Butterflies
  if(families.has("condor") && strikes.length >= 4){
    const wSteps = [1, 2];
    for(let sPut = Math.max(1, atmI - 4); sPut <= Math.min(strikes.length - 3, atmI); sPut++){
      for(let sCall = Math.max(sPut, atmI); sCall <= Math.min(strikes.length - 2, atmI + 4); sCall++){
        if(sCall === sPut){
          // Iron butterfly
          for(const w of wSteps){
            const lP = sPut - w, hC = sCall + w;
            if(lP >= 0 && hC < strikes.length){
              push("Iron Butterfly", "iron-butterfly", [
                mkLeg(strikes[lP].put, 1, primaryExpiry, fillMode),
                mkLeg(strikes[sPut].put, -1, primaryExpiry, fillMode),
                mkLeg(strikes[sCall].call, -1, primaryExpiry, fillMode),
                mkLeg(strikes[hC].call, 1, primaryExpiry, fillMode),
              ]);
            }
          }
        } else if(sCall - sPut <= 5){
          const w = 1;
          const lP = sPut - w, hC = sCall + w;
          if(lP >= 0 && hC < strikes.length){
            push("Iron Condor", "iron-condor", [
              mkLeg(strikes[lP].put, 1, primaryExpiry, fillMode),
              mkLeg(strikes[sPut].put, -1, primaryExpiry, fillMode),
              mkLeg(strikes[sCall].call, -1, primaryExpiry, fillMode),
              mkLeg(strikes[hC].call, 1, primaryExpiry, fillMode),
            ]);
          }
        }
      }
    }
  }

  // 4. Call & Put Butterflies (centered near target or spot)
  if(families.has("butterfly") && strikes.length >= 3){
    for(let m = 1; m < strikes.length - 1; m++){
      for(const w of [1, 2]){
        const l = m - w, h = m + w;
        if(l < 0 || h >= strikes.length) continue;
        if(okC(strikes[l].call) && okC(strikes[m].call) && okC(strikes[h].call)){
          push("Call Butterfly", "long-call-butterfly", [
            mkLeg(strikes[l].call, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].call, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].call, 1, primaryExpiry, fillMode),
          ]);
        }
        if(okC(strikes[l].put) && okC(strikes[m].put) && okC(strikes[h].put)){
          push("Put Butterfly", "long-put-butterfly", [
            mkLeg(strikes[l].put, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].put, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].put, 1, primaryExpiry, fillMode),
          ]);
        }
      }
    }
  }

  // 5. Volatility (Straddles & Strangles)
  if(families.has("volatility")){
    const row = strikes[atmI];
    if(row && okC(row.call) && okC(row.put)){
      push("Long Straddle", "long-straddle", [mkLeg(row.put, 1, primaryExpiry, fillMode), mkLeg(row.call, 1, primaryExpiry, fillMode)]);
    }
    for(let offI = 1; offI <= 3; offI++){
      const pR = strikes[atmI - offI], cR = strikes[atmI + offI];
      if(pR && cR && okC(pR.put) && okC(cR.call)){
        push("Long Strangle", "long-strangle", [mkLeg(pR.put, 1, primaryExpiry, fillMode), mkLeg(cR.call, 1, primaryExpiry, fillMode)]);
      }
    }
  }

  // 6. Calendars (requires 2+ expirations)
  if(families.has("calendar") && farEntry){
    const [farExp, farChain] = farEntry;
    const farByK = new Map(farChain.rows.map(rw => [rw.strike, rw]));
    for(const row of strikes.slice(Math.max(0, atmI - 2), Math.min(strikes.length, atmI + 3))){
      const fRow = farByK.get(row.strike);
      if(!fRow) continue;
      if(okC(row.call) && okC(fRow.call)){
        push("Call Calendar Spread", "call-calendar", [mkLeg(row.call, -1, primaryExpiry, fillMode), mkLeg(fRow.call, 1, farExp, fillMode)]);
      }
      if(okC(row.put) && okC(fRow.put)){
        push("Put Calendar Spread", "put-calendar", [mkLeg(row.put, -1, primaryExpiry, fillMode), mkLeg(fRow.put, 1, farExp, fillMode)]);
      }
    }
  }

  // Evaluate, filter, deduplicate, and score
  const seen = new Set();
  const scored = [];
  for(const cand of cands){
    const sig = cand.legs.map(l => `${l.kind}:${l.side}:${l.qty}:${l.strike}:${l.expiry}`).sort().join("|");
    if(seen.has(sig)) continue;
    seen.add(sig);
    const liq = liquidityScore(cand.legs, synth);
    const cleanLegs = cand.legs.map(({ _c, ...rest }) => rest);
    const strategy = {
      id: newStrategyId(),
      symbol: primary.symbol,
      name: cand.name,
      templateId: cand.templateId,
      legs: cleanLegs,
      fillMode,
      commission,
      rate: r,
      divYield: q,
      showOnChart: false,
    };
    const sum = strategySummary(strategy, { spot, nowTs, evalTs: nowTs, r, q, off });
    if(!(sum.collateral > 0)) continue;
    if(budget != null && sum.collateral > budget) continue;
    const atTarget = evalStrategy(strategy, targetPrice, targetTs, { r, q, off }).pnl;
    if(goal !== "pop" && atTarget <= 0) continue;
    const roiAtTarget = (atTarget / sum.collateral) * 100;
    const pop = sum.pop ?? 0;
    const rr = fin(sum.maxProfit) && fin(sum.maxLoss) && sum.maxLoss < 0 ? sum.maxProfit / Math.abs(sum.maxLoss) : (atTarget / sum.collateral);
    const score = goal === "roi" ? roiAtTarget
      : goal === "pop" ? pop * 100 + (atTarget > 0 ? Math.min(30, roiAtTarget * 0.1) : -50)
      : goal === "rr" ? rr * 100
      : goal === "ev" ? (sum.ev ?? -Infinity)
      : roiAtTarget * (0.35 + 0.65 * pop) * liq;

    if(!fin(score)) continue;
    scored.push({
      strategy,
      summary: sum,
      pnlAtTarget: atTarget,
      roiAtTarget,
      rr,
      score,
      liq,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, maxResults);
  for(const item of top){
    item.spark = sparkPayoff(item.strategy, spot, targetTs, r, q, off, 24);
  }
  return top;
}

/* ---------------- OptionStrat-style Archetype Recommender ---------------- */
function shortPutRegTMargin(spot, strike, price, qty = 1){
  const otm = Math.max(0, spot - strike);
  return Math.max(0.20 * spot - otm + price, 0.10 * strike + price) * 100 * qty;
}
function shortCallRegTMargin(spot, strike, price, qty = 1){
  const otm = Math.max(0, strike - spot);
  return Math.max(0.20 * spot - otm + price, 0.10 * spot + price) * 100 * qty;
}

function buildRecCurve(strategy, spot, horizonTs, r, q, off, targetLo, targetHi, breakevens, n = 48){
  const strikes = strategy.legs.filter(l => l.kind !== "stock" && pos(l.strike)).map(l => l.strike);
  const anchors = [spot, targetLo, targetHi, ...strikes, ...(breakevens || [])].filter(pos);
  const minA = Math.min(...anchors), maxA = Math.max(...anchors);
  const span = Math.max(spot * 0.25, (maxA - minA) * 0.45);
  const lo = Math.max(0.01, Math.min(spot * 0.52, minA - span * 0.45));
  const hi = Math.max(spot * 1.48, maxA + span * 0.45);
  const pSet = new Set([lo, hi, spot]);
  for(let i = 1; i < n; i++) pSet.add(lo + ((hi - lo) * i) / n);
  for(const k of strikes) if(k >= lo && k <= hi) pSet.add(k);
  for(const be of breakevens || []) if(be >= lo && be <= hi) pSet.add(be);
  const prices = [...pSet].sort((a, b) => a - b);
  return prices.map(p => ({ price: p, pnl: evalStrategy(strategy, p, horizonTs, { r, q, off }).pnl }));
}

/** Generate 1 best-in-class Recommendation Card per strategy archetype for the given OptionStrat
    sentiment, target price, optional budget, and continuous Return <-> Chance balance slider (0..1). */
export function recommendStrategies(chainsByExpiry, opts = {}){
  const entries = chainsByExpiry instanceof Map ? [...chainsByExpiry.entries()] : Object.entries(chainsByExpiry || {}).map(([k, v]) => [+k, v]);
  entries.sort((a, b) => a[0] - b[0]);
  if(!entries.length) return [];

  const primaryExpiry = opts.primaryExpiry != null && entries.some(e => e[0] === opts.primaryExpiry) ? opts.primaryExpiry : entries[0][0];
  const primary = entries.find(e => e[0] === primaryExpiry)[1];
  const farEntry = entries.find(e => e[0] > primaryExpiry) || null;
  if(!primary?.rows?.length) return [];

  const spot = pos(opts.spot) ?? primary.spot;
  const sentiment = SENTIMENTS.some(s => s.id === opts.sentiment) ? opts.sentiment : "bullish";
  const sentDef = SENTIMENTS.find(s => s.id === sentiment);
  const targetPrice = pos(opts.targetPrice) ?? +(spot * (1 + Math.abs(sentDef.pct || 0.08) * (sentDef.dir < 0 ? -1 : 1))).toFixed(2);
  const move = Math.max(spot * 0.02, Math.abs(targetPrice - spot));
  const targetLo = pos(opts.targetLo) ?? Math.max(0.01, spot - move);
  const targetHi = pos(opts.targetHi) ?? (spot + move);
  const balance = Math.max(0, Math.min(1, fin(opts.balance) ? opts.balance : 0.5));
  const budget = pos(opts.budget);
  const liquidOnly = opts.liquidOnly !== false;
  const r = opts.r ?? DEFAULT_RATE;
  const q = opts.q ?? primary.divYield ?? 0;
  const commission = fin(opts.commission) ? Math.max(0, opts.commission) : 0;
  const fillMode = opts.fillMode === "natural" || opts.fillMode === "last" ? opts.fillMode : "mid";
  const off = primary.off ?? -5 * 3600;
  const nowTs = opts.nowTs ?? Math.floor(Date.now() / 1000);
  const expClose = expiryClose(primaryExpiry, off);
  const targetTs = opts.targetTs != null ? Math.min(expClose, Math.max(nowTs, opts.targetTs)) : expClose;
  const synth = !!primary.synthetic;

  const T = Math.max(1 / 365, (expClose - nowTs) / (365 * 86400));
  const impliedMove = spot * (primary.atmIv || 0.30) * Math.sqrt(T);
  const strikes = selectStrikes(primary.rows, spot, sentiment === "directional" ? targetHi : targetPrice, impliedMove, 14);
  const okC = c => !!c && (!liquidOnly || isLiquid(c, synth));
  const stockLeg = side => ({ id: newLegId(), kind: "stock", side, qty: 100, strike: null, expiry: null, price: +spot.toFixed(2), iv: 0, ivOffset: 0, enabled: true });

  let atmI = 0, atmDist = Infinity;
  for(let i = 0; i < strikes.length; i++){
    const d = Math.abs(strikes[i].strike - spot);
    if(d < atmDist){ atmDist = d; atmI = i; }
  }

  const buckets = new Map(); // templateKey -> { name, templateId, riskKind, cands: [{ legs, riskOverride? }] }
  const addCand = (key, name, templateId, legs, riskKind = "Risk", riskOverride = null) => {
    if(!legs.length || legs.some(l => l.kind !== "stock" && (!l._c || (liquidOnly && !isLiquid(l._c, synth))))) return;
    if(!buckets.has(key)) buckets.set(key, { name, templateId, riskKind, cands: [] });
    buckets.get(key).cands.push({ legs, riskOverride });
  };

  if(sentiment === "bullish" || sentiment === "very-bullish"){
    for(const rw of strikes){
      if(okC(rw.call)) addCand("long-call", "Long Call", "long-call", [mkLeg(rw.call, 1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.call) && rw.strike >= spot * 0.92) addCand("covered-call", "Covered Call", "covered-call", [stockLeg(1), mkLeg(rw.call, -1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.put) && rw.strike <= spot * 1.05){
        addCand("cash-secured-put", "Cash-Secured Put", "cash-secured-put", [mkLeg(rw.put, -1, primaryExpiry, fillMode)], "Collateral");
        const px = legEntryPrice(rw.put, -1, fillMode);
        addCand("short-put", "Short Put", "cash-secured-put", [mkLeg(rw.put, -1, primaryExpiry, fillMode)], "Collateral", shortPutRegTMargin(spot, rw.strike, px, 1));
      }
    }
    for(let i = 0; i < strikes.length; i++){
      for(let j = i + 1; j < strikes.length && j <= i + 5; j++){
        const lo = strikes[i], hi = strikes[j];
        if(okC(lo.call) && okC(hi.call)) addCand("bull-call-spread", "Bull Call Spread", "bull-call-spread", [mkLeg(lo.call, 1, primaryExpiry, fillMode), mkLeg(hi.call, -1, primaryExpiry, fillMode)], "Risk");
        if(okC(lo.put) && okC(hi.put)) addCand("bull-put-spread", "Bull Put Spread", "bull-put-spread", [mkLeg(hi.put, -1, primaryExpiry, fillMode), mkLeg(lo.put, 1, primaryExpiry, fillMode)], "Risk");
      }
    }
    // Put Broken Wing Butterfly
    for(let m = 2; m < strikes.length - 1; m++){
      for(const hiOff of [1, 2]){
        const l = m - 3, h = m + hiOff;
        if(l >= 0 && h < strikes.length && okC(strikes[l].put) && okC(strikes[m].put) && okC(strikes[h].put)){
          addCand("broken-wing-put-fly", "Put Broken Wing", "broken-wing-put-fly", [
            mkLeg(strikes[l].put, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].put, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].put, 1, primaryExpiry, fillMode),
          ], "Risk");
        }
      }
    }
  } else if(sentiment === "bearish" || sentiment === "very-bearish"){
    for(const rw of strikes){
      if(okC(rw.put)) addCand("long-put", "Long Put", "long-put", [mkLeg(rw.put, 1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.call) && rw.strike >= spot * 0.95){
        const px = legEntryPrice(rw.call, -1, fillMode);
        addCand("naked-call", "Short Call", "naked-call", [mkLeg(rw.call, -1, primaryExpiry, fillMode)], "Collateral", shortCallRegTMargin(spot, rw.strike, px, 1));
      }
    }
    for(let i = 0; i < strikes.length; i++){
      for(let j = i + 1; j < strikes.length && j <= i + 5; j++){
        const lo = strikes[i], hi = strikes[j];
        if(okC(lo.put) && okC(hi.put)) addCand("bear-put-spread", "Bear Put Spread", "bear-put-spread", [mkLeg(hi.put, 1, primaryExpiry, fillMode), mkLeg(lo.put, -1, primaryExpiry, fillMode)], "Risk");
        if(okC(lo.call) && okC(hi.call)) addCand("bear-call-spread", "Bear Call Spread", "bear-call-spread", [mkLeg(lo.call, -1, primaryExpiry, fillMode), mkLeg(hi.call, 1, primaryExpiry, fillMode)], "Risk");
      }
    }
    // Call Broken Wing Butterfly
    for(let m = 1; m < strikes.length - 2; m++){
      for(const loOff of [1, 2]){
        const l = m - loOff, h = m + 3;
        if(l >= 0 && h < strikes.length && okC(strikes[l].call) && okC(strikes[m].call) && okC(strikes[h].call)){
          addCand("broken-wing-call-fly", "Call Broken Wing", "long-call-butterfly", [
            mkLeg(strikes[l].call, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].call, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].call, 1, primaryExpiry, fillMode),
          ], "Risk");
        }
      }
    }
  } else if(sentiment === "neutral"){
    for(let sP = Math.max(1, atmI - 4); sP <= Math.min(strikes.length - 3, atmI); sP++){
      for(let sC = Math.max(sP, atmI); sC <= Math.min(strikes.length - 2, atmI + 4); sC++){
        if(sC === sP){
          for(const w of [1, 2]){
            if(sP - w >= 0 && sC + w < strikes.length && okC(strikes[sP - w].put) && okC(strikes[sP].put) && okC(strikes[sC].call) && okC(strikes[sC + w].call)){
              addCand("iron-butterfly", "Iron Butterfly", "iron-butterfly", [
                mkLeg(strikes[sP - w].put, 1, primaryExpiry, fillMode),
                mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode),
                mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode),
                mkLeg(strikes[sC + w].call, 1, primaryExpiry, fillMode),
              ], "Risk");
            }
          }
          if(okC(strikes[sP].put) && okC(strikes[sC].call)){
            const mP = shortPutRegTMargin(spot, strikes[sP].strike, legEntryPrice(strikes[sP].put, -1, fillMode));
            const mC = shortCallRegTMargin(spot, strikes[sC].strike, legEntryPrice(strikes[sC].call, -1, fillMode));
            addCand("short-straddle", "Short Straddle", "short-straddle", [mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode), mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode)], "Collateral", Math.max(mP, mC) + legEntryPrice(strikes[sP].put, -1, fillMode) * 100);
          }
        } else if(sC - sP <= 5){
          if(sP - 1 >= 0 && sC + 1 < strikes.length && okC(strikes[sP - 1].put) && okC(strikes[sP].put) && okC(strikes[sC].call) && okC(strikes[sC + 1].call)){
            addCand("iron-condor", "Iron Condor", "iron-condor", [
              mkLeg(strikes[sP - 1].put, 1, primaryExpiry, fillMode),
              mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode),
              mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode),
              mkLeg(strikes[sC + 1].call, 1, primaryExpiry, fillMode),
            ], "Risk");
          }
          if(okC(strikes[sP].put) && okC(strikes[sC].call)){
            const mP = shortPutRegTMargin(spot, strikes[sP].strike, legEntryPrice(strikes[sP].put, -1, fillMode));
            const mC = shortCallRegTMargin(spot, strikes[sC].strike, legEntryPrice(strikes[sC].call, -1, fillMode));
            addCand("short-strangle", "Short Strangle", "short-strangle", [mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode), mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode)], "Collateral", Math.max(mP, mC) + legEntryPrice(strikes[sC].call, -1, fillMode) * 100);
          }
        }
      }
    }
    for(let m = 1; m < strikes.length - 1; m++){
      for(const w of [1, 2]){
        const l = m - w, h = m + w;
        if(l < 0 || h >= strikes.length) continue;
        if(okC(strikes[l].call) && okC(strikes[m].call) && okC(strikes[h].call)){
          addCand("long-call-butterfly", "Call Butterfly", "long-call-butterfly", [
            mkLeg(strikes[l].call, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].call, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].call, 1, primaryExpiry, fillMode),
          ], "Risk");
        }
        if(okC(strikes[l].put) && okC(strikes[m].put) && okC(strikes[h].put)){
          addCand("long-put-butterfly", "Put Butterfly", "long-put-butterfly", [
            mkLeg(strikes[l].put, 1, primaryExpiry, fillMode),
            mkLeg(strikes[m].put, -1, primaryExpiry, fillMode, 2),
            mkLeg(strikes[h].put, 1, primaryExpiry, fillMode),
          ], "Risk");
        }
      }
    }
    if(farEntry){
      const [farExp, farChain] = farEntry;
      const farByK = new Map(farChain.rows.map(rw => [rw.strike, rw]));
      for(const row of strikes.slice(Math.max(0, atmI - 2), Math.min(strikes.length, atmI + 3))){
        const fRow = farByK.get(row.strike);
        if(fRow && okC(row.call) && okC(fRow.call)){
          addCand("call-calendar", "Call Calendar Spread", "call-calendar", [mkLeg(row.call, -1, primaryExpiry, fillMode), mkLeg(fRow.call, 1, farExp, fillMode)], "Risk");
        }
      }
    }
  } else if(sentiment === "directional"){
    const atm = strikes[atmI];
    if(atm && okC(atm.put) && okC(atm.call)){
      addCand("long-straddle", "Long Straddle", "long-straddle", [mkLeg(atm.put, 1, primaryExpiry, fillMode), mkLeg(atm.call, 1, primaryExpiry, fillMode)], "Risk");
      addCand("strap", "Strap", "strap", [mkLeg(atm.call, 1, primaryExpiry, fillMode, 2), mkLeg(atm.put, 1, primaryExpiry, fillMode, 1)], "Risk");
      addCand("strip", "Strip", "strip", [mkLeg(atm.put, 1, primaryExpiry, fillMode, 2), mkLeg(atm.call, 1, primaryExpiry, fillMode, 1)], "Risk");
    }
    for(let offI = 1; offI <= 3; offI++){
      const pR = strikes[atmI - offI], cR = strikes[atmI + offI];
      if(pR && cR && okC(pR.put) && okC(cR.call)){
        addCand("long-strangle", "Long Strangle", "long-strangle", [mkLeg(pR.put, 1, primaryExpiry, fillMode), mkLeg(cR.call, 1, primaryExpiry, fillMode)], "Risk");
      }
      if(atmI - offI - 1 >= 0 && atmI + offI + 1 < strikes.length){
        const lp = strikes[atmI - offI - 1], sp = strikes[atmI - offI], sc = strikes[atmI + offI], lc = strikes[atmI + offI + 1];
        if(okC(lp.put) && okC(sp.put) && okC(sc.call) && okC(lc.call)){
          addCand("reverse-iron-condor", "Reverse Iron Condor", "reverse-iron-condor", [
            mkLeg(lp.put, -1, primaryExpiry, fillMode),
            mkLeg(sp.put, 1, primaryExpiry, fillMode),
            mkLeg(sc.call, 1, primaryExpiry, fillMode),
            mkLeg(lc.call, -1, primaryExpiry, fillMode),
          ], "Risk");
        }
      }
    }
    for(const w of [1, 2]){
      if(atmI - w >= 0 && atmI + w < strikes.length && okC(strikes[atmI - w].put) && okC(atm.put) && okC(atm.call) && okC(strikes[atmI + w].call)){
        addCand("reverse-iron-butterfly", "Reverse Iron Butterfly", "reverse-iron-butterfly", [
          mkLeg(strikes[atmI - w].put, -1, primaryExpiry, fillMode),
          mkLeg(atm.put, 1, primaryExpiry, fillMode),
          mkLeg(atm.call, 1, primaryExpiry, fillMode),
          mkLeg(strikes[atmI + w].call, -1, primaryExpiry, fillMode),
        ], "Risk");
      }
    }
  }

  // Pick the single best candidate per archetype according to `balance` (0 = Max Return .. 1 = Max Chance)
  const cards = [];
  for(const [key, b] of buckets){
    const evals = [];
    const seen = new Set();
    for(const cand of b.cands){
      const sig = cand.legs.map(l => `${l.kind}:${l.side}:${l.qty}:${l.strike}:${l.expiry}`).sort().join("|");
      if(seen.has(sig)) continue;
      seen.add(sig);
      const cleanLegs = cand.legs.map(({ _c, ...rest }) => rest);
      const strategy = {
        id: newStrategyId(),
        symbol: primary.symbol,
        name: b.name,
        templateId: b.templateId,
        legs: cleanLegs,
        fillMode,
        commission,
        rate: r,
        divYield: q,
        showOnChart: false,
      };
      const summary = strategySummary(strategy, { spot, nowTs, evalTs: nowTs, r, q, off });
      const riskAmount = cand.riskOverride != null ? Math.max(1, cand.riskOverride) : Math.max(1, summary.collateral);
      if(budget != null && riskAmount > budget) continue;
      const pnlAtTarget = sentiment === "directional"
        ? (evalStrategy(strategy, targetLo, targetTs, { r, q, off }).pnl + evalStrategy(strategy, targetHi, targetTs, { r, q, off }).pnl) / 2
        : evalStrategy(strategy, targetPrice, targetTs, { r, q, off }).pnl;
      if(pnlAtTarget <= 0) continue;
      const returnPct = (pnlAtTarget / riskAmount) * 100;
      const chance = summary.pop ?? 0;
      const liq = liquidityScore(cand.legs, synth);
      evals.push({ key, strategy, summary, pnlAtTarget, returnPct, riskAmount, riskKind: b.riskKind, chance, ev: summary.ev, liq });
    }
    if(!evals.length) continue;
    const minR = Math.min(...evals.map(e => e.returnPct));
    const maxR = Math.max(...evals.map(e => e.returnPct));
    const minC = Math.min(...evals.map(e => e.chance));
    const maxC = Math.max(...evals.map(e => e.chance));
    const rSpan = Math.max(1e-6, maxR - minR);
    const cSpan = Math.max(1e-6, maxC - minC);
    for(const e of evals){
      const nR = evals.length > 1 ? (e.returnPct - minR) / rSpan : 0.5;
      const nC = evals.length > 1 ? (e.chance - minC) / cSpan : 0.5;
      e.score = ((1 - balance) * nR + balance * nC) * e.liq;
    }
    evals.sort((a, b) => b.score - a.score || b.returnPct - a.returnPct);
    const best = evals[0];
    best.curve = buildRecCurve(best.strategy, spot, targetTs, r, q, off, sentiment === "directional" ? targetLo : targetPrice, sentiment === "directional" ? targetHi : targetPrice, best.summary.breakevens, 48);
    cards.push(best);
  }
  return cards;
}
