/* ---------------- Options Lab: pure options-flow analysis (no DOM) ----------------
   Works on the chains js/optlab-model.js parseLabChain makes of Yahoo's /api/options:
   - one row per traded contract: Vol/OI, premium, quote side of the last trade, sentiment, tags, score
   - volume increments between two scans ("prints")
   - call / put and bullish / bearish totals, gamma exposure by strike, call / put wall, gamma flip, max pain
   GEX is dollars per 1% move, with dealers taken as long the calls and short the puts. */
import { isQuoteless } from "./userdata.js";
import { baseEquitySymbol } from "./optlab-model.js";

const DAY = 86400;
const EDGE = 0.15;                      // the part of the spread that counts as "at the bid" / "at the ask"
const fin = v => typeof v === "number" && Number.isFinite(v);
const pos = v => fin(v) && v > 0 ? v : 0;
const clamp01 = v => Math.max(0, Math.min(1, v));

export const flowKey = (symbol, expiry, kind, strike) => `${symbol}|${expiry}|${kind}|${strike}`;

/** Where the last trade sits in the quote: "ask" | "bid" | "mid" ("mid" too without a two-sided quote or a trade). */
export function quoteSide({ bid, ask, last } = {}){
  if(!pos(bid) || !pos(ask) || ask < bid || !pos(last)) return "mid";
  const edge = EDGE * (ask - bid);
  return last >= ask - edge ? "ask" : last <= bid + edge ? "bid" : "mid";
}
export function sideSentiment(kind, side){
  if(side === "mid") return "neutral";
  return (kind === "call") === (side === "ask") ? "bullish" : "bearish";
}

/** Calendar days to the expiration (midnight UTC of its day), counted in exchange days. */
const daysTo = (expiry, nowTs, off) => Math.max(0, Math.floor(expiry / DAY) - Math.floor((nowTs + off) / DAY));

/** 0..100: Vol/OI (40), premium (40), then 20 for a trade at the quote's edge, out of the money, a near expiry. */
function scoreOf(r){
  const s = 40 * clamp01(Math.log2(1 + r.volOi) / Math.log2(21)) * clamp01(r.volume / 50)
    + 40 * clamp01(Math.log10(1 + r.premium / 1000) / 4)
    + (r.side !== "mid" ? 8 : 0) + (r.otm ? 7 : 0) + (r.dte <= 7 ? 5 : 0);
  return +s.toFixed(2);
}
function tagsOf(r){
  const t = [];
  if(r.volOi >= 1.5 && r.volume >= 50) t.push("UNUSUAL");
  if(r.premium >= 100000) t.push("WHALE");
  if(r.otm) t.push("OTM");
  if(r.dte === 0) t.push("0DTE"); else if(r.dte <= 7) t.push("WEEKLY");
  return t;
}

/** The value where a piecewise-linear [{x, y}] crosses zero, nearest to `near`; null without a crossing. */
function zeroNear(pts, near){
  let best = null;
  const take = x => { if(best == null || Math.abs(x - near) < Math.abs(best - near)) best = x; };
  let prev = null;                      // the last point that is not zero
  for(const p of pts){
    if(p.y === 0) continue;
    if(prev && prev.y * p.y < 0) take(prev.x + (p.x - prev.x) * (-prev.y / (p.y - prev.y)));
    prev = p;
  }
  return best;
}

/** The listed strike where all contracts of the chain pay the least at expiration; null without open interest. */
export function maxPainOf(chain, spot = chain?.spot){
  const oi = [];
  for(const r of chain?.rows || []){
    const c = pos(r.call?.oi), p = pos(r.put?.oi);
    oi.push({ k: r.strike, c, p });
  }
  if(!oi.some(x => x.c || x.p)) return null;
  let best = null;
  for(const { k: S } of oi){
    let sum = 0;
    for(const x of oi) sum += x.c * Math.max(0, S - x.k) + x.p * Math.max(0, x.k - S);
    const payout = sum * 100;
    if(!best || payout < best.payout || (payout === best.payout && Math.abs(S - spot) < Math.abs(best.strike - spot))) best = { strike: S, payout };
  }
  return best;
}

/** Analyse chains (Map<expiry, chain> or an array; chains of several symbols get no strike-based figures).
    `spot`: the underlying's price (default: each chain's own). `prevVols`: the last scan's nextVols, for `prints`; an
    expiration it does not hold only sets a baseline. `todayOnly`: volume left from an earlier session counts as none. */
export function analyzeChainFlow(chainsByExpiry, { spot = null, nowTs = Math.floor(Date.now() / 1000), prevVols = null, todayOnly = false } = {}){
  const chains = (chainsByExpiry instanceof Map ? [...chainsByExpiry.values()] : Array.isArray(chainsByExpiry) ? chainsByExpiry : [])
    .filter(c => c && Array.isArray(c.rows)).sort((a, b) => (a.expiry || 0) - (b.expiry || 0));
  const single = new Set(chains.map(c => c.symbol || "")).size <= 1;
  const rows = [], prints = [], nextVols = new Map(prevVols || []), byStrike = new Map();
  const known = new Set();              // `symbol|expiry` with a baseline
  if(prevVols) for(const k of prevVols.keys()) known.add(k.split("|").slice(0, 2).join("|"));
  const t = { callPremium: 0, putPremium: 0, bullPremium: 0, bearPremium: 0, callVol: 0, putVol: 0, callOi: 0, putOi: 0 };

  for(const ch of chains){
    const S = single && pos(spot) ? spot : pos(ch.spot);
    const symbol = ch.symbol || "", expiry = ch.expiry;
    const dte = daysTo(expiry, nowTs, ch.off ?? -5 * 3600);
    for(const row of ch.rows){
      for(const kind of ["call", "put"]){
        const c = row[kind];
        if(!c) continue;
        const strike = row.strike, oi = pos(c.oi), call = kind === "call";
        const volume = todayOnly && c.tradedToday === false ? 0 : pos(c.vol);
        t[call ? "callOi" : "putOi"] += oi;
        if(single){
          const g = byStrike.get(strike) || { strike, callGex: 0, putGex: 0, netGex: 0 };
          const gex = pos(c.gamma) * oi * 100 * S * S * 0.01;
          if(call) g.callGex += gex; else g.putGex -= gex;
          byStrike.set(strike, g);
        }
        const key = flowKey(symbol, expiry, kind, strike), was = prevVols?.get(key);
        nextVols.set(key, volume);
        if(!volume) continue;
        const price = c.src === "est" && c.tradedToday && pos(c.last) ? c.last : pos(c.price), side = quoteSide(c);      // what was paid for it
        const r = {
          key, symbol, expiry, kind, strike, volume, oi, volOi: oi > 0 ? volume / oi : volume,
          price, mark: pos(c.price), bid: c.bid ?? null, ask: c.ask ?? null, last: c.last ?? null, iv: c.iv ?? null, gamma: c.gamma ?? null, delta: c.delta ?? null,
          premium: volume * price * 100, side, sentiment: sideSentiment(kind, side),
          otm: S > 0 && (call ? strike > S : strike < S), dte, moneynessPct: S > 0 ? (strike - S) / S * 100 : null, at: null,
        };
        r.tags = tagsOf(r);
        r.unusualScore = scoreOf(r);
        const deltaVol = volume - (was ?? 0);
        if(prevVols && deltaVol > 0 && (was != null || known.has(`${symbol}|${expiry}`) || !prevVols.size)){
          r.at = nowTs;
          prints.push({ key, symbol, expiry, kind, strike, deltaVol, deltaPremium: deltaVol * price * 100, price, side, sentiment: r.sentiment, iv: r.iv, dte, at: nowTs });
        }
        rows.push(r);
        t[call ? "callVol" : "putVol"] += volume;
        t[call ? "callPremium" : "putPremium"] += r.premium;
        if(r.sentiment === "bullish") t.bullPremium += r.premium;
        else if(r.sentiment === "bearish") t.bearPremium += r.premium;
      }
    }
  }
  prints.sort((a, b) => b.deltaPremium - a.deltaPremium || (a.key < b.key ? -1 : 1));

  const gexByStrike = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  let netGexTotal = 0, callWall = null, putWall = null, topCall = 0, topPut = 0;
  const cum = [];
  for(const g of gexByStrike){
    g.netGex = g.callGex + g.putGex;
    netGexTotal += g.netGex;
    cum.push({ x: g.strike, y: netGexTotal });
    if(g.callGex > topCall){ topCall = g.callGex; callWall = g.strike; }
    if(g.putGex < topPut){ topPut = g.putGex; putWall = g.strike; }
  }
  const S0 = pos(spot) || pos(chains[0]?.spot);
  // The running total over the strikes; where it never changes sign, the strikes' own net does
  const gammaFlip = zeroNear(cum, S0) ?? zeroNear(gexByStrike.map(g => ({ x: g.strike, y: g.netGex })), S0);
  let pain = null, maxPainExpiry = null;
  if(single) for(const ch of chains){
    pain = maxPainOf(ch, S0);
    if(pain){ maxPainExpiry = ch.expiry; break; }
  }
  return {
    rows, prints, nextVols, ...t,
    pcVolRatio: t.callVol > 0 ? t.putVol / t.callVol : null,
    pcOiRatio: t.callOi > 0 ? t.putOi / t.callOi : null,
    gexByStrike, netGexTotal, callWall, putWall, gammaFlip, maxPain: pain?.strike ?? null, maxPainExpiry, spot: S0 || null,
  };
}

const SORTS = {
  unusual: r => r.unusualScore, premium: r => r.premium, volOi: r => r.volOi, volume: r => r.volume, recent: r => r.at ?? 0,
};
/** The rows that pass the filters, sorted (a new array). `recent`: the latest live print first, then by score. */
export function filterFlowRows(rows, { minPremium = 0, minVolOi = 0, kind = "all", sentiment = "all", otmOnly = false, maxDte = null, sort = "unusual" } = {}){
  const by = SORTS[sort] || SORTS.unusual;
  return (rows || []).filter(r => r.premium >= (minPremium || 0) && r.volOi >= (minVolOi || 0)
      && (kind === "all" || r.kind === kind) && (sentiment === "all" || r.sentiment === sentiment)
      && (!otmOnly || r.otm) && (maxDte == null || r.dte <= maxDte))
    .sort((a, b) => by(b) - by(a) || b.unusualScore - a.unusualScore || b.premium - a.premium || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The symbols a watchlist scan asks: stock perps as their stock, each once; no FRED series or ratios, and no
    currencies, futures or coins (Yahoo lists no options for them). */
export function radarSymbols(list, max = 8){
  const out = [];
  for(const s of list || []){
    const k = String(s || "").trim().toUpperCase();
    if(!k || isQuoteless(k) || /=[XF]$|-USD$/.test(k)) continue;
    const sym = baseEquitySymbol(k) || k;
    if(!out.includes(sym)) out.push(sym);
    if(out.length >= max) break;
  }
  return out;
}
