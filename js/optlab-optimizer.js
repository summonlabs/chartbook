/* ---------------- Options Lab: automated strategy optimizer (pure, no DOM) ----------------
   Emulates OptionStrat's Optimizer: given a target price/outlook, target date, optional budget,
   strategy families, goal, and liquidity filter, scans candidate single-leg, vertical, condor,
   butterfly, volatility, and calendar strategies on real or synthetic chains and ranks the best. */
import {
  DEFAULT_RATE,
  priceDecimals,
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

/** Six OptionStrat sentiments using exact implied-move standard-deviation multipliers:
    ±1σ for Bearish/Bullish, ±2σ for Very Bearish/Very Bullish, 0 for Neutral, ±1σ range for Directional. */
export const SENTIMENTS = Object.freeze([
  { id: "very-bearish", label: "Very Bearish", sigmaMult: -2, pct: -0.20, dir: -1 },
  { id: "bearish", label: "Bearish", sigmaMult: -1, pct: -0.10, dir: -1 },
  { id: "neutral", label: "Neutral", sigmaMult: 0, pct: 0, dir: 0 },
  { id: "directional", label: "Directional", sigmaMult: 1, pct: 0.10, dir: 0 },
  { id: "bullish", label: "Bullish", sigmaMult: 1, pct: 0.10, dir: 1 },
  { id: "very-bullish", label: "Very Bullish", sigmaMult: 2, pct: 0.20, dir: 1 },
]);

/** Compute OptionStrat's 1σ implied move (Spot × IV × sqrt(DTE/365)) from chain ATM IV or ATM straddle. */
export function impliedMoveForChain(chain, { spot = null, expiry = null, nowTs = null } = {}){
  const S = pos(spot) ?? pos(chain?.spot) ?? 100;
  const off = chain?.off ?? -5 * 3600;
  const refNow = nowTs ?? Math.floor(Date.now() / 1000);
  const exp = expiry ?? chain?.expiry;
  const T = exp != null ? Math.max(1 / 365, (expiryClose(exp, off) - refNow) / (365 * 86400)) : (30 / 365);
  const sqT = Math.sqrt(T);
  let iv = pos(chain?.atmIv);
  if(!iv && chain?.rows?.length){
    const atm = chain.rows.reduce((b, r) => Math.abs(r.strike - S) < Math.abs(b.strike - S) ? r : b, chain.rows[0]);
    const cPx = pos(atm?.call?.price), pPx = pos(atm?.put?.price);
    if(cPx && pPx){
      const est = (cPx + pPx) / (S * Math.sqrt(2 / Math.PI) * sqT);
      if(est >= 0.02 && est <= 5.0) iv = est;
    }
  }
  if(!iv) iv = 0.30;
  const movePct = iv * sqT;
  return { move: S * movePct, movePct, iv, T };
}

/** Exact OptionStrat Optimizer default target for a sentiment, spot, and chain expiration. `move` is the chain's 1σ
    implied move for every sentiment; `expectedMove` is how far the target is from the price (Neutral: 0). */
export function defaultSentimentTarget(sentimentId, spot, chain, opts = {}){
  const S = pos(spot) ?? pos(chain?.spot) ?? 100;
  const sent = SENTIMENTS.find(s => s.id === sentimentId) || SENTIMENTS[4];
  const im = impliedMoveForChain(chain, { spot: S, expiry: opts.expiry, nowTs: opts.nowTs });
  const dp = priceDecimals(S), least = Math.min(0.01, S * 0.01);
  if(sent.id === "neutral"){
    return { targetPrice: +S.toFixed(dp), expectedMove: 0, move: im.move, movePct: im.movePct, pct: 0, iv: im.iv, T: im.T };
  }
  if(sent.id === "directional"){
    const mv = Math.max(least, im.move);
    return { targetPrice: +(S + mv).toFixed(dp), expectedMove: +mv.toFixed(dp), move: mv, movePct: im.movePct, pct: im.movePct, iv: im.iv, T: im.T };
  }
  const signedMove = sent.sigmaMult * im.move;
  const rawTarget = Math.max(least, S + signedMove);
  const actualPct = (rawTarget - S) / S;
  return { targetPrice: +rawTarget.toFixed(dp), expectedMove: +Math.abs(rawTarget - S).toFixed(dp), move: im.move, movePct: im.movePct, pct: actualPct, iv: im.iv, T: im.T };
}

/** OptionStrat-style percentage formatting: 1 decimal under 10%, whole % at or above 10%. */
export function formatOptMovePct(pct, { signed = true, plusMinus = false } = {}){
  if(!fin(pct)) return "";
  const absP = Math.abs(pct) * 100;
  const val = absP < 10 ? absP.toFixed(1).replace(/\.0$/, "") : String(Math.round(absP));
  if(plusMinus) return `±${val}%`;
  if(!signed) return `${val}%`;
  if(pct > 0) return `+${val}%`;
  if(pct < 0) return `-${val}%`;
  return "0%";
}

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

/** `spot`: the underlying's price. The least premium is 5 cents, in proportion for an underlying under $10. */
function isLiquid(c, synthetic, spot){
  if(!c || c.ok === false) return false;                    // its price is not known well enough (parseLabChain)
  if(!(c.price >= Math.min(0.05, spot * 0.005))) return false;
  if(synthetic) return true;
  if(c.src === "est" && !(c.oi > 0) && !c.tradedToday) return false;      // nobody holds it and nobody traded it: there is no market to open it in
  if(c.bid != null && c.ask != null && c.mid > 0){
    if((c.ask - c.bid) / c.mid > 0.35) return false;
  }
  return true;
}

/** A trade that can exist: no option costs less than exercising it pays now (a bid can be lower: nobody need take it),
    something to lose and something to win at expiration, and a spread (as much bought as sold of one
    kind) that costs or pays less than its strikes are apart. Prices that say otherwise are wrong, however good the trade
    looks. `sum` = strategySummary's. */
export function canBe(strategy, sum, spot){
  if(strategy.legs.some(l => l.strike && l.price < (l.kind === "call" ? spot - l.strike : l.strike - spot) - 0.51 * 10 ** -priceDecimals(l.strike, 4))) return false;
  const cent = 100 * 10 ** -priceDecimals(Math.max(...strategy.legs.map(l => l.strike || 0)));      // one tick of one contract
  if(!(sum.maxLoss <= -cent) || !(sum.maxProfit >= cent)) return false;
  const [a, b] = strategy.legs;
  if(strategy.legs.length !== 2 || a.kind === "stock" || a.kind !== b.kind || a.expiry !== b.expiry || a.qty !== b.qty || a.side === b.side) return true;
  const net = Math.abs(a.price - b.price);
  return net > 0 && net < Math.abs(a.strike - b.strike);
}
/** What the prices of a trade's legs are: "" (live quotes), "est" (one at least is worked out from the chain's volatility
    curve) or "overnight" (the Overnight preview's). */
const basisOf = (legs, chain) => chain?.overnight ? "overnight" : legs.some(l => l._c?.src === "est") ? "est" : "";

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

/** Neutral strikes: the listed one at the money and up to `side` each way at even steps out to `width` (or the next
    listed strikes where the chain is coarser), so that short strikes and wings grow with volatility and time. */
function neutralStrikes(rows, spot, width, side = 6){
  if(!rows?.length) return [];
  let atm = 0;
  for(let i = 1; i < rows.length; i++) if(Math.abs(rows[i].strike - spot) < Math.abs(rows[atm].strike - spot)) atm = i;
  const picked = [atm];
  for(const dir of [-1, 1]){
    let at = atm;
    for(let n = 1; n <= side && rows[at + dir]; n++){
      const want = rows[atm].strike + (dir * width * n) / side;
      at += dir;
      while(rows[at + dir] && Math.abs(rows[at + dir].strike - want) < Math.abs(rows[at].strike - want)) at += dir;
      picked.push(at);
    }
  }
  return picked.sort((a, b) => a - b).map(i => rows[i]);
}

function sparkPayoff(strategy, spot, targetTs, r, q, off, n = 24){
  const lo = spot * 0.82, hi = spot * 1.18;
  const pts = [];
  for(let i = 0; i < n; i++){
    const p = lo + ((hi - lo) * i) / (n - 1);
    const e = evalStrategy(strategy, p, targetTs, { r, q, off, priceOnly: true });
    pts.push({ price: p, pnl: e.pnl });
  }
  return pts;
}

/** The [expiry, chain] asked for, or the nearest one when none was. An expiration whose chain is not loaded gives null:
    never another one's strategies under its name. */
function primaryEntry(entries, expiry){
  return (expiry == null ? entries[0] : entries.find(e => e[0] === expiry)) || null;
}

/** Scan candidate option strategies and return the top-ranked matches (none while `opts.primaryExpiry` is not loaded). */
export function optimizeStrategies(chainsByExpiry, opts = {}){
  const entries = chainsByExpiry instanceof Map ? [...chainsByExpiry.entries()] : Object.entries(chainsByExpiry || {}).map(([k, v]) => [+k, v]);
  entries.sort((a, b) => a[0] - b[0]);
  const [primaryExpiry, primary] = primaryEntry(entries, opts.primaryExpiry) || [];
  if(!primary?.rows?.length) return [];
  const farEntry = entries.find(e => e[0] > primaryExpiry) || null;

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
  const fillMode = opts.fillMode === "natural" ? "natural" : "mid";      // never "last": trades of different moments
  const maxResults = opts.maxResults ?? 40;
  const synth = !!primary.synthetic;

  const T = Math.max(1 / 365, (expClose - nowTs) / (365 * 86400));
  const impliedMove = spot * (primary.atmIv || 0.30) * Math.sqrt(T);
  const strikes = selectStrikes(primary.rows, spot, targetPrice, impliedMove, 12);
  const cands = [];
  const dir = targetPrice >= spot ? 1 : -1;
  const movePct = Math.abs(targetPrice - spot) / spot;

  const okC = c => !!c && (!liquidOnly || isLiquid(c, synth, spot));
  const push = (name, templateId, legs) => {
    if(!legs.length || legs.some(l => !okC(l._c))) return;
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
    const sum = strategySummary(strategy, { spot, chanceIv: primary.atmIv, nowTs, evalTs: nowTs, r, q, off });
    if(!(sum.collateral > 0) || !canBe(strategy, sum, spot)) continue;
    if(budget != null && sum.collateral > budget) continue;
    const atTarget = evalStrategy(strategy, targetPrice, targetTs, { r, q, off, priceOnly: true }).pnl;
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
function buildRecCurve(strategy, spot, horizonTs, r, q, off, targetLo, targetHi, breakevens, n = 48){
  const strikes = strategy.legs.filter(l => l.kind !== "stock" && pos(l.strike)).map(l => l.strike);
  const anchors = [spot, targetLo, targetHi, ...strikes, ...(breakevens || [])].filter(pos);
  const minA = Math.min(...anchors), maxA = Math.max(...anchors);
  const edge = Math.max(spot * 0.01, (maxA - minA) * 0.35);      // the trade, the price and the target, and a little of what is past them
  const lo = Math.max(Math.min(0.01, spot * 0.01), minA - edge), hi = maxA + edge;
  const pSet = new Set([lo, hi, spot]);
  for(let i = 1; i < n; i++) pSet.add(lo + ((hi - lo) * i) / n);
  for(const k of strikes) if(k >= lo && k <= hi) pSet.add(k);
  for(const be of breakevens || []) if(be >= lo && be <= hi) pSet.add(be);
  const prices = [...pSet].sort((a, b) => a - b);
  return prices.map(p => ({ price: p, pnl: evalStrategy(strategy, p, horizonTs, { r, q, off, priceOnly: true }).pnl }));
}

/** Generate 1 best-in-class Recommendation Card per strategy archetype for the given OptionStrat
    sentiment, target price, optional budget, and continuous Return <-> Chance balance slider (0..1). None while
    `opts.primaryExpiry` is not loaded. A card's riskAmount is its summary's collateral: the figure the Builder shows. */
export function recommendStrategies(chainsByExpiry, opts = {}){
  const entries = chainsByExpiry instanceof Map ? [...chainsByExpiry.entries()] : Object.entries(chainsByExpiry || {}).map(([k, v]) => [+k, v]);
  entries.sort((a, b) => a[0] - b[0]);
  const [primaryExpiry, primary] = primaryEntry(entries, opts.primaryExpiry) || [];
  if(!primary?.rows?.length) return [];

  const spot = pos(opts.spot) ?? primary.spot;
  const sentiment = SENTIMENTS.some(s => s.id === opts.sentiment) ? opts.sentiment : "bullish";
  const off = primary.off ?? -5 * 3600;
  const nowTs = opts.nowTs ?? Math.floor(Date.now() / 1000);
  const expClose = expiryClose(primaryExpiry, off);
  const targetTs = opts.targetTs != null ? Math.min(expClose, Math.max(nowTs, opts.targetTs)) : expClose;
  const defT = defaultSentimentTarget(sentiment, spot, primary, { expiry: primaryExpiry, nowTs });
  const targetPrice = pos(opts.targetPrice) ?? defT.targetPrice;
  const move = pos(opts.expectedMove) ?? Math.max(spot * 0.01, Math.abs(targetPrice - spot));
  const targetLo = pos(opts.targetLo) ?? Math.max(Math.min(0.01, spot * 0.01), spot - move);
  const targetHi = pos(opts.targetHi) ?? (spot + move);
  const balance = Math.max(0, Math.min(1, fin(opts.balance) ? opts.balance : 0.5));
  const budget = pos(opts.budget);
  const liquidOnly = opts.liquidOnly !== false;
  const r = opts.r ?? DEFAULT_RATE;
  const q = opts.q ?? primary.divYield ?? 0;
  const commission = fin(opts.commission) ? Math.max(0, opts.commission) : 0;
  const fillMode = opts.fillMode === "natural" ? "natural" : "mid";      // never "last": trades of different moments
  const synth = !!primary.synthetic;

  const impliedMove = defT.move;
  const scanLo = Math.min(spot, sentiment === "directional" ? targetLo : targetPrice);
  const scanHi = Math.max(spot, sentiment === "directional" ? targetHi : targetPrice);
  const singleLo = scanLo - Math.max(spot * 0.10, impliedMove * 1.8);
  const singleHi = scanHi + Math.max(spot * 0.10, impliedMove * 1.8);
  let singleStrikes = primary.rows.filter(rw => rw.strike >= singleLo && rw.strike <= singleHi);
  if(singleStrikes.length < Math.min(10, primary.rows.length)){
    singleStrikes = [...primary.rows].sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot)).slice(0, 24).sort((a, b) => a.strike - b.strike);
  } else if(singleStrikes.length > 24){
    const picked = [];
    const seenIdx = new Set();
    for(let i = 0; i < 24; i++){
      const idx = Math.round((i * (singleStrikes.length - 1)) / 23);
      if(!seenIdx.has(idx)){ seenIdx.add(idx); picked.push(singleStrikes[idx]); }
    }
    singleStrikes = picked;
  }
  // Neutral and Directional are built around the price, evenly on both sides
  const strikes = sentiment === "neutral" || sentiment === "directional" ? neutralStrikes(primary.rows, spot, impliedMove * 2)
    : selectStrikes(primary.rows, spot, targetPrice, impliedMove * 1.25, 14);
  const okC = c => !!c && (!liquidOnly || isLiquid(c, synth, spot));
  const stockLeg = side => ({ id: newLegId(), kind: "stock", side, qty: 100, strike: null, expiry: null, price: +spot.toFixed(priceDecimals(spot)), iv: 0, ivOffset: 0, enabled: true });

  let atmI = 0, atmDist = Infinity;
  for(let i = 0; i < strikes.length; i++){
    const d = Math.abs(strikes[i].strike - spot);
    if(d < atmDist){ atmDist = d; atmI = i; }
  }

  // While there are quotes, a trade of several options costs what it can be opened for: each bought at the ask, sold at the bid.
  // At the middles of wide quotes a spread shows a return nobody gets. A leg without a quote cannot be opened at all.
  const quoted = !synth && !primary.overnight && !!primary.quoted;

  const buckets = new Map(); // templateKey -> { name, templateId, riskKind, margin, cands: [legs] }
  const addCand = (key, name, templateId, legs, riskKind = "Risk", margin = false) => {
    if(!legs.length || legs.some(l => l.kind !== "stock" && !okC(l._c))) return;
    const atQuotes = quoted && legs.filter(l => l.kind !== "stock").length > 1;
    if(atQuotes){
      if(legs.some(l => l._c && l._c.src !== "mid")) return;
      for(const l of legs) if(l._c) l.price = legEntryPrice(l._c, l.side, "natural");
    }
    if(!buckets.has(key)) buckets.set(key, { name, templateId, riskKind, margin, fill: atQuotes ? "natural" : fillMode, cands: [] });
    buckets.get(key).cands.push(legs);
  };

  if(sentiment === "bullish" || sentiment === "very-bullish"){
    const ccMax = Math.max(spot * 1.15, targetPrice * 1.15);
    for(const rw of singleStrikes){
      if(okC(rw.call)) addCand("long-call", "Long Call", "long-call", [mkLeg(rw.call, 1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.call) && rw.strike >= spot * 0.90 && rw.strike <= ccMax) addCand("covered-call", "Covered Call", "covered-call", [stockLeg(1), mkLeg(rw.call, -1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.put) && rw.strike >= spot * 0.35 && rw.strike <= spot * 1.08){
        addCand("cash-secured-put", "Cash-Secured Put", "cash-secured-put", [mkLeg(rw.put, -1, primaryExpiry, fillMode)], "Collateral");
        addCand("short-put", "Short Put", "cash-secured-put", [mkLeg(rw.put, -1, primaryExpiry, fillMode)], "Collateral", true);
      }
    }
    for(let i = 0; i < strikes.length; i++){
      for(let j = i + 1; j < strikes.length && j <= i + 5; j++){
        const lo = strikes[i], hi = strikes[j];
        if(okC(lo.call) && okC(hi.call)) addCand("bull-call-spread", "Bull Call Spread", "bull-call-spread", [mkLeg(lo.call, 1, primaryExpiry, fillMode), mkLeg(hi.call, -1, primaryExpiry, fillMode)], "Risk");
        if(okC(lo.put) && okC(hi.put)) addCand("bull-put-spread", "Bull Put Spread", "bull-put-spread", [mkLeg(hi.put, -1, primaryExpiry, fillMode), mkLeg(lo.put, 1, primaryExpiry, fillMode)], "Risk");
      }
    }
    if(sentiment === "very-bullish"){
      for(let i = 0; i < strikes.length; i++){
        for(let j = i + 1; j < strikes.length && j <= i + 4; j++){
          const lo = strikes[i], hi = strikes[j];
          if(okC(lo.call) && okC(hi.call)){
            addCand("call-ratio-backspread", "Call Ratio Backspread", "call-ratio-backspread", [
              mkLeg(lo.call, -1, primaryExpiry, fillMode, 1),
              mkLeg(hi.call, 1, primaryExpiry, fillMode, 2),
            ], "Risk");
          }
        }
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
    for(const rw of singleStrikes){
      if(okC(rw.put)) addCand("long-put", "Long Put", "long-put", [mkLeg(rw.put, 1, primaryExpiry, fillMode)], "Risk");
      if(okC(rw.call) && rw.strike >= spot * 0.90 && rw.strike <= spot * 2.0){
        addCand("naked-call", "Short Call", "naked-call", [mkLeg(rw.call, -1, primaryExpiry, fillMode)], "Collateral");
      }
    }
    for(let i = 0; i < strikes.length; i++){
      for(let j = i + 1; j < strikes.length && j <= i + 5; j++){
        const lo = strikes[i], hi = strikes[j];
        if(okC(lo.put) && okC(hi.put)) addCand("bear-put-spread", "Bear Put Spread", "bear-put-spread", [mkLeg(hi.put, 1, primaryExpiry, fillMode), mkLeg(lo.put, -1, primaryExpiry, fillMode)], "Risk");
        if(okC(lo.call) && okC(hi.call)) addCand("bear-call-spread", "Bear Call Spread", "bear-call-spread", [mkLeg(lo.call, -1, primaryExpiry, fillMode), mkLeg(hi.call, 1, primaryExpiry, fillMode)], "Risk");
      }
    }
    if(sentiment === "very-bearish"){
      for(let i = 0; i < strikes.length; i++){
        for(let j = i + 1; j < strikes.length && j <= i + 4; j++){
          const lo = strikes[i], hi = strikes[j];
          if(okC(lo.put) && okC(hi.put)){
            addCand("put-ratio-backspread", "Put Ratio Backspread", "put-ratio-backspread", [
              mkLeg(hi.put, -1, primaryExpiry, fillMode, 1),
              mkLeg(lo.put, 1, primaryExpiry, fillMode, 2),
            ], "Risk");
          }
        }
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
            addCand("short-straddle", "Short Straddle", "short-straddle", [mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode), mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode)], "Collateral");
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
            addCand("short-strangle", "Short Strangle", "short-strangle", [mkLeg(strikes[sP].put, -1, primaryExpiry, fillMode), mkLeg(strikes[sC].call, -1, primaryExpiry, fillMode)], "Collateral");
          }
        }
      }
    }
  } else if(sentiment === "directional"){
    const atm = strikes[atmI];
    if(atm && okC(atm.put) && okC(atm.call)){
      addCand("long-straddle", "Straddle", "long-straddle", [mkLeg(atm.put, 1, primaryExpiry, fillMode), mkLeg(atm.call, 1, primaryExpiry, fillMode)], "Risk");
    }
    for(let offI = 1; offI <= 3; offI++){
      const pR = strikes[atmI - offI], cR = strikes[atmI + offI];
      if(pR && cR && okC(pR.put) && okC(cR.call)){
        addCand("long-strangle", "Strangle", "long-strangle", [mkLeg(pR.put, 1, primaryExpiry, fillMode), mkLeg(cR.call, 1, primaryExpiry, fillMode)], "Risk");
      }
      if(atmI - offI - 1 >= 0 && atmI + offI + 1 < strikes.length){
        const lp = strikes[atmI - offI - 1], sp = strikes[atmI - offI], sc = strikes[atmI + offI], lc = strikes[atmI + offI + 1];
        if(okC(lp.put) && okC(sp.put) && okC(sc.call) && okC(lc.call)){
          addCand("reverse-iron-condor", "Inverse Iron Condor", "reverse-iron-condor", [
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
        addCand("reverse-iron-butterfly", "Inverse Iron Butterfly", "reverse-iron-butterfly", [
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
    for(const legs of b.cands){
      const sig = legs.map(l => `${l.kind}:${l.side}:${l.qty}:${l.strike}:${l.expiry}`).sort().join("|");
      if(seen.has(sig)) continue;
      seen.add(sig);
      const cleanLegs = legs.map(({ _c, ...rest }) => rest);
      const strategy = {
        id: newStrategyId(),
        symbol: primary.symbol,
        name: b.name,
        templateId: b.templateId,
        legs: cleanLegs,
        fillMode: b.fill,
        commission,
        rate: r,
        divYield: q,
        showOnChart: false,
        ...(b.margin ? { margin: true } : {}),
      };
      const summary = strategySummary(strategy, { spot, chanceIv: primary.atmIv, nowTs, evalTs: nowTs, r, q, off });
      if(!canBe(strategy, summary, spot)) continue;
      const riskAmount = summary.collateral;
      if(budget != null && riskAmount > budget) continue;
      // Directional: it has to win whichever way the stock goes, and shows the smaller of the two
      const pnlAtTarget = sentiment === "directional"
        ? Math.min(...[targetLo, targetHi].map(S => evalStrategy(strategy, S, targetTs, { r, q, off, priceOnly: true }).pnl))
        : evalStrategy(strategy, targetPrice, targetTs, { r, q, off, priceOnly: true }).pnl;
      if(pnlAtTarget <= 0) continue;
      const returnPct = (pnlAtTarget / riskAmount) * 100;
      const chance = summary.pop ?? 0;
      const liq = liquidityScore(legs, synth);
      evals.push({ key, strategy, summary, pnlAtTarget, returnPct, riskAmount, riskKind: b.riskKind, chance, ev: summary.ev, liq, basis: basisOf(legs, primary) });
    }
    if(!evals.length) continue;
    const logR = e => Math.log1p(Math.max(0, e.returnPct));
    const minR = Math.min(...evals.map(logR));
    const maxR = Math.max(...evals.map(logR));
    const minC = Math.min(...evals.map(e => e.chance));
    const maxC = Math.max(...evals.map(e => e.chance));
    const rSpan = Math.max(1e-6, maxR - minR);
    const cSpan = Math.max(1e-6, maxC - minC);
    for(const e of evals){
      const nR = evals.length > 1 ? (logR(e) - minR) / rSpan : 0.5;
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
