/* ---------------- Options Lab: OptionStrat + OptionsProfitCalculator controller ----------------
   Clean terminal & Fullscreen Studio edition:
   - Right sidebar rail tab (id: "optlab", order: 35) — flat hairline-divided, quick presets & saved
   - Bottom drawer mode with freely resizable options table grip (220px..1600px, dblclick resets)
   - Dedicated In-App Fullscreen Studio mode (#optlabFs, Alt+Shift+O) with pinned header/rail/scenario
     bar, live ticker search overlay, Split-view draggable vertical divider, and full-height canvas
   - Unified Builder / Optimizer / Flow / Saved views with live chart sync (optlabTick) */
import { $, toast } from "./dom.js";
import { state } from "./state.js";
import { topModal } from "./modal.js";
import { applyViewThemeAttrs } from "./theme.js";
import { getDoc, commit, onRemoteChange } from "./sync.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { registerSidebarTab } from "./sidebar.js";
import { showChartView } from "./layout.js";
import { openSearch } from "./search.js";
import { fetchOptions, fetchChart, fetchQuote, isAbortError, abortChannel } from "./api.js";
import { flatSymbols } from "./userdata.js";
import { activeOf } from "./watchlists-model.js";
import { expired } from "./options-model.js";
import { activeChart } from "./chart-instance.js";
import { heldQuote } from "./quote-store.js";
import { levelsChanged } from "./insights.js";
import { setSymbol } from "./loader.js";
import { setOptLabOpener } from "./options.js";
import { fmtPrice, fmtPct, fmtDay, fmtBig, fmtInt, pricePrec, DASH } from "./format.js";
import { downloadBlob } from "./screenshot.js";
import {
  DEFAULT_RATE,
  SYNTH_IV,
  MAX_LEGS,
  MAX_LEG_QTY,
  STRATEGY_GROUPS,
  STRATEGIES,
  strategyById,
  priceDecimals,
  strikeLabel,
  bsPrice,
  impliedVol,
  baseEquitySymbol,
  parseLabChain,
  overnightChain,
  nextUsOpen,
  horizonOf,
  sharesOpen,
  syntheticChain,
  buildTemplate,
  contractAt,
  legEntryPrice,
  strategySummary,
  autoRangePct,
  buildMatrix,
  buildCurves,
  strategyChartLevels,
  fmtSignedMoney,
  fmtMoneyAbs,
  fmtLegsSummary,
  fmtLegsEnglish,
  formatBreakevenText,
  dteLabel,
  newLegId,
  newStrategyId,
  cleanStrategy,
  cleanOptLabPrefs,
  exportMatrixCsv,
  expiryClose,
} from "./optlab-model.js";
import { priceHistory, closeOfDay } from "./optlab-prices.js";
import { SENTIMENTS, defaultSentimentTarget, formatOptMovePct, recommendStrategies } from "./optlab-optimizer.js";
import { renderPayoffChart, renderMiniPayoffSvg, renderRecCardChart } from "./optlab-chart.js";
import { renderHeatmap } from "./optlab-heatmap.js";
import { renderStrikeRail, renderMonthExpiryBar, closeLegPopover } from "./optlab-rail.js";
import { analyzeChainFlow, filterFlowRows, radarSymbols } from "./optlab-flow.js";

const ID = "optlab";
const CHAIN_TTL_MS = 60000, FAIL_COOLDOWN_MS = 60000, DAY = 86400, NY_OFF = -5 * 3600;
const OPTLAB_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 16h5l4-9 4 11h5"/><path d="M3 12h18" stroke-dasharray="2 2.5" opacity=".55"/></svg>';
const K = s => String(s || "").trim().toUpperCase();
const fin = v => typeof v === "number" && Number.isFinite(v);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
};
const btn = (cls, text, onClick, title = "") => {
  const b = el("button", cls, text);
  b.type = "button";
  if(title) b.title = title;
  b.addEventListener("click", onClick);
  return b;
};
/** On a change of number field `inp`: take(n) when it holds a number `ok` accepts. An empty or unfinished one ("", "-", "1e")
    is no change, never a zero: the field shows again what it held. */
const onNumber = (inp, ok, take) => {
  let was = inp.value;
  inp.addEventListener("change", () => {
    const text = String(inp.value ?? "").trim(), n = Number(text);
    if(!text || !fin(n) || !ok(n)){ inp.value = was; return; }
    was = text;
    take(n);
  });
};

/* ---------------- State ---------------- */
let started = false;
let sideTab = null, sideEl = null, sideGroup = "bullish";
let drawerApi = null, fsEl = null, viewCtx = null; // viewCtx: active mounted drawer or fullscreen DOM
const PAGES = [["build", "Builder"], ["optimizer", "Optimizer"], ["flow", "Flow"], ["saved", "Saved"]];
const isPage = p => PAGES.some(x => x[0] === p);
let page = "build";
let prefs = cleanOptLabPrefs(null);
let labSym = null, seenChartSym = null, lastLiveSpot = null, tickThrottle = 0;
let strategy = null;
const drafts = new Map();              // symbol -> the strategy left there when the lab went to another symbol, for the session
let fillPref = "mid", commPref = 0;    // what the user set under More: every new strategy starts with it
let preview = null;                    // a copy of the strategy with a strike where it is being dragged to
let activeExpiry = null;
let simIv = SYNTH_IV;
let rateNow = DEFAULT_RATE, rateAsked = false;
let ivShift = 0;
let dateFrac = 0;
let rangePct = null;
let savePopOpen = false, addPopOpen = false, morePopOpen = false, greeksOpen = false;
let paintFrame = 0, visFrame = 0, chartRO = null;

const newOptState = () => ({
  sentiment: "bullish",
  targetPrice: null,
  expectedMove: null,
  manualTarget: false,
  expiry: null,
  budget: "",   // "" = no limit
  balance: 0.5, // 0 = Max Return .. 1 = Max Chance
  results: [],
  ranFor: "",
});
let optState = newOptState();
let savedScope = "sym";

/* ---------------- Chain & rate cache ---------------- */
const chainCache = new Map();          // "SYM|<expiration>" or "SYM|first" -> {chain, raw (the answer), at, inflight, failed, failedAt, promise}
const symExpiries = new Map();

function chartSymbol(){
  const m = activeChart()?.model;
  return K(m?.symbol || "SPY");
}
/** Whose bars chart model `m` holds: while a new symbol's load is out, still the one's before it. */
const barsOf = m => m.shownView?.symbol ?? m.meta?.symbol ?? null;
/** The price the chart or a quote has of `sym` itself (a perp: the perp's), or null. */
function ownPrice(sym){
  const m = activeChart()?.model;
  if(m && K(m.symbol) === sym && K(barsOf(m) ?? sym) === sym){
    const last = m.candles?.length ? m.candles[m.candles.length - 1]?.close : null;
    if(fin(last) && last > 0) return last;
    if(fin(m.meta?.regularMarketPrice) && m.meta.regularMarketPrice > 0) return m.meta.regularMarketPrice;
  }
  const q = heldQuote(sym)?.q;
  if(fin(q?.regularMarketPrice) && q.regularMarketPrice > 0) return q.regularMarketPrice;
  return null;
}
/** The price of `sym`, or null while none is known: never a made-up one. */
function chartSpotFor(sym){
  const own = ownPrice(sym), se = symExpiries.get(sym);
  return own ?? (fin(se?.spot) && se.spot > 0 ? se.spot : null);
}
/** `sym` is a perp worked with the real options of its stock. */
const onStock = sym => { const se = symExpiries.get(sym); return !!se && !se.synthetic && !!se.optionSymbol && se.optionSymbol !== sym; };
/** The price the lab works `sym`'s options at. Real options: their own stock's, of the moment their prices are from (the
    chain's answer has both), whatever the chart shows: a perp trades while the stock does not. The Overnight preview: the
    perp's. Simulated ones: the chart's, else the nominal price they were made at. */
function labSpot(sym){
  const se = symExpiries.get(sym);
  if(se?.synthetic) return chartSpotFor(sym) ?? se.simSpot ?? null;
  if(se) return nightOn(sym) ? night.spot : fin(se.spot) && se.spot > 0 ? se.spot : null;
  const stock = baseEquitySymbol(sym);                       // (no chain yet)
  return stock ? ownPrice(stock) : chartSpotFor(sym);
}
/** The volatility the chances of `st` are worked out from: its first expiration's own (null while its chain is not here). */
const oddsIvOf = st => chainFor(st.symbol, horizonOf(st.legs))?.atmIv ?? null;

/* The Overnight preview (a perp of a stock with real options, while the stock's market is closed): every option again at the
   perp's price, as of the stock's next open. */
let overnight = false;
let night = { sym: null, spot: 0, at: 0, open: 0 };          // the perp's price it is worked out at, when that was taken, the next open
const nightReady = sym => onStock(sym) && ownPrice(sym) != null && [...chainCache].some(([k, e]) => k.startsWith(sym + "|") && e.chain?.closed);
const nightOn = sym => overnight && night.sym === sym && night.spot > 0;
function takeNight(sym){
  const at = Date.now();
  night = { sym, spot: ownPrice(sym) ?? 0, at, open: nextUsOpen(at / 1000, symExpiries.get(sym)?.off ?? NY_OFF) };
}
/** The strategy's legs at the prices of the mode shown. An entry the user typed, or a saved strategy's, stays: it was paid. */
function repriceForMode(){
  if(!strategy || strategy.symbol !== labSym) return;
  for(const l of strategy.legs){
    const paid = strategy.held || l.typed ? l.price : null;
    if(l.kind === "stock"){ if(paid == null && labSpot(labSym) != null) l.price = +labSpot(labSym).toFixed(priceDecimals(labSpot(labSym))); }
    else {
      const typed = l.typed;
      if(repriceLegFromChain(l) && paid != null){ l.price = paid; if(typed) l.typed = true; }      // (it stays typed: the next switch keeps it too)
    }
  }
}
function setOvernight(on){
  if(on && !nightReady(labSym)) return;
  overnight = on; preview = null;
  if(on) takeNight(labSym);
  if(!optState.manualTarget) Object.assign(optState, { targetPrice: null, expectedMove: null });
  optState.results = [];
  repriceForMode();
  payoffChanged();
}
/** What the head says of the price: {main, side}: the price worked at, and quietly the other one. */
function headPrice(sym){
  if(!onStock(sym)) return { main: fmtPrice(symExpiries.has(sym) ? labSpot(sym) : chartSpotFor(sym), chartPrec(sym)), side: "" };
  const se = symExpiries.get(sym), own = ownPrice(sym), stock = fmtPrice(se.spot, pricePrec(se.spot));
  return nightOn(sym) && page !== "flow" ? { main: `${se.optionSymbol} est. ${fmtPrice(night.spot, pricePrec(se.spot))}`, side: `last close ${stock}` }
    : { main: `${se.optionSymbol} ${stock}`, side: own == null ? "" : `perp ${fmtPrice(own, chartPrec(sym))}` };
}
function chartPrec(sym){
  const m = activeChart()?.model;
  const p = chartSpotFor(sym);
  return pricePrec(p, m && K(m.symbol) === sym ? m.meta?.priceHint : undefined);
}
/** Decimals of the Builder's prices: enough to tell the rows of a symbol under a cent apart. */
const labPrec = sym => Math.max(onStock(sym) ? pricePrec(symExpiries.get(sym).spot) : chartPrec(sym), priceDecimals(labSpot(sym)));

function askRate(){
  if(rateAsked) return;
  rateAsked = true;
  fetchQuote(["^IRX"], { channel: "optlab-rate" }).then(res => {
    const q = res?.data?.quoteResponse?.result?.[0];
    const v = q?.regularMarketPrice;
    if(fin(v) && v >= 0 && v < 20) setAutoRate(+(v / 100).toFixed(4));
  }).catch(() => {});
}
/** The Treasury rate came after chains and legs were solved at another: their volatilities are solved again, so that an
    entry at the market is worth the same at Now whichever came first. A rate the user typed stays. */
function setAutoRate(rate){
  const was = rateNow;
  if(rate === was) return;
  rateNow = rate;
  if(strategy && !strategy.rateManual && strategy.rate === was){
    for(const l of strategy.legs) if(l.kind !== "stock") l.iv = legIvAtRate(l, was, rate);
    strategy.rate = rate;
  }
  for(const e of chainCache.values()){
    if(!e.raw || !e.chain) continue;
    const ch = parseLabChain(e.raw, { r: rate, refTime: e.chain.refTs, history: e.history });
    if(ch) e.chain = { ...ch, symbol: e.chain.symbol };
  }
  for(const sym of symExpiries.keys()) refreshSyntheticChains(sym);
  levelsChanged();
  paintAllSoon();
}
/** The volatility that gives `leg` at rate `to` the value it has at rate `from`, at the instant its chain was solved. */
function legIvAtRate(leg, from, to){
  const ch = chainFor(strategy.symbol, leg.expiry), S = ch?.spot ?? labSpot(strategy.symbol), q = strategy.divYield || 0;
  if(!(S > 0)) return leg.iv;
  const T = Math.max(0, expiryClose(leg.expiry, ch?.off ?? NY_OFF) - (ch?.refTs ?? Date.now() / 1000)) / (365 * DAY);
  return impliedVol(bsPrice(S, leg.strike, T, from, q, leg.iv, leg.kind), S, leg.strike, T, to, q, leg.kind) ?? leg.iv;
}

const chainKey = (sym, date = null) => `${sym}|${date ?? "first"}`;
/** The loaded chain of exactly this expiration at the last close, or null. */
const closeChainFor = (sym, exp) => exp == null ? null : chainCache.get(chainKey(sym, exp))?.chain || null;
/** `chain` as the mode shows it: itself, or the Overnight preview's (worked out once per price of the perp). */
const nights = new WeakMap();
function inMode(sym, chain){
  if(!chain || chain.synthetic || !nightOn(sym)) return chain;
  const had = nights.get(chain);
  if(had?.at === night.at) return had.chain;
  const made = overnightChain(chain, night.spot, night.open);
  nights.set(chain, { at: night.at, chain: made });
  return made;
}
/** The loaded chain of exactly this expiration, or null. */
const chainFor = (sym, exp) => inMode(sym, closeChainFor(sym, exp));

function getChainsMap(sym){
  const out = new Map();
  const prefix = sym + "|";
  for(const [k, v] of chainCache){
    if(k.startsWith(prefix) && v.chain?.expiry != null) out.set(v.chain.expiry, inMode(sym, v.chain));
  }
  return out;
}
/** The selected expiration's own chain, or null while it is not here: never another expiration's prices under its date. */
const getActiveChain = sym => chainFor(sym, activeExpiry);
/** The contract of `kind` whose listed strike is nearest `strike` in `ch`, or null. */
function nearestContract(ch, strike, kind){
  let best = null;
  for(const rw of ch?.rows || []) if(rw[kind] && (!best || Math.abs(rw.strike - strike) < Math.abs(best.strike - strike))) best = rw;
  return best ? best[kind] : null;
}
/** The simulated chains of a symbol Yahoo has no options for (saysNoOptions). Resolves only the expiration asked for. */
function useSynthetic(sym, exp = null){
  const spot = chartSpotFor(sym);
  const prev = symExpiries.get(sym);
  const expiries = prev?.synthetic && prev.expiries?.length ? prev.expiries : null;
  const ch = syntheticChain(sym, spot, { iv: simIv, r: rateNow, expiry: exp, expiries });
  symExpiries.set(sym, { expiries: ch.expiries, off: ch.off, divYield: 0, spot, simSpot: ch.spot, synthetic: true, at: Date.now() });
  chainCache.delete(chainKey(sym));
  chainCache.set(chainKey(sym, ch.expiry), { chain: ch, at: Date.now(), inflight: false, failed: false });
  if(sym === labSym){
    if(activeExpiry == null || !ch.expiries.includes(activeExpiry)) activeExpiry = ch.expiry;
    ensureStrategy(sym);
    levelsChanged();
  }
  paintAllSoon();
  return exp == null || ch.expiry === exp ? ch : null;
}
function refreshSyntheticChains(sym){
  const se = symExpiries.get(sym);
  if(!se?.synthetic) return;
  const spot = labSpot(sym);
  for(const exp of se.expiries){
    const key = `${sym}|${exp}`;
    if(!chainCache.has(key)) continue;
    const ch = syntheticChain(sym, spot, { iv: simIv, r: rateNow, expiry: exp, expiries: se.expiries });
    chainCache.set(key, { chain: ch, at: Date.now(), inflight: false, failed: false });
  }
}

/** Yahoo's own word that a symbol has no options: an answer with no result, or with no expiration in it (checked live for
    unknown symbols, indices and crypto). An answer that is not one, or whose expirations have all passed, says nothing. */
function saysNoOptions(data){
  const r = data?.optionChain?.result;
  return Array.isArray(r) && !r[0]?.expirationDates?.length;
}
/** A refusal is the same word: 404 (a ratio, a FRED series, nothing found) or 400 (no symbol Yahoo could have). */
const refusesOptions = err => err?.status === 404 || err?.status === 400;
const HISTORY_TTL_MS = 600000;
const histories = new Map();           // option symbol -> {at, answer: the promise of priceHistory's}
/** The stock's own 5-minute prices of the last sessions, which place each last trade; null when they do not come. */
function historyOf(sym){
  const had = histories.get(sym);
  if(had && Date.now() - had.at < HISTORY_TTL_MS) return had.answer;
  const answer = fetchChart({ symbol: sym, interval: "5m", range: "5d" }, { channel: `optlab-hist:${sym}` }).then(res => priceHistory(res?.data)).catch(() => null)
    .then(h => { if(!h) histories.delete(sym); return h; });
  histories.set(sym, { at: Date.now(), answer });
  return answer;
}
/** An answer's chain. One without live quotes is worked out with where the stock was at each last trade. */
async function readChain(data, optionSymbol){
  const ch = parseLabChain(data, { r: rateNow, nowMs: Date.now() });
  if(!ch || ch.quoted || !ch.closed || !ch.rows.length) return { ch, history: null };
  const history = await historyOf(optionSymbol);
  return { ch: history ? parseLabChain(data, { r: rateNow, nowMs: Date.now(), history }) : ch, history };
}
/** A perp named like a listed symbol that is something else (a coin's BTC, an ETF's BTC): their prices are nowhere near. */
const notItsStock = (sym, stock) => { const own = ownPrice(sym); return own != null && stock > 0 && (own / stock > 2 || own / stock < 0.5); };
/** Keep a parsed answer: the symbol's expirations and, under its own expiration, the chain. */
function keepChain(sym, ch, raw, optionSymbol, history = null){
  ch.symbol = sym;
  ch.priceOf = optionSymbol;                                 // whose price ch.spot is
  if(symExpiries.get(sym)?.synthetic) for(const [k, e] of chainCache) if(e.chain?.synthetic && k.startsWith(sym + "|")) chainCache.delete(k);
  symExpiries.set(sym, { expiries: ch.expiries, off: ch.off, divYield: ch.divYield, spot: ch.spot, optionSymbol, synthetic: false, at: Date.now() });
  if(ch.expiry != null) chainCache.set(chainKey(sym, ch.expiry), { chain: ch, raw, history, at: Date.now(), inflight: false, failed: false });
}
/** The expiration nearest four weeks from now. */
function nearMonth(expiries){
  const target = Date.now() / 1000 + 28 * DAY;
  return expiries.reduce((b, e) => Math.abs(e - target) < Math.abs(b - target) ? e : b, expiries[0]);
}
/** The chain of one expiration (`date` null: the nearest one, and with it the list of expirations). Resolves null when it
    could not be had; a failure is then not asked again by itself for FAIL_COOLDOWN_MS (a repaint would ask forever), only
    with `force` (Retry, or the user choosing it again: askChain). */
function loadChain(sym, date = null, { force = false } = {}){
  const key = chainKey(sym, date);
  const existing = chainCache.get(key);
  const now = Date.now();
  if(!force && existing?.inflight) return existing.promise;
  if(!force && existing?.failed && now - existing.failedAt < FAIL_COOLDOWN_MS) return Promise.resolve(null);
  if(!force && existing?.chain && now - existing.at < CHAIN_TTL_MS && !existing.chain.synthetic) return Promise.resolve(existing.chain);
  const se = symExpiries.get(sym);
  if(!force && se?.synthetic){
    return Promise.resolve(useSynthetic(sym, date));
  }
  const querySym = se?.optionSymbol || baseEquitySymbol(sym) || sym;
  const entry = { chain: existing?.chain || null, raw: existing?.raw || null, at: 0, inflight: true, failed: false, failedAt: 0, promise: null };
  chainCache.set(key, entry);
  const known = () => symExpiries.get(sym)?.synthetic === false;       // it has options: one empty answer does not undo that
  const fail = () => {
    entry.inflight = false; entry.failed = true; entry.failedAt = Date.now();
    paintAllSoon();
    return null;
  };
  entry.promise = fetchOptions(querySym, date, { channel: `optlab:${sym}:${date ?? "first"}` }).then(async res => {
    if(chainCache.get(key) !== entry) return closeChainFor(sym, date);      // a newer answer is here (or the page was reset)
    const { ch, history } = await readChain(res?.data, querySym);
    if(chainCache.get(key) !== entry) return closeChainFor(sym, date);
    if(ch && querySym !== sym && notItsStock(sym, ch.spot)) return useSynthetic(sym, date);
    if(!ch?.expiries.length) return saysNoOptions(res?.data) && !known() ? useSynthetic(sym, date) : fail();
    keepChain(sym, ch, res.data, querySym, history);
    if(date == null) chainCache.delete(key);
    if(sym === labSym){
      if(activeExpiry == null || !ch.expiries.includes(activeExpiry)) activeExpiry = nearMonth(ch.expiries);
      if(activeExpiry !== ch.expiry && (date == null || !chainFor(sym, activeExpiry))) loadChain(sym, activeExpiry);
      ensureStrategy(sym);
      levelsChanged();
    }
    if(date != null && ch.expiry !== date) return fail();              // Yahoo answered with another expiration
    paintAllSoon();
    return ch;
  }).catch(err => {
    entry.inflight = false;
    const newer = chainCache.get(key);
    if(newer !== entry) return newer?.inflight ? newer.promise : closeChainFor(sym, date);
    if(isAbortError(err)){ paintAllSoon(); return null; }              // (a page that still needs it asks again: ensureChain)
    return refusesOptions(err) && !known() ? useSynthetic(sym, date) : fail();
  }).finally(() => {
    entry.inflight = false;
  });
  return entry.promise;
}
/** The user asks for an expiration: one that failed is asked again. */
const askChain = (sym, date = null) => loadChain(sym, date, { force: !!chainCache.get(chainKey(sym, date))?.failed });
/** A painted page needs this chain: asked once, unless it is here, on its way or failed. */
function ensureChain(sym, date = null){
  const e = chainCache.get(chainKey(sym, date));
  if(!e?.chain && !e?.inflight && !e?.failed) loadChain(sym, date);
}
const chainFailText = (sym, date = null) => `The ${date == null ? "" : fmtDay(date) + " "}option chain of ${sym} did not load.`;
/** What a page shows in place of a chain that is not here: that it is loading, or that it failed, with Retry. */
function chainNotice(sym, date = null){
  const e = chainCache.get(chainKey(sym, date)), box = el("div", "olab-empty olab-chain-note");
  if(!e?.failed || e.inflight){ box.textContent = `Loading ${date == null ? "" : fmtDay(date) + " "}option chain for ${sym}…`; return box; }
  box.append(el("p", null, chainFailText(sym, date)), btn("olab-btn", "Retry", () => { askChain(sym, date); paintAllSoon(); }));
  return box;
}

/* ---------------- Saved strategies (doc.optStrategies) ---------------- */
function savedMap(){
  const d = getDoc();
  return d?.optStrategies && typeof d.optStrategies === "object" && !Array.isArray(d.optStrategies) ? d.optStrategies : {};
}
function savedList(){
  return Object.values(savedMap()).map(cleanStrategy).filter(Boolean).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}
function saveStrategyToDoc(strat){
  const clean = cleanStrategy({ ...strat, savedAt: Date.now() });
  if(!clean) return false;
  const d = getDoc(); if(!d) return false;
  if(!d.optStrategies || typeof d.optStrategies !== "object" || Array.isArray(d.optStrategies)) d.optStrategies = {};
  d.optStrategies[clean.id] = clean;
  commit();
  updateBadge();
  levelsChanged();
  return true;
}
function deleteSavedStrategy(id){
  const d = getDoc(); if(!d?.optStrategies?.[id]) return;
  const backup = d.optStrategies[id];
  delete d.optStrategies[id];
  commit();
  updateBadge();
  levelsChanged();
  paintAllSoon();
  toast(`Deleted "${backup.name}"`, 5000, {
    id: "optlab-del",
    action: { label: "Undo", run: () => { const doc = getDoc(); if(!doc) return; doc.optStrategies = { ...(doc.optStrategies || {}), [backup.id]: backup }; commit(); updateBadge(); levelsChanged(); paintAllSoon(); } },
  });
}
function updateBadge(){
  if(!sideTab) return;
  const sym = chartSymbol();
  const n = savedList().filter(s => s.symbol === sym).length;
  sideTab.setBadge(n > 0 ? n : null);
}

/* ---------------- Strategy helpers ---------------- */
/* An answer that comes late changes nothing the user has moved on from: whoever waits for a chain takes a strategyOp()
   first and asks it afterwards. */
let opSeq = 0, editSeq = 0;
/** -> live(): still the newest such operation, on the same symbol and strategy (`edits`: and no leg edited since). */
function strategyOp({ edits = true } = {}){
  const op = ++opSeq, edit = editSeq, sym = labSym, id = strategy?.id ?? null;
  return () => op === opSeq && (!edits || edit === editSeq) && sym === labSym && (id == null || strategy?.id === id);
}
/** Every change of the lab's symbol goes through here: what was chosen for the old one (the Optimizer's target, the IV
    shift, the date, the price range, a pending operation, failed requests) does not carry over. False: it is that one. */
function setLabSymbol(sym){
  const next = K(sym);
  if(labSym === next) return false;
  if(strategy && strategy.symbol === labSym){
    if(nightOn(labSym)){ overnight = false; repriceForMode(); }        // (kept at the prices of the last close)
    if(strategy.legs.length) drafts.set(labSym, strategy); else drafts.delete(labSym);
  }
  labSym = next;
  activeExpiry = null; preview = null;
  rangePct = null; ivShift = 0; dateFrac = 0; overnight = false;
  Object.assign(optState, { targetPrice: null, expectedMove: null, manualTarget: false, expiry: null, results: [] });
  opSeq++;
  for(const [k, e] of chainCache) if(e.failed && k.startsWith(next + "|")) chainCache.delete(k);
  return true;
}
function syncSymbol(sym, { forceBuild = false } = {}){
  const next = K(sym || chartSymbol());
  if(setLabSymbol(next) && (forceBuild || strategy?.symbol !== next)){
    strategy = drafts.get(next) || null;                     // (what the user left here; nothing of the lab's own)
    const exps = strategy ? liveExpiries(strategy) : [];
    activeExpiry = exps[0] ?? null;
    for(const e of exps) ensureChain(next, e);
  }
  loadChain(next);
}
const liveExpiries = st => [...new Set(st.legs.filter(l => l.expiry && !expiredLeg(st, l)).map(l => l.expiry))].sort((a, b) => a - b);
/** Work on `st` (a saved strategy, a Flow contract): its symbol, its first live expiration, at Now. */
function openStrategy(st){
  const exps = liveExpiries(st);
  setLabSymbol(st.symbol);
  opSeq++; preview = null;
  strategy = st; strategy.held = true;
  activeExpiry = exps[0] ?? activeExpiry;
  rangePct = null; ivShift = 0; dateFrac = 0;
  askChain(st.symbol, activeExpiry);
  for(const e of exps.slice(1)) askChain(st.symbol, e);
  levelsChanged();
}
/** The strategy the lab works on, once the selected expiration's own chain is here: without legs until the user adds, picks or opens one. */
function ensureStrategy(sym){
  if(strategy && strategy.symbol === sym) return;
  const ch = getActiveChain(sym);
  if(!ch) return;
  strategy = { id: newStrategyId(), symbol: sym, name: "Custom Strategy", templateId: "custom", legs: [], fillMode: fillPref, commission: commPref, rate: rateNow, divYield: ch.divYield ?? 0, showOnChart: false };
}
/** Replace the strategy by a template's at the selected expiration, at once or when the chains it needs are here. */
function applyTemplate(templateId){
  const tpl = strategyById(templateId);
  if(!tpl) return;
  if(!labSym) setLabSymbol(chartSymbol());
  const sym = labSym, live = strategyOp(), asked = new Set();
  const farOf = near => {
    const later = tpl.multiExpiry ? (symExpiries.get(sym)?.expiries || []).filter(e => e > near) : [], aim = near + 30 * DAY;
    return later.length ? later.reduce((b, e) => Math.abs(e - aim) < Math.abs(b - aim) ? e : b) : null;
  };
  const say = msg => { toast(msg, 4500, { id: "optlab-tpl" }); paintAllSoon(); };      // (the menu goes back to the strategy that stays)
  const step = () => {
    const near = activeExpiry, farExp = near == null ? null : farOf(near);
    const missing = !chainFor(sym, near) ? near : farExp != null && !chainFor(sym, farExp) ? farExp : undefined;
    if(missing !== undefined){
      if(asked.has(missing)) return say(`${chainFailText(sym, missing)} ${tpl.name} was not applied.`);
      asked.add(missing);
      askChain(sym, missing).then(() => { if(live()) step(); });
      return;
    }
    const built = buildTemplate(templateId, getChainsMap(sym), { primaryExpiry: near, farExpiry: farExp, fillMode: fillPref, spot: labSpot(sym), rate: rateNow });
    if(!built) return say(tpl.multiExpiry && farExp == null
      ? `${tpl.name} needs an expiration after ${fmtDay(near)}, the last one listed. Choose an earlier one.`
      : `The strikes listed for ${fmtDay(near)} do not fit a ${tpl.name}.`);
    strategy = { ...built, showOnChart: strategy?.showOnChart ?? false, commission: commPref };
    preview = null;
    rangePct = null;
    payoffChanged();
  };
  step();
}
/** The instant "Now" stands for (s): when the prices of the strategy's own chains were taken, which is what their
    volatilities were solved at (chain.refTs), so that an entry at the market is worth ~$0 also while it is closed. */
function labNow(strat){
  let ref = 0;
  for(const l of strat.legs) ref = Math.max(ref, chainFor(strat.symbol, l.expiry)?.refTs || 0);
  return ref || Math.floor(Date.now() / 1000);
}
/** What the first column and the start of the date slider are called: in the Overnight preview it is the stock's next open. */
const nowLabel = sym => nightOn(sym) && night.open > Date.now() / 1000 ? `Open ${fmtDay(night.open)}` : "Now";
function evalTsNow(sum, nowTs){
  if(!sum?.horizonTs || sum.horizonTs <= nowTs || dateFrac <= 0) return nowTs;
  return Math.round(nowTs + (sum.horizonTs - nowTs) * Math.min(1, dateFrac));
}
/* Legs as they stand today. A saved trade, or one left open while prices moved, keeps what was paid; its volatility is the
   contract's own now, so that Now is what closing it is worth. A leg that has expired is settled at the stock's close of
   its day. */
const settles = new Map();             // "stock|expiration" -> {price, failed}
const expiredLeg = (st, l) => l.kind !== "stock" && l.expiry > 0 && expired(l.expiry, symExpiries.get(st.symbol)?.off ?? NY_OFF, Date.now());
const stockOf = sym => symExpiries.get(sym)?.optionSymbol || baseEquitySymbol(sym) || sym;
/** The stock's close on the day of `exp`: asked for once, null until it is here. */
function settleAt(sym, exp, { force = false } = {}){
  const stock = stockOf(sym), key = `${stock}|${exp}`, had = settles.get(key);
  if(had && !(force && had.failed)) return had.price;
  const entry = { price: null, failed: false };
  settles.set(key, entry);
  const days = (Date.now() / 1000 - exp) / DAY, range = days < 25 ? "1mo" : days < 350 ? "1y" : days < 1800 ? "5y" : "max";
  fetchChart({ symbol: stock, interval: "1d", range }, { channel: `optlab-settle:${key}` }).then(res => { entry.price = closeOfDay(res?.data, exp); }).catch(() => {})
    .then(() => { entry.failed = entry.price == null; levelsChanged(); paintAllSoon(); });
  return null;
}
/** Bring `st`'s legs up to now. False while the close an expired leg is settled at is not known. */
function refreshLegs(st){
  let known = true;
  for(const l of st?.legs || []){
    if(l.kind === "stock") continue;
    if(expiredLeg(st, l)){
      const at = settleAt(st.symbol, l.expiry);
      if(at != null) l.settled = at; else { delete l.settled; if(l.enabled !== false) known = false; }
      continue;
    }
    delete l.settled;
    const ch = chainFor(st.symbol, l.expiry), c = contractAt(ch, l.strike, l.kind);
    if(!(c?.iv > 0)) continue;
    const r = st.rate ?? DEFAULT_RATE, q = st.divYield || 0;
    // the chain's volatility was solved at its own rate and dividend: under others another one gives the same price
    l.iv = Math.abs(r - (ch.rate ?? r)) < 1e-9 && Math.abs(q - (ch.divYield ?? 0)) < 1e-9 ? c.iv
      : impliedVol(c.price, ch.spot, l.strike, Math.max(0, expiryClose(l.expiry, ch.off) - ch.refTs) / (365 * DAY), r, q, l.kind) ?? c.iv;
  }
  return known;
}
/** Every option that counts has expired, and no share is left open. */
const tradeOver = st => { const on = (st?.legs || []).filter(l => l.enabled !== false); const opt = on.filter(l => l.kind !== "stock"); return opt.length > 0 && opt.every(l => expiredLeg(st, l)) && !sharesOpen(on); };
const lastExpiry = st => Math.max(...st.legs.filter(l => l.enabled !== false && l.expiry).map(l => l.expiry));
/** What the figures, the heatmap and the chart show: the strike being dragged, else the strategy. */
const shown = () => preview || strategy;
/** Null without legs, and while no price of the symbol, or no close for an expired leg, is known. */
function currentSummary(strat = shown()){
  if(!strat?.legs.length || !refreshLegs(strat)) return null;
  const spot = labSpot(strat.symbol);
  if(spot == null) return null;
  const off = symExpiries.get(strat.symbol)?.off ?? NY_OFF, nowTs = labNow(strat);
  const chanceIv = oddsIvOf(strat), atNow = strategySummary(strat, { spot, chanceIv, nowTs, evalTs: nowTs, ivShift, off });
  const evalTs = evalTsNow(atNow, nowTs);
  return { sum: evalTs === nowTs ? atNow : strategySummary(strat, { spot, chanceIv, nowTs, evalTs, ivShift, off }), spot, off, nowTs, evalTs };
}
/** Put `leg` on contract `c` of `ch`: strike, price, volatility and expiration all from that one chain. */
function setLegContract(leg, ch, c, strat = strategy){
  delete leg.typed;
  Object.assign(leg, { kind: c.kind, expiry: ch.expiry, strike: c.strike, price: legEntryPrice(c, leg.side, strat.fillMode || "mid"), iv: c.iv ?? ch.atmIv ?? leg.iv });
}
/** Move `leg` to `strike` of its own expiration's chain. False, and nothing changed, when no such contract is listed. */
function setLegStrike(leg, strike, strat = strategy){
  const ch = chainFor(strat.symbol, leg.expiry), c = contractAt(ch, strike, leg.kind);
  if(!c) return false;
  setLegContract(leg, ch, c, strat);
  return true;
}
const repriceLegFromChain = leg => leg.kind !== "stock" && setLegStrike(leg, leg.strike);
const legTurns = new WeakMap();        // leg -> how often it was sent to another chain: only the last answer counts
/** Give `leg` another expiration or kind: the nearest listed strike, priced from that expiration's own chain. The leg
    stays as it was until that chain is here, and when it does not come. `follow`: the rail shows that expiration then. */
function relistLeg(leg, { expiry = leg.expiry, kind = leg.kind } = {}, { follow = false } = {}){
  const sym = labSym, turn = (legTurns.get(leg) || 0) + 1;
  legTurns.set(leg, turn);
  const land = () => {
    if(labSym !== sym || legTurns.get(leg) !== turn || !strategy?.legs.includes(leg)) return;
    const ch = chainFor(sym, expiry), c = nearestContract(ch, leg.strike, kind);
    if(c){
      setLegContract(leg, ch, c);
      if(follow) activeExpiry = expiry;
      markCustom();
    } else toast(ch ? `No ${kind} is listed for ${fmtDay(expiry)}.` : `${chainFailText(sym, expiry)} The leg was not changed.`, 4500, { id: "optlab-leg" });
    payoffChanged();
  };
  if(expiry === leg.expiry && chainFor(sym, expiry)) land();
  else askChain(sym, expiry).then(land);
}
function markCustom(){
  editSeq++;
  if(strategy) strategy.templateId = "custom";
}
/** Something the payoff depends on changed: the chart's lines and the pages follow. */
function payoffChanged(){
  levelsChanged();
  paintAllSoon();
}
/** "Chart lines" on or off for the strategy worked on, and for its saved copy (else the lines would come back from it). */
function setChartLines(on){
  if(!strategy) return;
  strategy.showOnChart = on;
  const d = getDoc(), kept = d?.optStrategies?.[strategy.id];
  if(kept && (kept.showOnChart === true) !== on){ d.optStrategies[strategy.id] = { ...kept, showOnChart: on }; commit(); }
  payoffChanged();
}

/* Shift, Narrow and Widen move whole strikes, all of them or none. */
/** Where the option legs' strikes go: Map(leg -> strike), or null when one would leave the list, or meet or cross another.
    targetOf(strikes low to high, for each the strikes listed for all its legs) -> the new strikes, null for none. */
function planMove(legs, targetOf){
  const opt = legs.filter(l => l.kind !== "stock"), ks = [...new Set(opt.map(l => l.strike))].sort((a, b) => a - b);
  const lists = ks.map(k => {
    const own = opt.filter(l => l.strike === k).map(l => ({ kind: l.kind, ch: chainFor(labSym, l.expiry) }));
    return (own[0].ch?.rows || []).map(rw => rw.strike).filter(x => own.every(o => contractAt(o.ch, x, o.kind)));
  });
  const to = targetOf(ks, lists);
  if(!ks.length || to.some((k, i) => k == null || (i > 0 && !(k > to[i - 1])))) return null;
  return new Map(opt.map(l => [l, to[ks.indexOf(l.strike)]]));
}
const sameNum = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));
/** The strike `n` places along `list` from `k`, or null. */
const along = (list, k, n) => { const i = list.findIndex(x => sameNum(x, k)); return i < 0 ? null : list[i + n] ?? null; };
const shiftBy = n => (ks, lists) => ks.map((k, i) => along(lists[i], k, n));
/** The lower half one strike out (dir 1) or in (-1), the upper half the other way; a middle strike is the body and stays,
    and wings as far from it on both sides stay so where the listed strikes are spaced unevenly. */
const widenBy = dir => (ks, lists) => {
  const out = [...ks], last = ks.length - 1, body = last % 2 === 0 ? ks[last / 2] : null;
  for(let i = 0, j = last; i < j; i++, j--){
    let lo = along(lists[i], ks[i], -dir), hi = along(lists[j], ks[j], dir);
    if(body != null && sameNum(body - ks[i], ks[j] - body)) while(lo != null && hi != null && !sameNum(body - lo, hi - body)){
      if((body - lo < hi - body) === (dir > 0)) lo = along(lists[i], lo, -dir); else hi = along(lists[j], hi, dir);
    }
    out[i] = lo; out[j] = hi;
  }
  return out;
};
/** Carry out a planMove, or say why nothing moved. */
function moveLegs(targetOf){
  preview = null;
  const plan = planMove(strategy.legs, targetOf);
  if(plan && [...plan].some(([l, k]) => k !== l.strike)){
    for(const [l, k] of plan) if(k !== l.strike) setLegStrike(l, k);
    markCustom();
  } else toast("The strikes cannot move further that way.", 3000, { id: "optlab-move" });
  payoffChanged();
}
/** A strike is being dragged to `strike` (`all`: every leg with it): the figures, the heatmap and the chart show it there. */
function previewMove(legId, strike, all){
  const at = strategy.legs.findIndex(x => x.id === legId), from = strategy.legs[at];
  preview = null;
  if(from && !sameNum(from.strike, strike)){
    const copy = { ...strategy, legs: strategy.legs.map(l => ({ ...l })) };
    if(all){
      const rows = chainFor(labSym, from.expiry)?.rows || [], idx = k => rows.findIndex(rw => sameNum(rw.strike, k));
      const plan = planMove(copy.legs, shiftBy(idx(strike) - idx(from.strike)));
      if(plan){ for(const [l, k] of plan) setLegStrike(l, k, copy); preview = copy; }
    } else if(setLegStrike(copy.legs[at], strike, copy)) preview = copy;
  }
  paintKpis();
  paintVisSoon();
}
const ESTIMATED = "There are no live quotes, so each price is an estimate: one volatility curve through the last trades, each matched with where the stock was at that moment, at the stock's closing price.";
const DELAYED = "Yahoo's option quotes are 15 minutes old, the stock's price is not. The Optimizer prices a trade of several options at these quotes: bought at the ask, sold at the bid.";
function statusMeta(sym){
  const se = symExpiries.get(sym);
  if(se?.synthetic) return { label: "Simulated", cls: "sim", tip: `Theoretical BSM chain (no Yahoo options for ${sym}). Adjust Sim IV in More ▾.` };
  const ch = getActiveChain(sym) || [...getChainsMap(sym).values()][0] || null;
  if(!ch){
    const failed = [null, activeExpiry].some(d => chainCache.get(chainKey(sym, d))?.failed);
    return failed ? { label: "Not loaded", cls: "", tip: `The option chain of ${sym} did not load.` } : { label: "Loading", cls: "", tip: `Loading the option chain of ${sym}.` };
  }
  if(se?.optionSymbol && se.optionSymbol !== sym){
    if(ch.overnight && page !== "flow") return { label: "Overnight estimate", cls: "", tip: `Every ${se.optionSymbol} option worked out again at the perp's price, for the stock's next open, at the volatility it had at the last close. No quote is shown: these are estimates.` };
    return { label: `${se.optionSymbol} options${ch.closed ? "" : " · delayed 15 min"}`, cls: "", tip: `The real options of ${se.optionSymbol}, at ${se.optionSymbol}'s own price${ch.closed ? ` at the last close (${ch.sessionDay || ""})` : ""}, not the perp's. ${!ch.closed ? DELAYED : !ch.quoted ? ESTIMATED : ""}`.trim() };
  }
  if(ch?.closed) return { label: "Closed", cls: "", tip: `Market closed: prices of the last session (${ch.sessionDay || "prior close"}). ${ch.quoted ? "" : ESTIMATED}`.trim() };
  return { label: "Delayed 15 min", cls: "", tip: DELAYED };
}

/* ---------------- Chart levels integration (via js/insights.js) ---------------- */
export function optlabChartLevels(sym){
  const k = K(sym);
  // breakevens do not depend on the price: before one is known, a strike sets the scale they are looked for at
  const levels = (st, shift) => !refreshLegs(st) || tradeOver(st) ? [] : strategyChartLevels(st, strategySummary(st, {
    spot: labSpot(k) ?? st.legs.find(l => l.strike)?.strike ?? st.legs[0]?.price, nowTs: labNow(st), off: symExpiries.get(k)?.off ?? NY_OFF, ivShift: shift }));
  if(strategy && strategy.showOnChart && K(strategy.symbol) === k && strategy.legs.length) return levels(strategy, ivShift);
  const draft = K(strategy?.symbol) === k ? null : drafts.get(k);
  if(draft?.showOnChart) return levels(draft, 0);
  // the strategy worked on speaks for its own saved copy: switched off there, it is off
  const pinned = savedList().find(s => s.symbol === k && s.showOnChart && s.id !== strategy?.id && s.id !== draft?.id);
  return pinned ? levels(pinned, 0) : [];
}

const NIGHT_MS = 30000;                // the preview follows the perp this often at most
/** The user is in one of the lab's fields: a repaint would take what is being typed. */
const typing = () => { const at = document.activeElement; return !!at && /^(INPUT|SELECT|TEXTAREA)$/.test(at.tagName || "") && !!viewCtx?.root?.contains?.(at); };
function paintHeadPrice(){
  if(!viewCtx?.symPx) return;
  const h = headPrice(labSym);
  viewCtx.symPx.textContent = h.main;
  viewCtx.symSide.textContent = h.side; viewCtx.symSide.hidden = !h.side;
}
/** Called by js/loader.js on symbol changes and bar updates. Keeps Sidebar, Drawer & Fullscreen in sync. */
export function optlabTick(){
  if(!started) return;
  const cSym = chartSymbol();
  const symChanged = seenChartSym !== null && cSym !== seenChartSym;
  seenChartSym = cSym;
  if(symChanged){
    updateBadge();
    if(isOptLabFullscreen() || isOptLabOpen() || sideTab?.isShown()){
      syncSymbol(cSym, { forceBuild: true });
      paintAllSoon();
    }
    return;
  }
  // A simulated chain made before the symbol had a price is made again at it
  const se = symExpiries.get(cSym);
  if(se?.synthetic && se.spot == null && chartSpotFor(cSym) != null){
    useSynthetic(cSym, labSym === cSym ? activeExpiry : null);
    refreshSyntheticChains(cSym);
  }
  // Gently refresh displayed spot readout if live price moved noticeably while visible
  if((isOptLabFullscreen() || isOptLabOpen()) && labSym === cSym){
    const s = chartSpotFor(cSym);
    const now = Date.now();
    if(s == null) return;
    if(onStock(cSym) && notItsStock(cSym, symExpiries.get(cSym).spot)){      // (the chart's price came after the chain)
      for(const k of [...chainCache.keys()]) if(k.startsWith(cSym + "|")) chainCache.delete(k);
      symExpiries.delete(cSym); drafts.delete(cSym); strategy = null; activeExpiry = null;
      useSynthetic(cSym);
      return;
    }
    if(lastLiveSpot !== null && s !== lastLiveSpot && now - tickThrottle > 1500){
      tickThrottle = now;
      lastLiveSpot = s;
      paintHeadPrice();
      // the options and the stock's price they are worked at come together: asked again while the market trades
      const e = chainCache.get(chainKey(cSym, activeExpiry));
      if(e?.chain?.closed === false && !e.inflight && now - e.at > CHAIN_TTL_MS && !typing()) loadChain(cSym, activeExpiry);
    } else if(lastLiveSpot === null) lastLiveSpot = s;
    if(nightOn(cSym) && now - night.at > NIGHT_MS && Math.abs(ownPrice(cSym) / night.spot - 1) > 0.001 && !preview && !typing()){
      takeNight(cSym);
      if(!optState.manualTarget) Object.assign(optState, { targetPrice: null, expectedMove: null });
      repriceForMode();
      payoffChanged();
    }
  }
}

/* ---------------- Open / Close: Drawer & Fullscreen Studio ---------------- */
export const isOptLabOpen = () => drawerOpen() === ID;
export const isOptLabFullscreen = () => !!fsEl && !fsEl.hidden;
export function toggleOptLab(p = null){
  if(isOptLabFullscreen()){ openOptLabFullscreen(p || page); return; }
  if(isOptLabOpen() && (!p || p === page)) closeDrawer(ID);
  else openOptLab(p);
}
export function openOptLab(p = null, opts = {}){
  askRate();
  if(opts.symbol) syncSymbol(opts.symbol);
  else if(!labSym) syncSymbol(chartSymbol());
  if(isPage(p)) page = p;
  if(isOptLabFullscreen()) closeOptLabFullscreen();
  if(isOptLabOpen()){ paintView(); return; }
  showChartView();
  drawerApi = openDrawer({
    id: ID,
    title: "Options Lab",
    mount: body => mountView(body, { isFs: false }),
    onClose: () => {
      closeLegPopover();
      drawerApi = null;
      if(viewCtx && !viewCtx.isFs){ stopFlow(); cleanupChartRO(); viewCtx = null; savePopOpen = false; addPopOpen = false; morePopOpen = false; }
    },
  });
  paintView();
}
export function openOptLabFullscreen(p = null, opts = {}){
  askRate();
  if(opts.symbol) syncSymbol(opts.symbol);
  else if(!labSym) syncSymbol(chartSymbol());
  if(isPage(p)) page = p;
  const wasOpen = isOptLabFullscreen(), before = document.activeElement;
  if(isOptLabOpen()) closeDrawer(ID);                       // (it gives focus back to what had opened it, when it held it)
  if(!wasOpen){
    const after = document.activeElement;
    fsOpener = after && after !== document.body ? after : before;
  }
  if(!fsEl){
    fsEl = el("section");
    fsEl.id = "optlabFs";
    fsEl.setAttribute("role", "region");
    fsEl.setAttribute("aria-label", "Options Lab Fullscreen Studio");
    document.body.append(fsEl);
  }
  applyViewThemeAttrs(fsEl, "optlab", state);
  fsEl.hidden = false;
  mountView(fsEl, { isFs: true });
  paintView();
  if(!wasOpen) coverPage(true);
  if(!topModal() && !fsEl.contains(document.activeElement)) viewCtx?.tabBtns.get(page)?.focus?.({ preventScroll: true });
}
/* The studio covers the whole page: what is under it takes no click, no Tab stop and is not read (inert). It is no modal
   layer of js/modal.js, which would block the shortcuts and the symbol search it is used with; a dialog over it that
   closes gives the page back (modal.js apply), so the page is watched and taken again while the studio is open. Dialogs,
   toasts and the phone's sign-in card are outside #app and stay usable. */
const COVERED = ["#app", "#welWrap"];
let fsOpener = null, fsGuard = null;
function coverPage(on){
  fsGuard?.disconnect(); fsGuard = null;
  const under = COVERED.map($).filter(Boolean);
  if(!on){ for(const x of under) x.inert = !!topModal(); return; }
  const hold = () => { for(const x of under) if(!x.inert) x.inert = true; };
  hold();
  if(typeof MutationObserver === "function"){
    fsGuard = new MutationObserver(hold);
    for(const x of under) fsGuard.observe(x, { attributes: true, attributeFilter: ["inert"] });
  }
}
/** Focus goes back to what opened the studio, or to the rail's Options Lab button when that is gone. */
function focusOpener(){
  const back = [fsOpener, $("#sideTab-optlab")].find(x => x && x !== document.body && x.isConnected && x.offsetParent !== null);
  fsOpener = null;
  back?.focus?.({ preventScroll: true });
}
export function closeOptLabFullscreen(){
  closeLegPopover();
  if(!fsEl || fsEl.hidden) return;
  const at = document.activeElement, held = !at || at === document.body || fsEl.contains(at);
  fsEl.hidden = true;
  coverPage(false);
  if(held) focusOpener(); else fsOpener = null;
  fsEl.textContent = "";
  if(viewCtx?.isFs){ stopFlow(); cleanupChartRO(); viewCtx = null; savePopOpen = false; addPopOpen = false; morePopOpen = false; }
}
export function toggleOptLabFullscreen(p = null){
  if(isOptLabFullscreen()) closeOptLabFullscreen();
  else openOptLabFullscreen(p || page);
}
/** Escape handler wired from js/main.js: closes leg inspector & popovers first, then exits Fullscreen. */
export function handleOptLabEscape(){
  if(closeLegPopover()){ paintAllSoon(); return; }
  if(savePopOpen || addPopOpen || morePopOpen){ savePopOpen = false; addPopOpen = false; morePopOpen = false; paintView(); return; }
  closeOptLabFullscreen();
}

function cleanupChartRO(){
  if(chartRO){ chartRO.disconnect(); chartRO = null; }
}
function paintAllSoon(){
  if(paintFrame) return;
  paintFrame = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : cb => setTimeout(cb, 16))(() => {
    paintFrame = 0;
    if(viewCtx) paintView();
    if(sideEl && sideTab?.isShown()) paintSidebar();
  });
}
function paintVisSoon(){
  if(!viewCtx || visFrame) return;
  visFrame = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : cb => setTimeout(cb, 16))(() => {
    visFrame = 0;
    if(viewCtx && page === "build") paintVisuals();
  });
}

/* ---------------- Right Sidebar Companion Tab (flat, hairline-divided) ---------------- */
function mountSidebar(panel){
  sideEl = panel;
  panel.classList.add("olab-side-panel");
  askRate();
  syncSymbol(chartSymbol());
  paintSidebar();
}
function paintSidebar(){
  if(!sideEl) return;
  const sym = chartSymbol();
  if(!labSym) syncSymbol(sym);
  else if(labSym !== sym && !viewCtx && (!strategy || !strategy.showOnChart)) syncSymbol(sym);   // an open view keeps its own symbol ("Follow")
  sideEl.textContent = "";

  const head = el("div", "olab-side-head");
  const symTxt = el("span", "olab-sym-txt num", sym);
  const hp = headPrice(sym);
  symTxt.append(el("span", "olab-sym-px", hp.main));         // ("—" while none is known)
  if(hp.side) symTxt.append(el("span", "olab-sym-side", hp.side));
  const sm = statusMeta(labSym);
  const tag = el("span", `olab-status-tag ${sm.cls}`, sm.label);
  tag.title = sm.tip;
  const actions = el("div", "olab-side-actions");
  actions.append(
    btn("olab-btn", "Drawer", () => openOptLab("build", { symbol: sym })),
    btn("olab-btn", "Fullscreen ⤢", () => openOptLabFullscreen("build", { symbol: sym }), "Open OptionStrat-style Fullscreen Studio (Alt+Shift+O)"),
    btn("olab-btn", "Optimizer", () => openOptLabFullscreen("optimizer", { symbol: sym }))
  );
  head.append(symTxt, el("span", "olab-acts-sp"), tag, actions);
  sideEl.append(head);

  const card = el("div", "olab-side-card");
  if(strategy && strategy.legs.length){
    const cur = currentSummary(strategy);
    const sum = cur?.sum;
    card.append(el("strong", null, strategy.symbol === sym ? strategy.name : `${strategy.symbol} · ${strategy.name}`), el("div", "olab-side-legs num", fmtLegsSummary(strategy.legs)));
    if(sum){
      const curves = buildCurves(strategy, { spot: cur.spot, evalTs: cur.evalTs, nowTs: cur.nowTs, off: cur.off, ivShift, samples: 48, summary: sum });
      card.append(renderMiniPayoffSvg(curves.points, { width: 220, height: 54, spot: cur.spot, ariaLabel: `${strategy.name} payoff` }));
      const kpi = el("div", "olab-side-kpis");
      const cell = (l, v, cls = "") => {
        const d = el("div", "olab-sk");
        d.append(el("span", "olab-sk-l", l), el("strong", "num " + cls, v));
        return d;
      };
      kpi.append(
        cell(sum.netCost >= 0 ? "Net debit" : "Net credit", fmtMoneyAbs(Math.abs(sum.netCost), 0)),
        tradeOver(strategy) ? cell("Expired", fmtDay(lastExpiry(strategy))) : cell("Chance", sum.pop != null ? fmtPct(sum.pop, { digits: 0 }) : DASH),
        cell("Max profit", fmtMoneyAbs(sum.maxProfit, 0), sum.maxProfit > 0 ? "up" : ""),
        cell("Max loss", fmtMoneyAbs(sum.maxLoss, 0), sum.maxLoss < 0 ? "down" : "")
      );
      card.append(kpi);
      card.append(el("div", "olab-side-greeks num",
        `Δ ${sum.now.delta.toFixed(2)}  ·  Γ ${sum.now.gamma.toFixed(3)}  ·  Θ ${fmtSignedMoney(sum.now.theta, 1)}  ·  ν ${fmtSignedMoney(sum.now.vega, 1)}`));
      const chkRow = el("label", "olab-chk");
      const box = el("input"); box.type = "checkbox"; box.checked = !!strategy.showOnChart;
      box.addEventListener("change", () => setChartLines(box.checked));
      chkRow.append(box, el("span", null, "Show breakevens & strikes on chart"));
      card.append(chkRow);
    }
  } else if(strategy){
    card.append(el("p", "olab-muted", "No positions. Pick a quick strategy below or click Add + in Builder."));
  } else if([null, activeExpiry].some(d => chainCache.get(chainKey(labSym, d))?.failed)){
    card.append(chainNotice(labSym, chainCache.get(chainKey(labSym))?.failed ? null : activeExpiry));
  } else {
    card.append(el("p", "olab-muted", "Loading option chain…"));
  }
  sideEl.append(card);

  const preSec = el("div", "olab-side-sec");
  preSec.append(el("h3", null, "Quick strategies"));
  const gTabs = el("div", "olab-grp-tabs");
  for(const g of STRATEGY_GROUPS){
    const b = btn("olab-grp-b", g.label, () => { sideGroup = g.id; paintSidebar(); });
    b.setAttribute("aria-pressed", String(sideGroup === g.id));
    gTabs.append(b);
  }
  const grid = el("div", "olab-preset-grid");
  for(const tpl of STRATEGIES.filter(s => s.group === sideGroup)){
    grid.append(btn("olab-preset-b", tpl.name, () => {
      syncSymbol(sym);
      applyTemplate(tpl.id);
      if(isOptLabFullscreen()) openOptLabFullscreen("build", { symbol: sym });
      else openOptLab("build", { symbol: sym });
    }));
  }
  preSec.append(gTabs, grid);
  sideEl.append(preSec);

  const list = savedList();
  const savSec = el("div", "olab-side-sec");
  savSec.append(el("h3", null, `Saved strategies (${list.length})`));
  if(!list.length){
    savSec.append(el("p", "olab-muted", "Save strategies in Options Lab to sync them across windows."));
  } else {
    const ordered = [...list.filter(s => s.symbol === sym), ...list.filter(s => s.symbol !== sym)].slice(0, 6);
    for(const s of ordered){
      const row = btn("olab-saved-mini", "", () => {
        openStrategy(cleanStrategy(s));
        openOptLab("build", { symbol: s.symbol });
      });
      row.append(el("strong", null, `${s.symbol} · ${s.name}`), el("small", "num", fmtLegsSummary(s.legs)));
      savSec.append(row);
    }
    if(list.length > 6) savSec.append(btn("dt-link", "View all saved ›", () => openOptLab("saved")));
  }
  sideEl.append(savSec);
}

/* ---------------- Unified Mount (Drawer & Fullscreen Studio) ---------------- */
function mountView(host, { isFs }){
  host.textContent = "";
  const root = el("div", `olab-root${isFs ? " is-fs" : ""}`);
  const top = el("div", isFs ? "olab-fs-top" : "olab-top");

  if(isFs){
    top.append(btn("olab-mini-btn outlined", "← Chart", closeOptLabFullscreen, "Return to chart (Esc)"));
  }

  const tabs = el("div", "olab-tabs");
  tabs.setAttribute("role", "group"); tabs.setAttribute("aria-label", "Options Lab page");
  const tabBtns = new Map();
  for(const [id, lbl] of PAGES){
    const b = btn("olab-tab", lbl, () => { closeLegPopover(); page = id; savePopOpen = false; addPopOpen = false; morePopOpen = false; paintView(); });
    tabs.append(b);
    tabBtns.set(id, b);
  }

  let symBtn, symName, symPx;
  const symSide = el("span", "olab-sym-side num", ""); symSide.hidden = true;
  if(isFs){
    symBtn = btn("olab-fs-sym num", "", () => openSearch("set"), "Search / change symbol");
    symName = el("span", null, "");
    symPx = el("span", "olab-fs-px", "");
    symBtn.append(symName, symPx, el("span", "olab-fs-caret", "▾"));
  } else {
    symBtn = el("span", "olab-sym-txt num");
    symName = el("span", null, "");
    symPx = el("span", "olab-sym-px", "");
    symBtn.append(symName, symPx);
  }

  const statusTag = el("span", "olab-status-tag");
  const modeSeg = el("div", "olab-seg olab-night");
  modeSeg.setAttribute("role", "group"); modeSeg.setAttribute("aria-label", "Prices");
  const nightBtns = [["Last close", false, "The stock's options at its last close"], ["Overnight preview", true, "Estimates: every option at the perp's price, for the stock's next open"]].map(([lbl, on, tip]) => {
    const b = btn("olab-seg-b", lbl, () => { if(nightOn(labSym) !== on) setOvernight(on); }, tip);
    modeSeg.append(b);
    return [b, on];
  });
  const followBtn = btn("olab-mini-btn outlined", "", () => { syncSymbol(chartSymbol(), { forceBuild: true }); paintView(); });
  const chartChkLbl = el("label", "olab-chk");
  const chartChk = el("input"); chartChk.type = "checkbox";
  chartChk.addEventListener("change", () => { setChartLines(chartChk.checked); paintSidebar(); });
  chartChkLbl.title = "Show strategy breakevens and strikes on the price chart";
  chartChkLbl.append(chartChk, el("span", null, "Chart lines"));
  const saveBtn = btn("olab-mini-btn outlined", "Save", () => { savePopOpen = !savePopOpen; addPopOpen = false; morePopOpen = false; paintView(); });
  const modeBtn = isFs
    ? btn("olab-mini-btn outlined", "Drawer", () => openOptLab(page), "Switch back to bottom drawer")
    : btn("olab-mini-btn outlined", "Fullscreen ⤢", () => openOptLabFullscreen(page), "Open OptionStrat-style Fullscreen Studio (Alt+Shift+O)");

  if(isFs){
    top.append(symBtn, symSide, statusTag, modeSeg, tabs, followBtn, el("span", "olab-acts-sp"), chartChkLbl, saveBtn, modeBtn);
  } else {
    top.append(tabs, symBtn, symSide, statusTag, modeSeg, followBtn, el("span", "olab-acts-sp"), chartChkLbl, saveBtn, modeBtn);
  }

  const pop = el("div", "olab-pop");
  const main = el("div", isFs ? "olab-main olab-fs-main" : "olab-main");

  root.append(top, pop, main);
  host.append(root);
  viewCtx = { isFs, root, tabBtns, symName, symPx, symSide, modeSeg, nightBtns, statusTag, followBtn, chartChk, saveBtn, pop, saveForm: null, main, visHost: null, kpiHost: null, sliderHost: null, railHost: null };
}

function doExportCsv(){
  if(!strategy?.legs?.length) return;
  const cur = currentSummary(strategy);
  if(!cur) return;
  const mat = buildMatrix(strategy, { spot: cur.spot, nowTs: cur.nowTs, rangePct, ivShift, off: cur.off, mode: prefs.mode, rowCount: prefs.rowCount, summary: cur.sum, nowLabel: nowLabel(strategy.symbol) });
  const csv = exportMatrixCsv(mat, strategy);
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `optlab-${strategy.symbol}-${strategy.templateId}.csv`);
  toast("Exported P&L matrix CSV", 2400, { id: "optlab-csv" });
}

function paintView(){
  if(!viewCtx) return;
  if(!labSym) syncSymbol(chartSymbol());
  const cSym = chartSymbol();
  const spot = labSpot(labSym);
  const prec = labPrec(labSym);
  const sm = statusMeta(labSym);
  if(drawerApi && !viewCtx.isFs) drawerApi.setTitle(`Options Lab · ${labSym} · ${PAGES.find(x => x[0] === page)[1]}`);
  for(const [id, b] of viewCtx.tabBtns) b.setAttribute("aria-pressed", String(id === page));
  viewCtx.symName.textContent = labSym;
  paintHeadPrice();
  viewCtx.modeSeg.hidden = !nightReady(labSym) || page === "flow";        // (Flow is what was traded)
  for(const [b, on] of viewCtx.nightBtns) b.setAttribute("aria-pressed", String(nightOn(labSym) === on));
  viewCtx.statusTag.textContent = sm.label;
  viewCtx.statusTag.className = `olab-status-tag ${sm.cls}`;
  viewCtx.statusTag.title = sm.tip;
  viewCtx.followBtn.hidden = labSym === cSym;
  viewCtx.followBtn.textContent = `Follow ${cSym}`;
  viewCtx.chartChk.checked = !!strategy?.showOnChart;
  const hasLegs = !!strategy?.legs?.length;
  viewCtx.saveBtn.disabled = !hasLegs;
  if(!hasLegs) savePopOpen = false;

  // Inline Save popover: its form stays in place over a repaint (what is typed, the cursor, focus); a name not touched
  // yet follows the strategy
  if(savePopOpen && strategy){
    viewCtx.pop.hidden = false;
    const f = viewCtx.saveForm;
    if(!f) buildSaveForm();
    else if(f.inp.value === f.name && f.name !== strategy.name) f.inp.value = f.name = strategy.name;
  } else {
    viewCtx.pop.textContent = "";
    viewCtx.pop.hidden = true;
    viewCtx.saveForm = null;
  }

  // The Flow page stays in place (its scroll, focus and open menus) and refreshes only what changed
  if(page === "flow" && viewCtx.flow){ refreshFlow(); return; }
  if(page !== "flow") stopFlow();
  viewCtx.flow = null;
  cleanupChartRO();
  viewCtx.main.textContent = "";
  if(page === "flow") buildFlowPage();
  else if(page === "build") paintBuildPage(prec);
  else if(page === "optimizer") paintOptimizerPage(spot, prec);
  else paintSavedPage();
}

function buildSaveForm(){
  const form = el("form", "olab-save-form");
  const inp = el("input", "scr-field");
  inp.value = strategy.name; inp.maxLength = 60; inp.placeholder = "Strategy name";
  const go = el("button", "olab-btn", "Save strategy"); go.type = "submit";
  const cancel = btn("olab-mini-btn", "Cancel", () => { savePopOpen = false; paintView(); });
  form.addEventListener("submit", e => {
    e.preventDefault();
    const name = inp.value.trim().slice(0, 60) || strategy.name || "Custom Strategy", kept = savedMap()[strategy.id];
    // under another name it is another strategy: the one saved before stays as it is
    const next = { ...strategy, name, ...(kept && kept.name !== name ? { id: newStrategyId() } : {}) };
    if(!saveStrategyToDoc(next)) return;
    strategy = next;
    savePopOpen = false;
    levelsChanged();
    toast(`Saved "${name}"`, 2500, { id: "optlab-save" });
    paintView(); paintSidebar();
  });
  form.append(el("span", null, "Save as"), inp, go, cancel);
  viewCtx.pop.textContent = "";
  viewCtx.pop.append(form);
  viewCtx.saveForm = { inp, name: strategy.name };
  if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => inp.focus?.());
}

/* ---- Build Page ---- */
/** The user picks the expiration to look at: its chain is asked for (again, if it had failed). */
function selectExpiry(exp){
  activeExpiry = exp;
  askChain(labSym, exp);
  paintView();
}
function paintBuildPage(prec){
  ensureChain(labSym, activeExpiry);
  ensureStrategy(labSym);
  refreshLegs(strategy);
  preview = null;                                            // (the chip being dragged goes with the old rail)
  const se = symExpiries.get(labSym);
  const spot = labSpot(labSym);
  const ch = getActiveChain(labSym);
  if(!strategy){
    if(se?.expiries?.length) viewCtx.main.append(renderMonthExpiryBar({ expiries: se.expiries, activeExpiry, off: se.off, onSelect: selectExpiry }));
    viewCtx.main.append(chainNotice(labSym, activeExpiry));
    return;
  }

  // 1. Streamlined Build top strip: Strategy ▾ · + Add ▾ · Positions (N) · Greeks ▾
  const bar = el("div", "olab-ctrl-bar");
  const sel = el("select", "scr-field olab-tpl-sel");
  sel.setAttribute("aria-label", "Strategy template");
  for(const g of STRATEGY_GROUPS){
    const og = el("optgroup"); og.label = g.label;
    for(const t of STRATEGIES.filter(x => x.group === g.id)){
      const o = el("option", null, t.name); o.value = t.id; og.append(o);
    }
    sel.append(og);
  }
  const cust = el("option", null, strategy.legs.length ? "Custom" : "Choose a strategy"); cust.value = "custom"; sel.append(cust);
  sel.value = STRATEGIES.some(x => x.id === strategy.templateId) ? strategy.templateId : "custom";
  sel.addEventListener("change", () => { if(sel.value !== "custom"){ closeLegPopover(); applyTemplate(sel.value); } });

  const addBtn = btn("olab-btn", "Add +", () => { addPopOpen = !addPopOpen; morePopOpen = false; paintView(); });
  addBtn.setAttribute("aria-pressed", String(addPopOpen));
  const posBtn = btn("olab-mini-btn outlined", `Positions (${strategy.legs.length})`, () => { prefs.legsOpen = !prefs.legsOpen; paintView(); });
  posBtn.setAttribute("aria-pressed", String(prefs.legsOpen));
  const gkBtn = btn("olab-mini-btn", greeksOpen ? "Greeks ▴" : "Greeks ▾", () => { greeksOpen = !greeksOpen; paintKpis(); gkBtn.textContent = greeksOpen ? "Greeks ▴" : "Greeks ▾"; gkBtn.setAttribute("aria-pressed", String(greeksOpen)); });
  gkBtn.setAttribute("aria-pressed", String(greeksOpen));

  bar.append(sel, el("span", "olab-acts-sp"), addBtn, posBtn, gkBtn);
  viewCtx.main.append(bar);

  // Optional Add Leg popover strip
  if(addPopOpen){
    const strip = el("div", "olab-assume");
    strip.append(
      btn("olab-mini-btn outlined olab-add-c", "+ Buy Call", () => { addLeg("call"); addPopOpen = false; }),
      btn("olab-mini-btn outlined olab-add-p", "+ Buy Put", () => { addLeg("put"); addPopOpen = false; }),
      btn("olab-mini-btn outlined", "+ 100 Shares", () => { addLeg("stock"); addPopOpen = false; }),
      btn("olab-mini-btn outlined", prefs.chainOpen ? "Hide chain table" : "Browse option chain", () => { prefs.chainOpen = !prefs.chainOpen; addPopOpen = false; paintView(); }),
      el("span", "olab-acts-sp"),
      btn("olab-mini-btn", "Close", () => { addPopOpen = false; paintView(); })
    );
    viewCtx.main.append(strip);
  }

  // 2. OptionStrat Month-Grouped Expiration Bar & Minimal Strike Ruler (with floating Leg Inspector popover)
  const railHost = el("div", "olab-rail-host");
  viewCtx.railHost = railHost;
  viewCtx.main.append(railHost);                             // (in the page first: the ruler is scrolled to its place as it is made)
  renderStrikeRail(railHost, {
    chain: ch,
    expiries: se?.expiries || (activeExpiry == null ? [] : [activeExpiry]),
    activeExpiry,
    off: se?.off,
    strategy,
    spot,
    prec,
    chainOpen: prefs.chainOpen,
    onSelectExpiry: selectExpiry,
    onMoveAllToExpiry: moveLegsToExpiry,
    onPreviewLeg: previewMove,
    onPreviewEnd: () => { if(preview){ preview = null; paintKpis(); paintVisSoon(); } },
    onMoveLeg: (legId, newStrike) => {
      const l = strategy.legs.find(x => x.id === legId);
      preview = null;
      if(!l) return;
      if(setLegStrike(l, newStrike)) markCustom();
      else toast(`No ${l.kind} is listed at ${strikeLabel(newStrike)}.`, 2400, { id: "optlab-leg" });
      payoffChanged();
    },
    onEditLeg: (legId, patch) => {
      const l = strategy.legs.find(x => x.id === legId);
      if(!l) return;
      const expiry = patch.expiry ?? l.expiry, kind = patch.kind ?? l.kind;
      if(expiry !== l.expiry || kind !== l.kind){ relistLeg(l, { expiry, kind }, { follow: expiry !== l.expiry }); return; }
      if(patch.side != null) l.side = patch.side;
      if(patch.qty != null) l.qty = Math.max(1, Math.min(MAX_LEG_QTY, patch.qty));
      if(patch.price != null){ l.price = patch.price; l.typed = true; }
      if(patch.ivOffset != null) l.ivOffset = patch.ivOffset;
      if(patch.enabled != null) l.enabled = patch.enabled;
      if(patch.reprice) repriceLegFromChain(l);
      markCustom();
      payoffChanged();
    },
    onRemoveLeg: legId => removeLeg(legId),
    onShiftAll: step => moveLegs(shiftBy(step)),
    onPickContract: (kind, side, strike, exp) => addContract(kind, side, strike, exp),
  });
  if(!ch) viewCtx.main.append(chainNotice(labSym, activeExpiry));

  // 3. 5 Centered Summary Stats (OptionStrat-faithful, UNLOCKED Chance of Profit)
  const kpiHost = el("div", "olab-stats5-wrap");
  viewCtx.kpiHost = kpiHost;
  viewCtx.main.append(kpiHost);

  // 4. Collapsible Editable Legs Table (default closed)
  if(prefs.legsOpen) viewCtx.main.append(buildLegsTable(se, prec));

  // 5. Scenario Sliders + Bottom Mode Bar (pinned to bottom in Fullscreen via CSS order:10)
  const sliderHost = el("div", "olab-sliders");
  viewCtx.sliderHost = sliderHost;
  viewCtx.main.append(sliderHost);

  // 6. Visualization Viewport (unlimited height in Fullscreen & freely resizable in Drawer)
  const visHost = el("div", `olab-vis view-${prefs.view}`);
  if(!viewCtx.isFs && prefs.visHeight){
    visHost.classList.add("has-h");
    visHost.style.setProperty("--olab-vis-h", `${prefs.visHeight}px`);
  }
  visHost.style.setProperty("--olab-split", `${Math.round(prefs.splitRatio * 100)}%`);
  viewCtx.visHost = visHost;
  viewCtx.main.append(visHost);

  // Bottom resize grip in Drawer mode so the options table can be dragged way down (up to 1600px)
  if(!viewCtx.isFs){
    const grip = el("div", "olab-vis-grip");
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "horizontal");
    grip.title = "Drag to resize table / chart height (double-click to reset)";
    grip.addEventListener("pointerdown", e => {
      if(e.button !== 0 && e.button != null) return;
      e.preventDefault();
      try{ grip.setPointerCapture?.(e.pointerId); }catch{}
      grip.classList.add("dragging");
      const y0 = e.clientY;
      const h0 = visHost.getBoundingClientRect().height || 360;
      const onMove = mv => {
        const next = Math.max(220, Math.min(1600, Math.round(h0 + (mv.clientY - y0))));
        prefs.visHeight = next;
        visHost.classList.add("has-h");
        visHost.style.setProperty("--olab-vis-h", `${next}px`);
        paintVisSoon();
      };
      const onUp = () => {
        grip.classList.remove("dragging");
        grip.removeEventListener("pointermove", onMove);
        grip.removeEventListener("pointerup", onUp);
        grip.removeEventListener("pointercancel", onUp);
      };
      grip.addEventListener("pointermove", onMove);
      grip.addEventListener("pointerup", onUp);
      grip.addEventListener("pointercancel", onUp);
    });
    grip.addEventListener("dblclick", () => {
      prefs.visHeight = null;
      visHost.classList.remove("has-h");
      visHost.style.removeProperty("--olab-vis-h");
      paintVisSoon();
    });
    viewCtx.main.append(grip);
  }

  paintKpis();
  paintSliders();
  paintVisuals();
}

/** All option legs to one expiration, each on its nearest listed strike there: all of them or none. */
function moveLegsToExpiry(exp){
  const sym = labSym, live = strategyOp({ edits: false });
  askChain(sym, exp).then(() => {
    if(!live()) return;
    const ch = chainFor(sym, exp), to = strategy.legs.filter(l => l.kind !== "stock").map(l => [l, nearestContract(ch, l.strike, l.kind)]);
    if(!ch || to.some(([, c]) => !c)){
      toast(ch ? `${fmtDay(exp)} does not list every leg's contract. The legs were not moved.` : `${chainFailText(sym, exp)} The legs were not moved.`, 4500, { id: "optlab-leg" });
      paintAllSoon();
      return;
    }
    for(const [l, c] of to){ legTurns.set(l, (legTurns.get(l) || 0) + 1); setLegContract(l, ch, c); }
    payoffChanged();
  });
}
/** Add one contract of expiration `exp`: its price, volatility and date from that expiration's own chain, or not at all. */
function addContract(kind, side, strike, exp){
  if(strategy.legs.length >= MAX_LEGS){ toast(`Maximum ${MAX_LEGS} legs reached`, 2400); return; }
  const ch = chainFor(labSym, exp), c = contractAt(ch, strike, kind);
  if(!c){ toast(`The ${exp == null ? "" : fmtDay(exp) + " "}option chain is not loaded, so no leg was added.`, 3000, { id: "optlab-leg" }); paintAllSoon(); return; }
  const leg = { id: newLegId(), kind, side, qty: 1, strike: null, expiry: null, price: 0, iv: SYNTH_IV, ivOffset: 0, enabled: true };
  setLegContract(leg, ch, c);
  strategy.legs.push(leg);
  markCustom();
  payoffChanged();
}
function addLeg(kind){
  const spot = labSpot(labSym);
  if(kind !== "stock"){
    addContract(kind, 1, nearestContract(getActiveChain(labSym), spot, kind)?.strike, activeExpiry);
    return;
  }
  if(strategy.legs.length >= MAX_LEGS){ toast(`Maximum ${MAX_LEGS} legs reached`, 2400); return; }
  if(spot == null){ toast(`No price of ${labSym} is known yet, so no shares were added.`, 3000, { id: "optlab-leg" }); return; }
  strategy.legs.push({ id: newLegId(), kind: "stock", side: 1, qty: 100, strike: null, expiry: null, price: +spot.toFixed(priceDecimals(spot)), iv: 0, ivOffset: 0, enabled: true });
  markCustom();
  payoffChanged();
}

function removeLeg(legId){
  if(!strategy) return;
  closeLegPopover();
  strategy.legs = strategy.legs.filter(x => x.id !== legId);
  if(!strategy.legs.length){ rangePct = null; savePopOpen = false; }
  markCustom();
  levelsChanged();
  paintAllSoon();
}

function buildLegsTable(se, prec){
  const wrap = el("div", "olab-legs-wrap");
  if(!strategy.legs.length){
    wrap.append(el("div", "olab-empty", "No positions. Click Add + above, choose a strategy template, or pick a strike from the option chain."));
    return wrap;
  }
  const t = el("table", "olab-legs");
  const thead = el("thead"), hr = el("tr");
  for(const h of ["On", "Side", "Qty", "Type", "Expiry", "Strike", "Entry price", "IV / ±offset", "Δ", ""]){
    const th = el("th", null, h); th.scope = "col"; hr.append(th);
  }
  thead.append(hr);
  const tbody = el("tbody");
  const map = getChainsMap(labSym);
  const exps = se?.expiries || [...map.keys()].sort((a, b) => a - b);

  for(const l of strategy.legs){
    const tr = el("tr");
    if(l.enabled === false) tr.classList.add("disabled");
    const td = (node, cls = "") => { const c = el("td", cls); c.append(node); return c; };

    const chk = el("input"); chk.type = "checkbox"; chk.checked = l.enabled !== false;
    chk.addEventListener("change", () => { l.enabled = chk.checked; levelsChanged(); paintAllSoon(); });

    const sideB = btn(`olab-side-b ${l.side > 0 ? "buy" : "sell"}`, l.side > 0 ? "Buy" : "Sell", () => {
      l.side = -l.side; repriceLegFromChain(l); markCustom(); levelsChanged(); paintAllSoon();
    });

    const qtyIn = el("input", "scr-field num olab-qty"); qtyIn.type = "number"; qtyIn.min = "1"; qtyIn.max = String(MAX_LEG_QTY); qtyIn.value = String(l.qty);
    onNumber(qtyIn, n => n > 0, n => { l.qty = Math.max(1, Math.min(MAX_LEG_QTY, Math.round(n))); payoffChanged(); });

    const typeSel = el("select", "scr-field olab-type-sel");
    for(const [id, lbl] of [["call", "Call"], ["put", "Put"], ["stock", "Shares"]]){
      const o = el("option", null, lbl); o.value = id; typeSel.append(o);
    }
    typeSel.value = l.kind;
    typeSel.addEventListener("change", () => {
      const next = typeSel.value;
      if(next === l.kind) return;
      if(next !== "stock" && l.kind !== "stock"){ relistLeg(l, { kind: next }); return; }      // call <-> put: quantity, strike and date stay
      const at = labSpot(labSym), ac = getActiveChain(labSym), c = next === "stock" ? null : nearestContract(ac, at, next);
      if(next === "stock" ? at == null : !c){
        toast(next === "stock" ? `No price of ${labSym} is known yet.` : "The selected expiration's option chain is not loaded.", 3000, { id: "optlab-leg" });
        paintAllSoon();
        return;
      }
      if(next === "stock") Object.assign(l, { kind: next, strike: null, expiry: null, qty: 100, price: +at.toFixed(priceDecimals(at)), iv: 0 });
      else { l.qty = 1; setLegContract(l, ac, c); }
      markCustom();
      payoffChanged();
    });

    const expTd = el("td");
    const kTd = el("td");
    const ivTd = el("td", "num");
    let legDelta = l.side * l.qty;

    if(l.kind === "stock"){
      expTd.textContent = "—"; kTd.textContent = "—"; ivTd.textContent = "—";
    } else {
      const eSel = el("select", "scr-field olab-exp-sel");
      for(const e of exps.includes(l.expiry) ? exps : [l.expiry, ...exps]){
        const o = el("option", null, `${fmtDay(e)} (${expiredLeg(strategy, l) && e === l.expiry ? "expired" : dteLabel(e, se?.off)})`); o.value = String(e); eSel.append(o);
      }
      eSel.value = String(l.expiry);
      eSel.addEventListener("change", () => { const e = +eSel.value; if(e !== l.expiry) relistLeg(l, { expiry: e }); });
      expTd.append(eSel);

      const ch = map.get(l.expiry) || null;                  // its own chain only: while that is not here, its one strike
      const kSel = el("select", "scr-field num olab-k-sel");
      const ks = (ch?.rows || []).filter(rw => rw[l.kind]).map(rw => rw.strike);
      for(const k of ks.includes(l.strike) ? ks : [l.strike, ...ks]){
        const o = el("option", null, String(k)); o.value = String(k); kSel.append(o);
      }
      kSel.value = String(l.strike);
      kSel.addEventListener("change", () => { if(setLegStrike(l, +kSel.value)) markCustom(); payoffChanged(); });
      kTd.append(kSel);

      const c = contractAt(ch, l.strike, l.kind);
      legDelta = c ? l.side * l.qty * 100 * (c.delta ?? 0) : 0;
      const ivWrap = el("div", "olab-iv-cell");
      ivWrap.append(el("span", "num", fmtPct(l.iv, { digits: 0 })));
      const offIn = el("input", "scr-field num olab-ivoff");
      offIn.type = "number"; offIn.step = "1"; offIn.min = "-50"; offIn.max = "100";
      offIn.value = String(Math.round((l.ivOffset || 0) * 100));
      offIn.title = "Per-leg IV offset (percentage points)";
      onNumber(offIn, () => true, n => { l.ivOffset = n / 100; payoffChanged(); });
      ivWrap.append(offIn);
      ivTd.append(ivWrap);
    }

    const pxWrap = el("div", "olab-px-cell");
    const pxIn = el("input", "scr-field num olab-px"); pxIn.type = "number"; pxIn.step = "0.01"; pxIn.min = "0"; pxIn.value = l.price.toFixed(priceDecimals(l.strike ?? l.price));
    const entryPx = n => +n.toFixed(priceDecimals(l.strike ?? n, 4));
    onNumber(pxIn, n => n >= 0, n => { l.price = entryPx(n); l.typed = true; payoffChanged(); });
    pxWrap.append(pxIn);
    if(l.kind !== "stock"){
      const c = contractAt(map.get(l.expiry), l.strike, l.kind);
      if(c){
        for(const [lbl, val] of [["B", c.bid], ["M", c.mid ?? c.price], ["A", c.ask]]){
          if(val == null) continue;
          pxWrap.append(btn("olab-qb", lbl, () => { l.price = entryPx(val); if(lbl === "M") delete l.typed; else l.typed = true; payoffChanged(); }, `${lbl}: ${fmtPrice(val, prec)}`));
        }
      }
    }

    const actsTd = el("td", "olab-leg-acts");
    actsTd.append(
      btn("rs-x", "⧉", () => { if(strategy.legs.length < MAX_LEGS){ strategy.legs.push({ ...l, id: newLegId() }); markCustom(); levelsChanged(); paintAllSoon(); } }, "Duplicate leg"),
      btn("rs-x", "✕", () => removeLeg(l.id), "Remove leg")
    );

    tr.append(td(chk), td(sideB), td(qtyIn), td(typeSel), expTd, kTd, td(pxWrap), ivTd, el("td", "num", l.kind === "stock" ? String(legDelta) : legDelta.toFixed(1)), actsTd);
    tbody.append(tr);
  }
  t.append(thead, tbody);
  wrap.append(t);
  return wrap;
}

/** Where the prices of `st`'s legs are from, when that is not a live quote ("" when it is). In the Overnight preview: what the
    trade was worth at the last close, and what it is estimated to be worth at the open. */
function priceNote(st){
  const cs = st.legs.filter(l => l.enabled !== false).map(l => ({ l, ch: chainFor(st.symbol, l.expiry), c: contractAt(chainFor(st.symbol, l.expiry), l.strike, l.kind) }));
  const opt = cs.filter(x => x.l.kind !== "stock");
  if(!opt.length || opt.some(x => !x.c)) return "";
  if(opt[0].ch.overnight){
    const at = pick => cs.reduce((s, { l, c }) => s + l.side * l.qty * (l.kind === "stock" ? pick(null) : 100 * pick(c)), 0), day = fmtDay(night.open);
    return `Value at last close ${fmtSignedMoney(at(c => c ? c.was : opt[0].ch.close.spot))} · at the open ${day} about ${fmtSignedMoney(at(c => c ? c.price : night.spot))} (estimate)`;
  }
  if(opt.some(x => x.c.src === "est")) return opt[0].ch.quoted ? "Estimated: one leg has no usable quote" : `Estimated from last trades, at the ${opt[0].ch.sessionDay ? fmtDay(opt[0].ch.refTs) : "last"} close`;
  return opt.some(x => x.c.src === "model") ? "Estimated: too few trades to price every leg" : opt.some(x => x.c.src === "last") ? "From this session's last trades, not from quotes" : "";
}

function paintKpis(){
  if(!viewCtx?.kpiHost) return;
  viewCtx.kpiHost.textContent = "";
  const cur = currentSummary();
  if(!cur) return;
  const { sum, spot, off } = cur;
  const strat = shown(), prec = labPrec(strat.symbol);
  const k = (lbl, val, cls = "") => {
    const box = el("div", "olab-stat5");
    box.append(el("span", "olab-stat5-l", lbl), el("strong", "num " + cls, val));
    return box;
  };
  const row = el("div", "olab-stats5");
  if(tradeOver(strat)){                                      // nothing of it is open: what it made, no chances
    const exp = lastExpiry(strat), at = settleAt(strat.symbol, exp);
    row.append(k("EXPIRED", fmtDay(exp)), k(`${stockOf(strat.symbol)} THAT DAY`, fmtPrice(at, pricePrec(at))), k(sum.netCost >= 0 ? "NET DEBIT" : "NET CREDIT", fmtMoneyAbs(Math.abs(sum.netCost), 0)),
      k("RESULT", fmtSignedMoney(sum.now.pnl, 0), sum.now.pnl > 0 ? "up" : sum.now.pnl < 0 ? "down" : ""));
    viewCtx.kpiHost.append(row);
    return;
  }
  const beText = formatBreakevenText(strat, sum, spot, prec, { off, ivShift });
  row.append(
    k(sum.netCost >= 0 ? "NET DEBIT" : "NET CREDIT", fmtMoneyAbs(Math.abs(sum.netCost), 0)),
    k("MAX LOSS", fmtMoneyAbs(sum.maxLoss, 0), sum.maxLoss < 0 ? "down" : ""),
    k("MAX PROFIT", fmtMoneyAbs(sum.maxProfit, 0), sum.maxProfit > 0 ? "up" : ""),
    k("CHANCE OF PROFIT", sum.pop != null ? fmtPct(sum.pop, { digits: 1 }) : DASH, "pop"),
    k("BREAKEVEN", beText)
  );
  viewCtx.kpiHost.append(row);
  const note = priceNote(strat);
  if(note) viewCtx.kpiHost.append(el("p", "olab-est-note", note));

  if(greeksOpen){
    const gWrap = el("div", "olab-greeks-bar");
    const gk = (lbl, val, cls = "") => {
      const s = el("span", "olab-gk-it");
      s.append(el("span", null, lbl), el("strong", "num " + cls, val));
      return s;
    };
    gWrap.append(
      gk("Collateral", fmtMoneyAbs(sum.collateral, 0)),
      gk("EV", sum.ev != null ? fmtSignedMoney(sum.ev, 0) : DASH, sum.ev > 0 ? "up" : sum.ev < 0 ? "down" : ""),
      gk("Δ", sum.now.delta.toFixed(2)),
      gk("Γ", sum.now.gamma.toFixed(3)),
      gk("Θ/d", fmtSignedMoney(sum.now.theta, 2), sum.now.theta > 0 ? "up" : sum.now.theta < 0 ? "down" : ""),
      gk("ν", fmtSignedMoney(sum.now.vega, 2)),
      gk("ρ", fmtSignedMoney(sum.now.rho, 2))
    );
    viewCtx.kpiHost.append(gWrap);
  }
}

function paintSliders(){
  if(!viewCtx?.sliderHost) return;
  viewCtx.sliderHost.textContent = "";
  const cur = currentSummary(strategy);
  const sum = cur?.sum;
  const se = symExpiries.get(labSym);
  const evTs = cur?.evalTs ?? Math.floor(Date.now() / 1000);
  const dteLeft = sum?.horizonTs ? Math.max(0, (sum.horizonTs - evTs) / 86400) : 0;
  const rPctNow = rangePct ?? (cur ? autoRangePct(strategy, cur.spot, sum) : 0.15);
  const baseIvPct = Math.max(5, Math.round((sum?.avgIv ? sum.avgIv / Math.max(0.1, 1 + ivShift) : (se?.synthetic ? simIv : 0.30)) * 100));
  const curIvPct = Math.max(1, Math.round(baseIvPct * Math.max(0.1, 1 + ivShift)));
  const ivMult = Math.max(0.1, Math.min(3.0, 1 + ivShift));

  const row1 = el("div", "olab-sl-row olab-sl-main");

  // RANGE slider
  const rngWrap = el("label", "olab-sl");
  const rngTxt = el("span", "olab-sl-cap num", `RANGE: ±${Math.round(rPctNow * 100)}%`);
  const rngIn = el("input"); rngIn.type = "range"; rngIn.min = "5"; rngIn.max = "60"; rngIn.step = "1"; rngIn.value = String(Math.round(rPctNow * 100));
  rngIn.addEventListener("input", () => {
    const v = Number(rngIn.value);
    rangePct = v / 100;
    rngTxt.textContent = `RANGE: ±${v}%`;
    paintVisSoon();
  });
  rngWrap.append(rngTxt, rngIn);

  // IMPLIED VOLATILITY slider (0.1x .. 3.0x around actual portfolio IV%)
  const ivWrap = el("label", "olab-sl");
  const ivCap = el("span", "olab-sl-cap-row");
  const ivTxt = el("span", "olab-sl-cap num", `IMPLIED VOLATILITY: ${curIvPct}%`);
  const ivRst = btn("olab-iv-rst", "reset", () => { ivShift = 0; levelsChanged(); paintSliders(); paintKpis(); paintVisuals(); }, "Reset IV to live value");
  ivRst.hidden = Math.abs(ivShift) < 0.01;
  ivCap.append(ivTxt, ivRst);
  const ivIn = el("input"); ivIn.type = "range"; ivIn.min = "10"; ivIn.max = "300"; ivIn.step = "5"; ivIn.value = String(Math.round(ivMult * 100));
  ivIn.addEventListener("input", () => {
    const mult = Number(ivIn.value) / 100;
    ivShift = mult - 1;
    ivTxt.textContent = `IMPLIED VOLATILITY: ${Math.max(1, Math.round(baseIvPct * mult))}%`;
    ivRst.hidden = Math.abs(ivShift) < 0.01;
    levelsChanged();
    paintKpis();
    paintVisSoon();
  });
  ivWrap.append(ivCap, ivIn);

  row1.append(rngWrap, ivWrap);

  // Show DATE slider when Graph or Split is visible
  if(prefs.view !== "table"){
    const dtWrap = el("label", "olab-sl");
    const dateLbl = dateFrac >= 0.999 ? "DATE: Expiration" : dateFrac <= 0.001 ? `DATE: ${nowLabel(labSym)} (${dteLeft.toFixed(0)}d)` : `DATE: ${fmtDay(evTs)} (${dteLeft.toFixed(1)}d)`;
    const dtTxt = el("span", "olab-sl-cap num", dateLbl);
    const dtIn = el("input"); dtIn.type = "range"; dtIn.min = "0"; dtIn.max = "1000"; dtIn.step = "1"; dtIn.value = String(Math.round(dateFrac * 1000));
    dtIn.addEventListener("input", () => {
      dateFrac = Number(dtIn.value) / 1000;
      const c2 = currentSummary();
      const dl = c2?.sum?.horizonTs ? Math.max(0, (c2.sum.horizonTs - c2.evalTs) / 86400) : 0;
      dtTxt.textContent = dateFrac >= 0.999 ? "DATE: Expiration" : dateFrac <= 0.001 ? `DATE: ${nowLabel(labSym)} (${dl.toFixed(0)}d)` : `DATE: ${fmtDay(c2.evalTs)} (${dl.toFixed(1)}d)`;
      paintKpis();
      paintVisSoon();
    });
    dtWrap.append(dtTxt, dtIn);
    row1.append(dtWrap);
  }

  // Optional "More ▾" popover panel (keeps main UI calm & uncluttered)
  if(morePopOpen){
    const mp = el("div", "olab-more-pop");
    const secRow = (lbl, node) => { const g = el("div", "olab-mp-g"); g.append(el("span", "olab-mp-l", lbl), node); return g; };

    const rowSeg = el("div", "olab-seg");
    for(const n of [15, 25, 41]){
      const rb = btn("olab-seg-b", String(n), () => { prefs.rowCount = n; paintVisuals(); paintSliders(); });
      rb.setAttribute("aria-pressed", String(prefs.rowCount === n));
      rowSeg.append(rb);
    }

    const fillSeg = el("div", "olab-seg");
    for(const [id, lbl] of [["mid", "Mid"], ["natural", "Natural"], ["last", "Last"]]){
      const fb = btn("olab-seg-b", lbl, () => {
        strategy.fillMode = fillPref = id;
        for(const l of strategy.legs) repriceLegFromChain(l);
        payoffChanged();
      });
      fb.setAttribute("aria-pressed", String(strategy.fillMode === id));
      fillSeg.append(fb);
    }

    const hasOpt = strategy.legs.some(l => l.enabled !== false && l.kind !== "stock");
    const legTools = el("div", "olab-mp-btns");
    const sL = btn("olab-mini-btn outlined", "◀ Shift", () => moveLegs(shiftBy(-1))); sL.disabled = !hasOpt;
    const sR = btn("olab-mini-btn outlined", "Shift ▶", () => moveLegs(shiftBy(1))); sR.disabled = !hasOpt;
    const nar = btn("olab-mini-btn outlined", "Narrow", () => moveLegs(widenBy(-1))); nar.disabled = new Set(strategy.legs.filter(l => l.kind !== "stock").map(l => l.strike)).size < 2;
    const wid = btn("olab-mini-btn outlined", "Widen", () => moveLegs(widenBy(1))); wid.disabled = nar.disabled;
    const flp = btn("olab-mini-btn outlined", "Flip", () => { for(const l of strategy.legs){ l.side = -l.side; repriceLegFromChain(l); } markCustom(); levelsChanged(); paintAllSoon(); }); flp.disabled = !strategy.legs.length;
    const clr = btn("olab-mini-btn outlined", "Clear", () => {
      closeLegPopover(); strategy.legs = []; rangePct = null; savePopOpen = false;
      markCustom(); levelsChanged(); paintAllSoon();
    }); clr.disabled = !strategy.legs.length;
    legTools.append(sL, sR, nar, wid, flp, clr);

    const numField = (label, val, step, min, max, onSet, suffix = "") => {
      const w = el("label", "olab-af");
      w.append(el("span", null, label));
      const inp = el("input", "scr-field num"); inp.type = "number"; inp.step = String(step); inp.min = String(min); inp.max = String(max); inp.value = String(val);
      onNumber(inp, () => true, n => onSet(Math.max(min, Math.min(max, n))));
      w.append(inp);
      if(suffix) w.append(el("i", null, suffix));
      return w;
    };
    const asRow = el("div", "olab-mp-btns");
    asRow.append(
      numField("Rate", +(strategy.rate * 100).toFixed(2), 0.1, 0, 20, v => { strategy.rate = v / 100; strategy.rateManual = true; payoffChanged(); }, "%"),
      numField("Div", +(strategy.divYield * 100).toFixed(2), 0.1, 0, 20, v => { strategy.divYield = v / 100; payoffChanged(); }, "%"),
      numField("Comm/ct", strategy.commission, 0.05, 0, 25, v => { strategy.commission = commPref = v; payoffChanged(); }, "$")
    );
    if(se?.synthetic){
      asRow.append(numField("Sim IV", Math.round(simIv * 100), 1, 5, 300, v => { simIv = v / 100; refreshSyntheticChains(labSym); for(const l of strategy.legs) repriceLegFromChain(l); payoffChanged(); }, "%"));
    }

    const chartRow = el("div", "olab-mp-btns");
    const probLbl = el("label", "olab-chk");
    const probChk = el("input"); probChk.type = "checkbox"; probChk.checked = prefs.showProb;
    probChk.addEventListener("change", () => { prefs.showProb = probChk.checked; paintVisuals(); });
    probLbl.append(probChk, el("span", null, "1σ probability"));
    const gkSel = el("select", "scr-field olab-gk-sel");
    gkSel.setAttribute("aria-label", "Greek curve overlay");
    for(const [id, lbl] of [["none", "Greek: Off"], ["delta", "Δ Delta"], ["gamma", "Γ Gamma"], ["theta", "Θ Theta"], ["vega", "ν Vega"]]){
      const o = el("option", null, lbl); o.value = id; gkSel.append(o);
    }
    gkSel.value = prefs.greekOverlay;
    gkSel.addEventListener("change", () => { prefs.greekOverlay = gkSel.value; paintVisuals(); });
    chartRow.append(probLbl, gkSel, btn("olab-mini-btn outlined", "Export CSV", doExportCsv));

    mp.append(
      secRow("Rows", rowSeg),
      secRow("Fill", fillSeg),
      secRow("Adjust", legTools),
      secRow("Model", asRow),
      secRow("Graph", chartRow)
    );
    viewCtx.sliderHost.append(mp);
  }

  // Flat single bottom mode bar (all segmented buttons strictly border-radius:0)
  const modeBar = el("div", "olab-mode-bar");
  const viewSeg = el("div", "olab-seg olab-bar-seg");
  for(const [id, lbl] of [["table", "Table"], ["chart", "Graph"], ["split", "Split"]]){
    const b = btn("olab-seg-b", lbl, () => { prefs.view = id; paintView(); });
    b.setAttribute("aria-pressed", String(prefs.view === id));
    viewSeg.append(b);
  }
  const modeSeg = el("div", "olab-seg olab-bar-seg");
  for(const [id, lbl] of [["pnl", "Profit / Loss $"], ["pctCost", "Profit / Loss %"], ["value", "Contract Value"], ["pctRisk", "% of Max Risk"]]){
    const b = btn("olab-seg-b", lbl, () => { prefs.mode = id; paintSliders(); paintVisuals(); });
    b.setAttribute("aria-pressed", String(prefs.mode === id));
    modeSeg.append(b);
  }
  const moreBtn = btn("olab-seg-b olab-more-b", morePopOpen ? "▾ Less" : "▾ More", () => { morePopOpen = !morePopOpen; paintSliders(); });
  moreBtn.setAttribute("aria-pressed", String(morePopOpen));
  const moreWrap = el("div", "olab-seg olab-bar-seg");
  moreWrap.append(moreBtn);

  modeBar.append(viewSeg, modeSeg, moreWrap);
  viewCtx.sliderHost.append(row1, modeBar);
}

function paintVisuals(){
  if(!viewCtx?.visHost || !strategy) return;
  const host = viewCtx.visHost;
  host.className = `olab-vis view-${prefs.view}${!viewCtx.isFs && prefs.visHeight ? " has-h" : ""}`;
  host.style.setProperty("--olab-split", `${Math.round(prefs.splitRatio * 100)}%`);
  cleanupChartRO();
  host.textContent = "";
  const cur = currentSummary();
  const waits = strategy.legs.filter(l => l.enabled !== false && expiredLeg(strategy, l) && l.settled == null);
  if(waits.length || tradeOver(strategy)){
    const sym = stockOf(strategy.symbol), exp = waits[0]?.expiry ?? lastExpiry(strategy), box = el("div", "olab-empty olab-chain-note");
    if(!waits.length) box.textContent = `This trade expired on ${fmtDay(exp)}.`;
    else if(!settles.get(`${sym}|${exp}`)?.failed) box.textContent = `Loading the close of ${sym} on ${fmtDay(exp)}…`;
    else box.append(el("p", null, `The close of ${sym} on ${fmtDay(exp)} did not load.`), btn("olab-btn", "Retry", () => { for(const l of waits) settleAt(strategy.symbol, l.expiry, { force: true }); paintAllSoon(); }));
    host.append(box);
    return;
  }
  if(!cur){
    host.append(el("div", "olab-empty", strategy.legs.length ? `No price of ${strategy.symbol} is known yet, so its profit and loss cannot be worked out.`
      : "No active positions. Click Add + or pick a strategy template above."));
    return;
  }
  const { sum, spot, off, nowTs, evalTs } = cur;
  const strat = shown(), prec = labPrec(strat.symbol);

  if(prefs.view === "table" || prefs.view === "split"){
    const tHost = el("div", "olab-vis-pane");
    const mat = buildMatrix(strat, { spot, nowTs, rangePct, ivShift, off, mode: prefs.mode, rowCount: prefs.rowCount, summary: sum, nowLabel: nowLabel(strat.symbol) });
    let selCol = 0, bestD = Infinity;
    for(let i = 0; i < mat.dates.length; i++){
      const d = Math.abs(mat.dates[i].ts - evalTs);
      if(d < bestD){ bestD = d; selCol = i; }
    }
    renderHeatmap(tHost, mat, {
      spot, summary: sum, strategy: strat, mode: prefs.mode, selectedCol: selCol, prec,
      onSelectCol: (ci, d) => {
        if(sum.horizonTs > nowTs){
          dateFrac = Math.max(0, Math.min(1, (d.ts - nowTs) / (sum.horizonTs - nowTs)));
          paintSliders(); paintKpis(); paintVisuals();
        }
      },
    });
    host.append(tHost);
  }
  if(prefs.view === "split"){
    const grip = el("div", "olab-split-grip");
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "vertical");
    grip.title = "Drag to resize Table / Chart split";
    grip.addEventListener("pointerdown", e => {
      if(e.button !== 0 && e.button != null) return;
      e.preventDefault();
      try{ grip.setPointerCapture?.(e.pointerId); }catch{}
      grip.classList.add("dragging");
      const rect = host.getBoundingClientRect();
      const onMove = mv => {
        if(!(rect.width > 0)) return;
        const next = Math.max(0.30, Math.min(0.75, (mv.clientX - rect.left) / rect.width));
        prefs.splitRatio = next;
        host.style.setProperty("--olab-split", `${Math.round(next * 100)}%`);
      };
      const onUp = () => {
        grip.classList.remove("dragging");
        grip.removeEventListener("pointermove", onMove);
        grip.removeEventListener("pointerup", onUp);
        grip.removeEventListener("pointercancel", onUp);
        paintVisSoon();
      };
      grip.addEventListener("pointermove", onMove);
      grip.addEventListener("pointerup", onUp);
      grip.addEventListener("pointercancel", onUp);
    });
    host.append(grip);
  }
  if(prefs.view === "chart" || prefs.view === "split"){
    const cHost = el("div", "olab-vis-pane");
    const drawChart = () => {
      const curves = buildCurves(strat, { spot, evalTs, nowTs, rangePct, ivShift, off, summary: sum });
      renderPayoffChart(cHost, curves, {
        spot, summary: sum, strategy: strat, mode: prefs.mode, showProb: prefs.showProb, greekOverlay: prefs.greekOverlay, prec,
      });
    };
    host.append(cHost);
    drawChart();
    if(typeof ResizeObserver === "function"){
      let lastW = cHost.clientWidth || 0, lastH = cHost.clientHeight || 0;
      chartRO = new ResizeObserver(() => {
        const w = cHost.clientWidth || 0, h = cHost.clientHeight || 0;
        if(Math.abs(w - lastW) > 12 || Math.abs(h - lastH) > 12){
          lastW = w; lastH = h;
          drawChart();
        }
      });
      chartRO.observe(cHost);
    }
  }
}

/* ---- Optimizer Page (OptionStrat-faithful with UNLOCKED % Chance) ---- */
const SENTIMENT_SVGS = {
  "very-bearish": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7l10 10M17 9v8H9"/></svg>',
  "bearish": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9l5 5 4-4 7 7M15 17h5v-5"/></svg>',
  "neutral": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  "directional": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h6l6-6M10 12l6 6M14 6h4v4M14 18h4v-4"/></svg>',
  "bullish": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16l5-5 4 4 7-7M15 8h5v5"/></svg>',
  "very-bullish": '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7M9 7h8v8"/></svg>',
};

function applySentimentDefaults(spot, exp){
  const ch = exp != null ? chainFor(labSym, exp) : getActiveChain(labSym);
  const d = defaultSentimentTarget(optState.sentiment, spot, ch, { expiry: exp ?? ch?.expiry, nowTs: ch?.refTs });
  optState.targetPrice = d.targetPrice;
  optState.expectedMove = d.expectedMove;
  return d;
}

function paintOptimizerPage(spot, prec){
  const wrap = el("div", "olab-scroll-page olab-opt-page");
  const se = symExpiries.get(labSym);
  const exps = se?.expiries || [];
  if(spot == null || !exps.length){                          // nothing of the symbol is here yet
    const date = chainCache.has(chainKey(labSym)) ? null : activeExpiry;
    ensureChain(labSym, date);
    wrap.append(chainNotice(labSym, date));
    viewCtx.main.append(wrap);
    return;
  }
  if(optState.expiry == null || !exps.includes(optState.expiry)){
    optState.expiry = activeExpiry ?? exps[0] ?? null;
  }
  if(optState.targetPrice == null || optState.expectedMove == null){
    applySentimentDefaults(spot, optState.expiry);
  }

  const head = el("div", "olab-opt-head");

  // 1. Six circular sentiment buttons
  const sentRow = el("div", "olab-sent-row");
  sentRow.setAttribute("role", "group");
  sentRow.setAttribute("aria-label", "Expected market direction");
  for(const s of SENTIMENTS){
    const b = btn(`olab-sent-btn s-${s.id}`, "", () => {
      optState.sentiment = s.id;
      optState.manualTarget = false;
      applySentimentDefaults(spot, optState.expiry);
      paintView();
    }, s.label);
    b.setAttribute("aria-pressed", String(optState.sentiment === s.id));
    const circle = el("span", "olab-sent-circle");
    circle.innerHTML = SENTIMENT_SVGS[s.id] || "";
    b.append(circle, el("span", "olab-sent-lbl", s.label));
    sentRow.append(b);
  }
  head.append(sentRow);

  // 2. Centered Target Price / Expected Move & Budget inputs (matches OptionStrat)
  const inputsRow = el("div", "olab-opt-inputs");
  const tWrap = el("label", "olab-opt-f");
  const isDir = optState.sentiment === "directional";
  const isNeut = optState.sentiment === "neutral";
  tWrap.append(el("span", null, isDir ? "Expected Move: $" : "Target Price: $"));
  const tIn = el("input", "scr-field num olab-target-in");
  tIn.type = "number"; tIn.step = "0.5";
  const dp = priceDecimals(spot);
  tIn.value = (isDir ? optState.expectedMove : optState.targetPrice).toFixed(dp);
  const pctLabel = () => {
    if(!(spot > 0)) return "";
    if(isDir) return `(${formatOptMovePct(optState.expectedMove / spot, { plusMinus: true })})`;
    const rel = (optState.targetPrice - spot) / spot;
    if(isNeut && Math.abs(rel) < 0.0005) return "";
    return `(${formatOptMovePct(rel)})`;
  };
  const tPctEl = el("i", "num olab-opt-pct", pctLabel());
  tIn.addEventListener("change", () => {
    const n = Number(tIn.value);
    if(!(fin(n) && n > 0)){ tIn.value = (isDir ? optState.expectedMove : optState.targetPrice).toFixed(dp); return; }
    optState.manualTarget = true;
    if(isDir){
      optState.expectedMove = n;
      optState.targetPrice = +(spot + n).toFixed(dp);
    } else {
      optState.targetPrice = n;
      optState.expectedMove = +Math.abs(n - spot).toFixed(dp);
    }
    tPctEl.textContent = pctLabel();
    runOpt();
  });
  tWrap.append(tIn, tPctEl);

  const bWrap = el("label", "olab-opt-f");
  bWrap.append(el("span", null, "Budget: $"));
  const bIn = el("input", "scr-field num olab-budget-in");
  bIn.type = "number"; bIn.placeholder = "None"; bIn.value = optState.budget;
  bIn.min = "0";
  const bMsg = el("span", "olab-budget-msg down", ""); bMsg.id = "olabBudgetMsg"; bMsg.hidden = true; bMsg.setAttribute("role", "alert");
  bIn.addEventListener("change", () => {
    const text = String(bIn.value).trim(), n = Number(text);
    if(bIn.validity?.badInput || !fin(n)){ bIn.value = optState.budget; return; }      // not a number: no change ("" alone is no limit)
    bMsg.hidden = !(n < 0);
    bMsg.textContent = n < 0 ? "A budget cannot be negative. Leave it empty for no limit." : "";
    bIn.setAttribute("aria-invalid", String(n < 0));
    if(n < 0){ bIn.setAttribute("aria-describedby", bMsg.id); return; }
    bIn.removeAttribute("aria-describedby");
    optState.budget = text;
    runOpt();
  });
  bWrap.append(bIn);
  inputsRow.append(tWrap, bWrap, bMsg);
  head.append(inputsRow);

  // 3. Reusable month-grouped Expiration Calendar bar
  if(exps.length){
    head.append(renderMonthExpiryBar({
      expiries: exps,
      activeExpiry: optState.expiry,
      off: se?.off ?? -5 * 3600,
      showDteLabel: false,
      onSelect: exp => {
        optState.expiry = exp;
        activeExpiry = exp;
        optState.manualTarget = false;
        applySentimentDefaults(spot, exp);
        askChain(labSym, exp);                               // (its answer repaints the page)
        paintView();
      },
    }));
  }

  // 4. Single Return <-> Chance balance slider (11 discrete stops matching OptionStrat)
  const balRow = el("div", "olab-bal-row");
  balRow.append(el("span", "olab-bal-lbl", "← Max Return"));
  const balIn = el("input", "olab-bal-sl");
  balIn.type = "range"; balIn.min = "0"; balIn.max = "100"; balIn.step = "10";
  balIn.value = String(Math.round(optState.balance * 100));
  balIn.setAttribute("aria-label", "Balance between Max Return and Max Chance of Profit");
  let balTimer = 0;
  balIn.addEventListener("input", () => {
    optState.balance = Number(balIn.value) / 100;
    clearTimeout(balTimer);
    balTimer = setTimeout(() => runOpt(true), 40);
  });
  balRow.append(balIn, el("span", "olab-bal-lbl", "Max Chance →"));
  head.append(balRow);

  wrap.append(head);

  const resHost = el("div", "olab-rec-grid");
  wrap.append(resHost);
  viewCtx.main.append(wrap);

  function runOpt(skipFetch = false){
    const sym = labSym, pExp = optState.expiry ?? activeExpiry ?? exps[0];
    if(!pExp) return;
    const compute = () => {
      if(!resHost.isConnected || labSym !== sym) return;     // a later paint has its own
      const map = getChainsMap(sym);
      if(!map.has(pExp)){                                    // loading or failed: said so, never another expiration's cards
        optState.results = [];
        resHost.textContent = "";
        resHost.append(chainNotice(sym, pExp));
        return;
      }
      if(!optState.manualTarget){
        applySentimentDefaults(spot, pExp);
        tIn.value = (isDir ? optState.expectedMove : optState.targetPrice).toFixed(dp);
        tPctEl.textContent = pctLabel();
      }
      const budget = optState.budget === "" ? null : Number(optState.budget);
      if(budget === 0){
        optState.results = [];
        resHost.textContent = "";
        resHost.append(el("div", "olab-empty", "No strategy fits a budget of $0. Raise the budget, or clear it for no limit."));
        return;
      }
      const move = optState.expectedMove;
      const targetLo = isDir ? Math.max(Math.min(0.01, spot * 0.01), spot - move) : null;
      const targetHi = isDir ? spot + move : null;
      optState.results = recommendStrategies(map, {
        primaryExpiry: pExp,
        nowTs: map.get(pExp).refTs,
        spot: map.get(pExp).spot,
        sentiment: optState.sentiment,
        targetPrice: optState.targetPrice,
        expectedMove: isDir ? optState.expectedMove : null,
        targetLo,
        targetHi,
        budget,
        balance: optState.balance,
        liquidOnly: !se?.synthetic,
        r: rateNow,
        q: se?.divYield ?? 0,
        commission: commPref,
      });
      paintOptCards(resHost, prec, spot, isDir ? { targetLo, targetHi } : { targetPrice: optState.targetPrice });
    };
    const held = chainCache.get(chainKey(sym, pExp));
    if((skipFetch && held?.chain) || held?.failed){ compute(); return; }      // (a failure is asked again by Retry, not by a repaint)
    resHost.textContent = "";
    resHost.append(el("div", "olab-empty", "Ranking best strategies…"));
    loadChain(sym, pExp).then(compute);
  }

  runOpt(true);
}

function paintOptCards(host, prec, spot, targetOpts = {}){
  host.textContent = "";
  if(!optState.results.length){
    host.append(el("div", "olab-empty", getChainsMap(labSym).get(optState.expiry)?.curved === false ? "Too few of these options have a quote or a recent trade to price a strategy. Pick another expiration."
      : "No strategies matched this target price and budget. Try adjusting Target Price, picking a farther expiration, or clearing Budget."));
    return;
  }
  for(const item of optState.results){
    const st = item.strategy, sm = item.summary;
    const card = el("article", "olab-rec-card");

    const title = el("div", "olab-rec-head");
    title.append(
      el("h3", "olab-rec-title", st.name),
      el("p", "olab-rec-legs", fmtLegsEnglish(st.legs, { templateId: item.key }))
    );

    const metrics = el("div", "olab-rec-metrics");
    const left = el("div", "olab-rm-col");
    const retCls = item.returnPct >= 40 ? "up" : item.returnPct >= 15 ? "warn" : "down";
    const rLine = el("div", "olab-rm-line");
    rLine.append(
      el("strong", `num ${retCls}`, `${Math.round(item.returnPct)}%`),
      el("span", null, item.riskKind === "Collateral" ? " Return on collateral" : " Return on risk")
    );
    left.append(rLine, el("div", "olab-rm-sub num", `${fmtMoneyAbs(Math.round(item.pnlAtTarget), 0)} Profit`));

    const right = el("div", "olab-rm-col right");
    const chPct = Math.min(99, Math.round((item.chance || 0) * 100));      // (nothing here is certain)
    const chCls = chPct >= 55 ? "up" : chPct >= 35 ? "" : "down";
    const cLine = el("div", "olab-rm-line");
    cLine.append(
      el("strong", `num ${chCls}`, `${chPct}%`),
      el("span", null, " Chance")
    );
    right.append(cLine, el("div", "olab-rm-sub num", `${fmtMoneyAbs(Math.round(item.riskAmount), 0)} ${item.riskKind}`));
    metrics.append(left, right);

    const chartBox = el("div", "olab-rec-chart");
    chartBox.append(renderRecCardChart(item.curve, {
      spot,
      ...targetOpts,
      breakevens: sm.breakevens,
      prec,
      ariaLabel: `${st.name} expiration payoff chart`,
    }));

    const openBtn = btn("olab-rec-open", "Open in Builder", () => {
      opSeq++; preview = null;
      strategy = cleanStrategy(st);
      const firstExp = strategy.legs.find(l => l.expiry)?.expiry;
      if(firstExp) activeExpiry = firstExp;
      page = "build";
      rangePct = null;
      levelsChanged();
      paintView();
      paintSidebar();
    });

    const note = item.basis ? priceNote({ ...st, symbol: labSym }) : "";
    card.append(title, metrics, ...(note ? [el("p", "olab-est-note", note)] : []), chartBox, openBtn);
    host.append(card);
  }
}

/* ---- Flow Page (js/optlab-flow.js does the figures) ---- */
const FLOW_LIVE_MS = 20000, FLOW_GAP_MS = 200, RADAR_AT_ONCE = 3, FLOW_EXPIRIES = 4, FLOW_LIVE_EXPIRIES = 2, FLOW_MAX_ROWS = 200, FLOW_STRIKES = 21;
const FLOW_CHANNEL = "optlab-flow";
const newFlow = () => ({
  scope: "sym", live: false,
  filters: { minPremium: 0, minVolOi: 0, kind: "all", sentiment: "all", otmOnly: false, sort: "unusual" },
  run: 0, timer: 0, key: null, busy: false, polling: [], ver: 0, at: 0,
  chains: new Map(), vols: null, prints: [], lastPrint: new Map(), data: null, note: "", error: "", synthetic: false,
});
let flow = newFlow();
const flowMoney = v => fin(v) ? `${v < 0 ? "−" : ""}$${fmtBig(Math.abs(v))}` : DASH;
const flowRadarList = () => radarSymbols(flatSymbols(activeOf(getDoc())));
/** What the scan covers: another key needs another scan. */
const flowScanKey = () => flow.scope === "radar" ? `radar|${flowRadarList().join()}` : `sym|${labSym}`;

/** Stop the live timer and whatever the Flow tab still waits for (leaving the tab, closing the view, another scan). */
function stopFlow(){
  if(!flow.timer && !flow.busy) return;
  clearTimeout(flow.timer); flow.timer = 0;
  if(!flow.busy) return;
  flow.run++;
  const polled = flow.polling;
  flow.busy = false; flow.polling = [];
  if(polled.length) for(const ch of polled) abortChannel(ch);
  else { for(let n = 0; n < RADAR_AT_ONCE; n++) abortChannel(`${FLOW_CHANNEL}:${n}`); flow.key = null; }        // half a scan: the next visit starts over
}
function flowChanged(){ flow.ver++; if(viewCtx?.flow) refreshFlow(); }

async function runFlowScan({ force = false, poll = false } = {}){
  stopFlow();
  const run = ++flow.run, key = flowScanKey();
  if(key !== flow.key) Object.assign(flow, { key, chains: new Map(), vols: null, prints: [], lastPrint: new Map(), data: null, synthetic: false });
  flow.busy = true; flow.error = ""; flow.note = poll ? flow.note : "Loading…";
  if(!poll) flowChanged();
  const alive = () => run === flow.run && page === "flow" && !!viewCtx?.flow && flowScanKey() === key;
  try{
    if(flow.scope === "radar") await scanFlowRadar(alive);
    else await scanFlowSymbol(labSym, alive, { force, poll });
  }catch(e){ if(alive()){ console.error(e); flow.error = "The scan failed. Press Refresh to try again."; } }
  if(run !== flow.run) return;
  flow.busy = false; flow.polling = [];
  if(!alive()) return;
  armFlowLive();
  flowChanged();
}
function analyzeFlow(chains, prevVols = null){
  const a = analyzeChainFlow(chains, { prevVols, todayOnly: true });
  flow.vols = a.nextVols; flow.at = Date.now();
  if(a.prints.length){
    flow.prints = [...a.prints, ...flow.prints].slice(0, 40);
    for(const p of a.prints) flow.lastPrint.set(p.key, p.at);
  }
  for(const r of a.rows) r.at = flow.lastPrint.get(r.key) ?? null;
  flow.data = a;
}
async function scanFlowSymbol(sym, alive, { force, poll }){
  let first = null;
  if(!poll && (force || !symExpiries.has(sym))) first = await loadChain(sym, null, { force });
  if(!alive()) return;
  const se = symExpiries.get(sym);
  flow.synthetic = !!se?.synthetic;
  if(flow.synthetic){ flow.data = null; flow.note = ""; return; }
  const exps = (se?.expiries || []).filter(e => !expired(e, se.off, Date.now())).slice(0, poll ? FLOW_LIVE_EXPIRIES : FLOW_EXPIRIES);
  if(poll) flow.polling = exps.map(e => `optlab:${sym}:${e}`);
  const got = (await Promise.all(exps.map(e => first?.expiry === e ? first : loadChain(sym, e, { force: force || poll })))).filter(c => c && !c.synthetic);
  if(!alive()) return;
  if(!got.length){
    if(!flow.data) flow.error = `The option chain of ${sym} did not load. Press Refresh to try again.`;
    else flow.note = "Last update failed";
    return;
  }
  if(!poll) flow.chains = new Map();
  for(const c of got) flow.chains.set(c.expiry, c);
  const n = flow.chains.size;
  flow.note = !poll && got.length < exps.length ? `${got.length} of ${exps.length} expirations loaded` : `${n} expiration${n === 1 ? "" : "s"}`;
  analyzeFlow(flow.chains, flow.live ? flow.vols : null);
}
/** All of the watchlist's symbols, a few at a time, each one's nearest expiration. The chains are kept for Build. */
async function scanFlowRadar(alive){
  const syms = flowRadarList(), chains = [], none = [];
  let next = 0;
  const scan = async lane => { while(next < syms.length){
    const i = next++, sym = syms[i];
    if(i) await new Promise(ok => setTimeout(ok, FLOW_GAP_MS));
    if(!alive()) return;
    flow.note = `Scanning ${sym} (${i + 1} of ${syms.length})`;
    flowChanged();
    let ch = null, raw = null, history = null;
    try{ raw = (await fetchOptions(sym, null, { channel: `${FLOW_CHANNEL}:${lane}` }))?.data; ({ ch, history } = await readChain(raw, sym)); }
    catch(e){ if(isAbortError(e)) return; }
    if(!alive()) return;
    if(!ch?.rows.length || ch.expiry == null){ none.push(sym); continue; }
    keepChain(sym, ch, raw, sym, history);
    chains.push(ch);
    analyzeFlow(chains);
  } };
  await Promise.all(Array.from({ length: RADAR_AT_ONCE }, (_, lane) => scan(lane)));
  if(!alive()) return;
  flow.note = `${chains.length} symbol${chains.length === 1 ? "" : "s"}, nearest expiration${none.length ? ` · no chain: ${none.join(", ")}` : ""}`;
  if(!syms.length) flow.error = "This watchlist has no symbols with options.";
  else if(!chains.length) flow.error = "No option chain loaded for this watchlist. Press Refresh to try again.";
}
function armFlowLive(){
  clearTimeout(flow.timer); flow.timer = 0;
  if(!flow.live || flow.scope !== "sym" || flow.synthetic || flow.busy || page !== "flow" || !viewCtx?.flow) return;
  flow.timer = setTimeout(() => {
    flow.timer = 0;
    if(typeof document !== "undefined" && document.hidden) armFlowLive();
    else runFlowScan({ poll: !!flow.data });
  }, FLOW_LIVE_MS);
}

/** A traded contract as a one-leg strategy in Build. */
function openFlowContract(r){
  const st = cleanStrategy({
    symbol: r.symbol, name: r.kind === "call" ? "Long Call" : "Long Put", templateId: r.kind === "call" ? "long-call" : "long-put",
    legs: [{ kind: r.kind, side: 1, qty: 1, strike: r.strike, expiry: r.expiry, price: r.mark ?? r.price, iv: r.iv }],
    rate: rateNow, divYield: symExpiries.get(r.symbol)?.divYield ?? 0, commission: commPref,
  });
  if(!st) return;
  openStrategy(st);
  delete strategy.held;                                      // (a contract to look at, not a position paid for)
  page = "build";
  paintView();
  paintSidebar();
}

function buildFlowPage(){
  const wrap = el("div", "olab-scroll-page olab-flow");
  const presses = [];                                          // [button, is it on?]
  const seg = (label, items, isOn, pick) => {
    const s = el("div", "olab-seg");
    s.setAttribute("role", "group"); s.setAttribute("aria-label", label);
    for(const [id, lbl] of items){
      const b = btn("olab-seg-b", lbl, () => pick(id));
      presses.push([b, () => isOn(id)]);
      s.append(b);
    }
    return s;
  };
  const filterSeg = (label, name, items) => {
    const g = el("div", "olab-flow-f");
    g.append(el("span", "olab-flow-l", label), seg(label, items, v => flow.filters[name] === v, v => { flow.filters[name] = v; flowChanged(); }));
    return g;
  };
  const check = (label, on, set, title = "") => {
    const l = el("label", "olab-chk"), box = el("input");
    box.type = "checkbox"; box.checked = on; if(title) l.title = title;
    box.addEventListener("change", () => set(box.checked));
    l.append(box, el("span", null, label));
    return l;
  };

  const top = el("div", "olab-flow-bar");
  const live = check("Live 20s", flow.live, on => {
    flow.live = on;
    if(on) armFlowLive(); else { clearTimeout(flow.timer); flow.timer = 0; }
    flowChanged();
  }, "Check the nearest two expirations every 20 seconds and list the new volume");
  const note = el("span", "olab-flow-note");
  const refresh = btn("olab-btn", "Refresh", () => runFlowScan({ force: true }));
  top.append(seg("Flow scope", [["sym", "This Symbol"], ["radar", "Watchlist Radar"]], v => flow.scope === v, v => {
    if(flow.scope === v) return;
    stopFlow(); flow.scope = v; flowChanged();
  }), live, el("span", "olab-acts-sp"), note, refresh);

  const head = el("div", "olab-flow-head"), prints = el("div", "olab-flow-prints"), table = el("div", "olab-flow-tbl-wrap");
  const bar = el("div", "olab-flow-bar olab-flow-filters");
  const sort = el("select", "scr-field");
  sort.setAttribute("aria-label", "Sort contracts by");
  for(const [id, lbl] of [["unusual", "Sort: Unusual"], ["premium", "Sort: Premium"], ["volOi", "Sort: Vol/OI"], ["volume", "Sort: Volume"], ["recent", "Sort: Latest live print"]]){
    const o = el("option", null, lbl); o.value = id; sort.append(o);
  }
  sort.value = flow.filters.sort;
  sort.addEventListener("change", () => { flow.filters.sort = sort.value; flowChanged(); });
  bar.append(
    filterSeg("Premium", "minPremium", [[0, "All"], [10000, "$10K+"], [50000, "$50K+"], [250000, "$250K+"]]),
    filterSeg("Vol/OI", "minVolOi", [[0, "Any"], [1, "1×"], [2, "2×"], [5, "5×"]]),
    filterSeg("Kind", "kind", [["all", "All"], ["call", "Calls"], ["put", "Puts"]]),
    filterSeg("Side", "sentiment", [["all", "All"], ["bullish", "Bullish"], ["bearish", "Bearish"]]),
    check("OTM only", flow.filters.otmOnly, on => { flow.filters.otmOnly = on; flowChanged(); }),
    sort
  );
  const pick = e => {
    const key = e.target.closest?.("[data-flow]")?.dataset.flow, r = key && flow.data?.rows.find(x => x.key === key);
    if(r) openFlowContract(r);
  };
  table.addEventListener("click", pick);
  prints.addEventListener("click", pick);

  wrap.append(top, head, prints, bar, table);
  viewCtx.main.append(wrap);
  viewCtx.flow = { presses, live, note, refresh, head, prints, bar, table, painted: -1 };
  if(flow.key === flowScanKey() && !flow.busy){
    if(Date.now() - flow.at > CHAIN_TTL_MS){ runFlowScan(); return; }
    armFlowLive();
  }
  refreshFlow();
}

function refreshFlow(){
  const ui = viewCtx?.flow;
  if(!ui) return;
  if(flow.key !== flowScanKey()){ runFlowScan(); return; }     // it paints this page itself
  if(ui.painted === flow.ver) return;
  ui.painted = flow.ver;
  for(const [b, on] of ui.presses) b.setAttribute("aria-pressed", String(on()));
  const radar = flow.scope === "radar", data = flow.data;
  ui.live.hidden = radar || flow.synthetic;
  ui.note.textContent = flow.error ? "" : flow.busy || !data ? flow.note
    : [flow.note, `updated ${new Date(flow.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`].filter(Boolean).join(" · ");
  ui.refresh.disabled = flow.busy && !flow.polling.length;
  const held = document.activeElement?.closest?.("[data-flow]"), heldIn = held && (ui.table.contains(held) ? ui.table : ui.prints);
  const heldKey = held?.dataset.flow;

  const message = flow.synthetic ? `No Yahoo option chain for ${labSym}. The chain in Builder is simulated: it has no volume or open interest, so there is no flow to show.`
    : flow.error || (!data ? flow.note || "Loading…" : "");
  ui.bar.hidden = !!message;
  ui.head.replaceChildren(...(message || !data ? [] : flowHeader(data, radar, ui.table.clientWidth - 24)));
  ui.head.hidden = !!message;
  const showPrints = !message && flow.live && !radar;
  ui.prints.hidden = !showPrints;
  ui.prints.replaceChildren(...(showPrints ? flowPrints() : []));
  ui.table.replaceChildren(message ? el("div", "olab-empty", message) : flowTable(data, radar));
  if(heldKey && !held.isConnected) [...heldIn.querySelectorAll("button[data-flow]")].find(b => b.dataset.flow === heldKey)?.focus({ preventScroll: true });
}

function flowHeader(d, radar, width){
  const out = [], sided = d.bullPremium + d.bearPremium;
  const split = el("div", "olab-flow-split");
  const cap = el("div", "olab-flow-split-cap");
  cap.append(el("span", null, "Bullish "), el("strong", "num", flowMoney(d.bullPremium)), el("span", "olab-acts-sp"), el("span", null, "Bearish "), el("strong", "num", flowMoney(d.bearPremium)));
  split.append(cap);
  if(sided > 0){
    const bar = el("div", "olab-flow-split-bar"), pct = Math.round(d.bullPremium / sided * 100);
    bar.setAttribute("role", "img"); bar.setAttribute("aria-label", `${pct}% bullish, ${100 - pct}% bearish premium`);
    for(const [cls, v] of [["bull", d.bullPremium], ["bear", d.bearPremium]]){
      if(!(v > 0)) continue;
      const part = el("span", cls); part.style.flexGrow = String(v / sided); bar.append(part);
    }
    split.append(bar);
  } else split.append(el("p", "olab-muted", "No trade can be placed at the bid or the ask now."));
  split.title = "Premium of contracts whose last trade was at the ask or at the bid. Bullish: calls at the ask, puts at the bid.";
  out.push(split);

  const prec = pricePrec(d.spot), px = v => v == null ? DASH : fmtPrice(v, prec), ratio = v => v == null ? DASH : v.toFixed(2);
  const stats = el("div", "olab-flow-stats");
  const cell = (label, value, title) => {
    const c = el("div", "olab-stat5"); c.title = title;
    c.append(el("span", "olab-stat5-l", label), el("strong", "num", value));
    stats.append(c);
  };
  cell("P/C VOL", ratio(d.pcVolRatio), `Puts ${fmtInt(d.putVol)}, calls ${fmtInt(d.callVol)}`);
  if(radar) cell("P/C OI", ratio(d.pcOiRatio), `Puts ${fmtInt(d.putOi)}, calls ${fmtInt(d.callOi)}`);
  else {
    cell("CALL WALL", px(d.callWall), "The strike with the most call gamma exposure");
    cell("PUT WALL", px(d.putWall), "The strike with the most put gamma exposure");
    cell("GAMMA FLIP", px(d.gammaFlip), "The price where net gamma exposure changes sign");
    cell("MAX PAIN", px(d.maxPain), d.maxPainExpiry ? `The strike where options of ${fmtDay(d.maxPainExpiry)} pay out the least` : "No open interest");
  }
  out.push(stats);
  if(!radar){ const g = flowGexChart(d, width); if(g) out.push(g); }
  return out;
}

const FLOW_SVG = "http://www.w3.org/2000/svg";
const flowSvg = (tag, attrs, text) => {
  const e = document.createElementNS(FLOW_SVG, tag);
  for(const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if(text != null) e.textContent = text;
  return e;
};
/** GEX by strike around spot, the highest strike on top: puts to the left, calls to the right, a tick at the net. */
function flowGexChart(d, width){
  const rows = d.gexByStrike.filter(g => g.callGex || g.putGex)
    .sort((a, b) => Math.abs(a.strike - d.spot) - Math.abs(b.strike - d.spot)).slice(0, FLOW_STRIKES).sort((a, b) => b.strike - a.strike);
  if(!rows.length) return null;
  const W = Math.max(280, Math.min(720, Math.round(width) || 560)), rowH = 15, top = 6, bottom = 18, left = 56, right = 12;
  const H = top + rows.length * rowH + bottom, x0 = (left + W - right) / 2, half = (W - right - left) / 2;
  const max = Math.max(...rows.map(g => Math.max(g.callGex, -g.putGex)));
  const sx = v => x0 + v / max * half, cy = i => top + i * rowH + rowH / 2;
  const fig = el("figure", "olab-flow-gex");
  const cap = el("figcaption", "olab-flow-gex-cap");
  cap.append(el("strong", null, "Gamma exposure"), el("span", null, `net ${flowMoney(d.netGexTotal)} per 1% move`), el("span", "olab-acts-sp"));
  for(const [cls, lbl] of [["put", "Puts"], ["call", "Calls"], ["net", "Net"]]){
    const k = el("span", "olab-leg-it"); k.append(el("i", `olab-flow-key ${cls}`), el("span", null, lbl)); cap.append(k);
  }
  cap.title = "Assumes dealers are long the calls and short the puts";
  const svg = flowSvg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "olab-flow-svg", role: "img",
    "aria-label": `Gamma exposure by strike, ${rows[rows.length - 1].strike} to ${rows[0].strike}: call wall ${d.callWall ?? "none"}, put wall ${d.putWall ?? "none"}, net ${flowMoney(d.netGexTotal)}` });
  svg.append(flowSvg("line", { x1: x0, x2: x0, y1: top, y2: H - bottom, class: "olab-zero" }));
  rows.forEach((g, i) => {
    const y = cy(i) - 4, wall = g.strike === d.callWall || g.strike === d.putWall, row = flowSvg("g", { class: "olab-flow-gr" });
    row.append(flowSvg("title", {}, `${g.strike}: calls ${flowMoney(g.callGex)}, puts ${flowMoney(g.putGex)}, net ${flowMoney(g.netGex)}`),
      flowSvg("rect", { x: 0, y: cy(i) - rowH / 2, width: W, height: rowH, class: "hit" }),
      flowSvg("text", { x: left - 8, y: cy(i) + 3.5, "text-anchor": "end", class: `olab-axis-txt${wall ? " wall" : ""}` }, String(g.strike)));
    if(g.putGex) row.append(flowSvg("rect", { x: sx(g.putGex), y, width: x0 - sx(g.putGex), height: 8, class: "put" }));
    if(g.callGex) row.append(flowSvg("rect", { x: x0, y, width: sx(g.callGex) - x0, height: 8, class: "call" }));
    row.append(flowSvg("line", { x1: sx(g.netGex), x2: sx(g.netGex), y1: y - 2, y2: y + 10, class: "net" }));
    svg.append(row);
  });
  const above = rows.filter(g => g.strike > d.spot).length;    // the rows over the spot line
  if(above && above < rows.length){
    const hi = rows[above - 1].strike, lo = rows[above].strike, y = cy(above - 1) + (hi - d.spot) / (hi - lo) * rowH;
    svg.append(flowSvg("line", { x1: left, x2: W - right, y1: y, y2: y, class: "olab-spot-line" }),
      flowSvg("text", { x: W - right, y: y - 3, "text-anchor": "end", class: "olab-spot-txt" }, `Spot ${fmtPrice(d.spot, pricePrec(d.spot))}`));
  }
  svg.append(flowSvg("text", { x: left, y: H - 4, class: "olab-axis-txt" }, flowMoney(-max)), flowSvg("text", { x: x0, y: H - 4, "text-anchor": "middle", class: "olab-axis-txt" }, "0"),
    flowSvg("text", { x: W - right, y: H - 4, "text-anchor": "end", class: "olab-axis-txt" }, flowMoney(max)));
  fig.append(cap, svg);
  return fig;
}

const flowTone = s => s === "bullish" ? "up" : s === "bearish" ? "down" : "";
const flowSideText = r => `${r.side === "ask" ? "Ask" : r.side === "bid" ? "Bid" : "Mid"}${r.sentiment === "neutral" ? "" : ` · ${r.sentiment === "bullish" ? "Bullish" : "Bearish"}`}`;
function flowPrints(){
  const strip = el("div", "olab-flow-strip");
  if(!flow.prints.length) strip.append(el("span", "olab-muted", "No new volume yet."));
  for(const p of flow.prints.slice(0, 20)){
    const b = btn("olab-flow-print num", "", () => {}, `${flowSideText(p)}, ${fmtDay(p.expiry)}, ${new Date(p.at * 1000).toLocaleTimeString()}. Open in Builder.`);
    b.dataset.flow = p.key;
    b.append(el("strong", null, `${p.strike}${p.kind === "call" ? "C" : "P"}`), el("span", null, `${p.dte}d`), el("span", flowTone(p.sentiment), `+${fmtInt(p.deltaVol)}`), el("span", null, flowMoney(p.deltaPremium)));
    strip.append(b);
  }
  return [el("span", "olab-flow-l", "Live prints (ΔVol)"), strip];
}
const FLOW_TAGS = { UNUSUAL: "Unusual", WHALE: "Whale", OTM: "OTM", "0DTE": "0DTE", WEEKLY: "Weekly" };
function flowTable(d, radar){
  const rows = filterFlowRows(d.rows, flow.filters);
  if(!rows.length) return el("div", "olab-empty", d.rows.length ? "No contract passes these filters." : "No contract has traded in this session yet.");
  const t = el("table", "olab-flow-tbl"), hr = el("tr"), thead = el("thead"), tbody = el("tbody");
  for(const [h, cls] of [["Contract", "l"], ["Expires", "l"], ["Side", "l"], ["Volume", ""], ["OI", "opt"], ["Vol/OI", ""], ["Price", "opt"], ["IV", "opt"], ["vs spot", "opt"], ["Premium", ""], ["Tags", "l opt"]]){
    const th = el("th", cls, h); th.scope = "col"; hr.append(th);
  }
  thead.append(hr);
  for(const r of rows.slice(0, FLOW_MAX_ROWS)){
    const tr = el("tr"), td = (text, cls = "num") => { const c = el("td", cls, text); tr.append(c); return c; };
    tr.dataset.flow = r.key;
    const open = el("button", "olab-flow-open num", `${radar ? r.symbol + " " : ""}${r.strike}${r.kind === "call" ? "C" : "P"}`);
    open.type = "button"; open.dataset.flow = r.key; open.title = `Open as a long ${r.kind} in Builder`;
    td("", "l").append(open);
    td(`${fmtDay(r.expiry)} (${r.dte}d)`, "l num");
    td(flowSideText(r), `l ${flowTone(r.sentiment)}`);
    td(fmtInt(r.volume)); td(fmtInt(r.oi), "num opt"); td(r.oi > 0 ? `${r.volOi.toFixed(1)}×` : "New");
    td(fmtPrice(r.price, 2), "num opt"); td(fmtPct(r.iv, { digits: 0 }), "num opt"); td(fmtPct(r.moneynessPct, { ratio: false, sign: true, digits: 1 }), "num opt");
    td(flowMoney(r.premium), "num prem");
    td(r.tags.map(x => FLOW_TAGS[x]).join(", "), "l opt tags");
    tbody.append(tr);
  }
  t.append(thead, tbody);
  if(rows.length <= FLOW_MAX_ROWS) return t;
  const box = el("div");
  box.append(t, el("p", "olab-muted", `The first ${FLOW_MAX_ROWS} of ${fmtInt(rows.length)} contracts. Filter to see the others.`));
  return box;
}

/* ---- Saved Page ---- */
function paintSavedPage(){
  const wrap = el("div", "olab-scroll-page");
  const bar = el("div", "olab-sl-row");
  const seg = el("div", "olab-seg");
  for(const [id, lbl] of [["sym", `This symbol (${labSym})`], ["all", "All symbols"]]){
    const b = btn("olab-seg-b", lbl, () => { savedScope = id; paintView(); });
    b.setAttribute("aria-pressed", String(savedScope === id));
    seg.append(b);
  }
  bar.append(seg);
  wrap.append(bar);

  const all = savedList();
  const rows = savedScope === "sym" ? all.filter(s => s.symbol === labSym) : all;
  if(!rows.length){
    wrap.append(el("div", "olab-empty", savedScope === "sym" ? `No saved strategies for ${labSym} yet. Build one and click Save.` : "No saved strategies yet."));
    viewCtx.main.append(wrap);
    return;
  }
  const t = el("table", "wt olab-opt-tbl");
  const thead = el("thead"), hr = el("tr");
  for(const h of ["Symbol", "Strategy", "Entry", "Max profit", "Max loss", "Chance", "Chart", "Actions"]){
    const th = el("th", null, h); th.scope = "col"; hr.append(th);
  }
  thead.append(hr);
  const tbody = el("tbody");
  for(const s of rows){
    const tr = el("tr");
    const se = symExpiries.get(s.symbol), at = labSpot(s.symbol);
    const closed = tradeOver(s), live = closed ? [] : liveExpiries(s);
    if(symExpiries.has(s.symbol)) for(const e of live) ensureChain(s.symbol, e);      // (its volatility and chance are today's)
    const settled = refreshLegs(s);
    const sm = strategySummary(s, { spot: at, chanceIv: oddsIvOf(s), nowTs: labNow(s), off: se?.off ?? NY_OFF });
    const risk = v => closed || !settled || at == null || (live.length > 1 && live.some(e => !chainFor(s.symbol, e))) ? DASH : v;                 // the price is not known: only what was paid is
    if(at == null) tr.title = `Open ${s.symbol} to see its risk: no price of it is loaded.`;
    const nameTd = el("td", "olab-opt-name");
    nameTd.append(el("strong", null, s.name), el("small", "num", fmtLegsSummary(s.legs)));
    const chk = el("input"); chk.type = "checkbox"; chk.checked = !!s.showOnChart;
    chk.addEventListener("change", () => {
      const d = getDoc();
      if(!d?.optStrategies?.[s.id]) return;
      d.optStrategies[s.id] = { ...s, showOnChart: chk.checked };
      if(strategy?.id === s.id) strategy.showOnChart = chk.checked;      // open in Build: the same strategy
      commit();
      payoffChanged();
    });
    const chkTd = el("td"); chkTd.append(chk);
    const acts = el("td", "olab-saved-acts");
    acts.append(
      btn("olab-mini-btn outlined", "Open", () => {
        openStrategy(cleanStrategy(s));
        page = "build";
        paintView();
        paintSidebar();
      }),
      btn("olab-mini-btn", "Chart", () => { closeOptLabFullscreen(); setSymbol(s.symbol); }),
      btn("olab-mini-btn", "Dup", () => { if(saveStrategyToDoc({ ...s, id: newStrategyId(), name: `${s.name.slice(0, 55)} copy`, showOnChart: false })){ paintView(); paintSidebar(); } }),
      btn("rs-x", "✕", () => deleteSavedStrategy(s.id), `Delete ${s.name}`)
    );
    tr.append(
      el("td", "num", s.symbol), nameTd,
      el("td", "num", `${sm.netCost >= 0 ? "DR" : "CR"} ${fmtMoneyAbs(Math.abs(sm.netCost), 0)}`),
      el("td", "num up", risk(fmtMoneyAbs(sm.maxProfit, 0))),
      el("td", "num down", risk(fmtMoneyAbs(sm.maxLoss, 0))),
      el("td", "num", closed ? "Expired" : risk(sm.pop != null && oddsIvOf(s) != null ? fmtPct(sm.pop, { digits: 0 }) : DASH)),
      chkTd, acts
    );
    tbody.append(tr);
  }
  t.append(thead, tbody);
  wrap.append(t);
  viewCtx.main.append(wrap);
}

/* ---------------- Boot ---------------- */
export function initOptLab(){
  if(started) return;
  started = true;
  seenChartSym = chartSymbol();
  setOptLabOpener(() => toggleOptLab("build"));
  sideTab = registerSidebarTab({
    id: ID,
    label: "Options Lab",
    icon: OPTLAB_ICON,
    order: 35,
    mount: mountSidebar,
    onShow: () => { askRate(); syncSymbol(chartSymbol()); paintSidebar(); },
  });
  updateBadge();
  onRemoteChange(() => { updateBadge(); levelsChanged(); paintAllSoon(); });
}

export function resetOptLabForTests(){
  closeLegPopover();
  stopFlow(); flow = { ...newFlow(), run: flow.run + 1 }; page = "build";
  cleanupChartRO();
  chainCache.clear(); symExpiries.clear(); histories.clear(); overnight = false; strategy = null; preview = null; labSym = null; seenChartSym = null; activeExpiry = null;
  ivShift = 0; dateFrac = 0; rangePct = null; started = false; sideTab = null; sideEl = null; drawerApi = null;
  savePopOpen = false; addPopOpen = false; morePopOpen = false; greeksOpen = false;
  drafts.clear(); settles.clear(); fillPref = "mid"; commPref = 0;
  opSeq++; optState = newOptState(); prefs = cleanOptLabPrefs(null); savedScope = "sym";
  rateNow = DEFAULT_RATE; rateAsked = false; simIv = SYNTH_IV; lastLiveSpot = null;
  if(isOptLabFullscreen()) coverPage(false);
  fsOpener = null;
  if(fsEl){ fsEl.remove?.(); fsEl = null; }
  viewCtx = null;
}
