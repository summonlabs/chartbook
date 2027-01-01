/* ---------------- Options Lab: pure options-flow analysis (no DOM) ----------------
   Works on the chains js/optlab-model.js parseLabChain makes of Yahoo's /api/options:
   - one row per traded contract: Vol/OI, premium, quote side of the last trade, sentiment, tags, score
   - volume increments between two scans ("prints")
   - call / put and bullish / bearish totals, gamma exposure by strike, call / put wall, gamma flip, max pain
   GEX is dollars per 1% move, with dealers taken as long the calls and short the puts. */
import { isQuoteless } from "./userdata.js";
import { baseEquitySymbol } from "./optlab-model.js";
import { expiryClose } from "./options-model.js";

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

const FLIP_STEP = 0.0025, FLIP_REACH = 0.5;     // the prices tried, in parts of the stock's own: how far apart, and how far out
/** The price nearest `S0` where the gamma of every contract held, worked out again at that price (calls for, puts against),
    comes to nothing; null when there is none within half the stock's price. */
export function gammaFlipOf(chains, S0){
  const held = [];                      // [ln strike, volatility * sqrt(years), weight]
  for(const ch of chains){
    const years = (expiryClose(ch.expiry, ch.off ?? -5 * 3600) - ch.refTs) / (365 * DAY);
    if(!(years > 0)) continue;
    for(const row of ch.rows) for(const [c, sign] of [[row.call, 1], [row.put, -1]])
      if(pos(c?.oi) && pos(c.iv)) held.push([Math.log(row.strike), c.iv * Math.sqrt(years), sign * c.oi]);
  }
  if(!held.length || !pos(S0)) return null;
  // gamma * S^2 of a contract is S * n(d1) / sd, whatever the constants: only the sum's sign matters
  const total = S => held.reduce((sum, [k, sd, w]) => { const d = (Math.log(S) - k) / sd + sd / 2; return sum + w * Math.exp(-d * d / 2) / sd; }, 0);
  const at = total(S0), last = { 1: [S0, at], [-1]: [S0, at] };
  if(at === 0) return null;
  for(let n = 1; n * FLIP_STEP <= FLIP_REACH; n++) for(const dir of [1, -1]){
    const S = S0 * (1 + dir * n * FLIP_STEP), y = total(S);
    if(y * at < 0){
      let [a] = last[dir], b = S;
      for(let i = 0; i < 30; i++){ const m = (a + b) / 2; if(total(m) * at > 0) a = m; else b = m; }
      return (a + b) / 2;
    }
    last[dir] = [S, y];
  }
  return null;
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
  for(const g of gexByStrike){
    g.netGex = g.callGex + g.putGex;
    netGexTotal += g.netGex;
    if(g.callGex > topCall){ topCall = g.callGex; callWall = g.strike; }
    if(g.putGex < topPut){ topPut = g.putGex; putWall = g.strike; }
  }
  const S0 = pos(spot) || pos(chains[0]?.spot);
  const gammaFlip = single ? gammaFlipOf(chains, S0) : null;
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
export function radarSymbols(list){
  const out = [];
  for(const s of list || []){
    const k = String(s || "").trim().toUpperCase();
    if(!k || isQuoteless(k) || /=[XF]$|-USD$/.test(k)) continue;
    const sym = baseEquitySymbol(k) || k;
    if(!out.includes(sym)) out.push(sym);
  }
  return out;
}
