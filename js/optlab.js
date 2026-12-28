/* ---------------- Options Lab: OptionStrat + OptionsProfitCalculator controller ----------------
   Clean terminal & Fullscreen Studio edition:
   - Right sidebar rail tab (id: "optlab", order: 35) — flat hairline-divided, quick presets & saved
   - Bottom drawer mode with freely resizable options table grip (220px..1600px, dblclick resets)
   - Dedicated In-App Fullscreen Studio mode (#optlabFs, Alt+Shift+O) with pinned header/rail/scenario
     bar, live ticker search overlay, Split-view draggable vertical divider, and full-height canvas
   - Unified Build / Optimizer / Flow / Saved views with live chart sync (optlabTick) */
import { toast } from "./dom.js";
import { state } from "./state.js";
import { applyViewThemeAttrs } from "./theme.js";
import { getDoc, commit, onRemoteChange } from "./sync.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { registerSidebarTab } from "./sidebar.js";
import { showChartView } from "./layout.js";
import { openSearch } from "./search.js";
import { fetchOptions, fetchQuote, isAbortError, abortChannel } from "./api.js";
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
  STRATEGY_GROUPS,
  STRATEGIES,
  baseEquitySymbol,
  parseLabChain,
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
import { SENTIMENTS, defaultSentimentTarget, formatOptMovePct, recommendStrategies } from "./optlab-optimizer.js";
import { renderPayoffChart, renderMiniPayoffSvg, renderRecCardChart } from "./optlab-chart.js";
import { renderHeatmap } from "./optlab-heatmap.js";
import { renderStrikeRail, renderMonthExpiryBar, closeLegPopover } from "./optlab-rail.js";
import { analyzeChainFlow, filterFlowRows, radarSymbols } from "./optlab-flow.js";

const ID = "optlab";
const CHAIN_TTL_MS = 60000;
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

/* ---------------- State ---------------- */
let started = false;
let sideTab = null, sideEl = null, sideGroup = "bullish";
let drawerApi = null, fsEl = null, viewCtx = null; // viewCtx: active mounted drawer or fullscreen DOM
const PAGES = [["build", "Build"], ["optimizer", "Optimizer"], ["flow", "Flow"], ["saved", "Saved"]];
const isPage = p => PAGES.some(x => x[0] === p);
let page = "build";
let prefs = cleanOptLabPrefs(null);
let labSym = null, seenChartSym = null, lastLiveSpot = null, tickThrottle = 0;
let strategy = null;
let activeExpiry = null;
let simIv = SYNTH_IV;
let rateNow = DEFAULT_RATE, rateAsked = false;
let ivShift = 0;
let dateFrac = 0;
let rangePct = null;
let savePopOpen = false, addPopOpen = false, morePopOpen = false, greeksOpen = false;
let paintFrame = 0, visFrame = 0, chartRO = null;

let optState = {
  sentiment: "bullish",
  targetPrice: null,
  expectedMove: null,
  manualTarget: false,
  expiry: null,
  budget: "",
  balance: 0.5, // 0 = Max Return .. 1 = Max Chance
  results: [],
  ranFor: "",
};
let savedScope = "sym";

/* ---------------- Chain & rate cache ---------------- */
const chainCache = new Map();
const symExpiries = new Map();

function chartSymbol(){
  const m = activeChart()?.model;
  return K(m?.symbol || "SPY");
}
function chartSpotFor(sym){
  const m = activeChart()?.model;
  if(m && K(m.symbol) === sym){
    const last = m.candles?.length ? m.candles[m.candles.length - 1]?.close : null;
    if(fin(last) && last > 0) return last;
    if(fin(m.meta?.regularMarketPrice) && m.meta.regularMarketPrice > 0) return m.meta.regularMarketPrice;
  }
  const q = heldQuote(sym)?.q;
  if(fin(q?.regularMarketPrice) && q.regularMarketPrice > 0) return q.regularMarketPrice;
  const se = symExpiries.get(sym);
  if(fin(se?.spot) && se.spot > 0) return se.spot;
  return 100;
}
function chartPrec(sym){
  const m = activeChart()?.model;
  const p = chartSpotFor(sym);
  return pricePrec(p, m && K(m.symbol) === sym ? m.meta?.priceHint : undefined);
}

function askRate(){
  if(rateAsked) return;
  rateAsked = true;
  fetchQuote(["^IRX"], { channel: "optlab-rate" }).then(res => {
    const q = res?.data?.quoteResponse?.result?.[0];
    const v = q?.regularMarketPrice;
    if(fin(v) && v >= 0 && v < 20){
      rateNow = +(v / 100).toFixed(4);
      if(strategy && strategy.rate === DEFAULT_RATE) strategy.rate = rateNow;
      paintAllSoon();
    }
  }).catch(() => {});
}

function getChainsMap(sym){
  const out = new Map();
  const prefix = sym + "|";
  for(const [k, v] of chainCache){
    if(k.startsWith(prefix) && v.chain?.expiry != null) out.set(v.chain.expiry, v.chain);
  }
  return out;
}
function getActiveChain(sym){
  const map = getChainsMap(sym);
  if(activeExpiry != null && map.has(activeExpiry)) return map.get(activeExpiry);
  return [...map.values()].sort((a, b) => a.expiry - b.expiry)[0] || null;
}
function useSynthetic(sym, exp = null){
  const spot = chartSpotFor(sym);
  const prev = symExpiries.get(sym);
  const expiries = prev?.synthetic && prev.expiries?.length ? prev.expiries : null;
  const ch = syntheticChain(sym, spot, { iv: simIv, r: rateNow, expiry: exp, expiries });
  symExpiries.set(sym, { expiries: ch.expiries, off: ch.off, divYield: 0, spot, synthetic: true, at: Date.now(), failed: false });
  chainCache.set(`${sym}|${ch.expiry}`, { chain: ch, at: Date.now(), inflight: false, failed: false });
  if(activeExpiry == null || !ch.expiries.includes(activeExpiry)) activeExpiry = ch.expiry;
  if(sym === labSym){
    ensureDefaultStrategy(sym);
    levelsChanged();
  }
  paintAllSoon();
  return ch;
}
function refreshSyntheticChains(sym){
  const se = symExpiries.get(sym);
  if(!se?.synthetic) return;
  const spot = chartSpotFor(sym);
  for(const exp of se.expiries){
    const key = `${sym}|${exp}`;
    if(!chainCache.has(key)) continue;
    const ch = syntheticChain(sym, spot, { iv: simIv, r: rateNow, expiry: exp, expiries: se.expiries });
    chainCache.set(key, { chain: ch, at: Date.now(), inflight: false, failed: false });
  }
}

function loadChain(sym, date = null, { force = false } = {}){
  const key = `${sym}|${date == null ? "first" : date}`;
  const existing = chainCache.get(key);
  const now = Date.now();
  if(!force && existing?.inflight) return existing.promise;
  if(!force && existing?.chain && now - existing.at < CHAIN_TTL_MS && !existing.chain.synthetic) return Promise.resolve(existing.chain);
  const se = symExpiries.get(sym);
  if(!force && se?.synthetic){
    return Promise.resolve(useSynthetic(sym, date));
  }
  const querySym = se?.optionSymbol || baseEquitySymbol(sym) || sym;
  const entry = { chain: existing?.chain || null, at: 0, inflight: true, failed: false, promise: null };
  chainCache.set(key, entry);
  entry.promise = fetchOptions(querySym, date, { channel: `optlab:${sym}:${date ?? "first"}` }).then(res => {
    const ch = parseLabChain(res?.data, { r: rateNow, nowMs: Date.now() });
    if(!ch || !ch.expiries.length){
      if(date == null) return useSynthetic(sym);
      entry.failed = true;
      return null;
    }
    ch.symbol = sym;
    symExpiries.set(sym, {
      expiries: ch.expiries,
      off: ch.off,
      divYield: ch.divYield,
      spot: ch.spot,
      optionSymbol: querySym,
      synthetic: false,
      at: Date.now(),
      failed: false,
    });
    if(ch.expiry != null){
      chainCache.set(`${sym}|${ch.expiry}`, { chain: ch, at: Date.now(), inflight: false, failed: false });
    }
    if(date == null){
      chainCache.delete(key);
      if(sym === labSym && (activeExpiry == null || !ch.expiries.includes(activeExpiry))){
        const target = Date.now() / 1000 + 28 * 86400;
        const best = ch.expiries.reduce((b, e) => Math.abs(e - target) < Math.abs(b - target) ? e : b, ch.expiries[0]);
        activeExpiry = best;
        if(best !== ch.expiry) loadChain(sym, best);
      }
    }
    if(sym === labSym){
      ensureDefaultStrategy(sym);
      levelsChanged();
    }
    paintAllSoon();
    return ch;
  }).catch(err => {
    entry.inflight = false;
    if(isAbortError(err)) return null;
    entry.failed = true;
    if(date == null) return useSynthetic(sym);
    paintAllSoon();
    return null;
  }).finally(() => {
    entry.inflight = false;
  });
  return entry.promise;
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
function syncSymbol(sym, { forceBuild = false } = {}){
  const next = K(sym || chartSymbol());
  if(labSym !== next){
    labSym = next;
    activeExpiry = null;
    rangePct = null;
    ivShift = 0;
    dateFrac = 0;
    optState.targetPrice = null;
    optState.expectedMove = null;
    optState.manualTarget = false;
    optState.results = [];
    if(forceBuild || !strategy || strategy.symbol !== next) strategy = null;
  }
  loadChain(next);
}
function ensureDefaultStrategy(sym){
  if(strategy && strategy.symbol === sym) return;
  const map = getChainsMap(sym);
  if(!map.size) return;
  const exps = [...map.keys()].sort((a, b) => a - b);
  const pExp = activeExpiry != null && map.has(activeExpiry) ? activeExpiry : exps[0];
  const tpl = buildTemplate("long-call", map, { primaryExpiry: pExp, fillMode: strategy?.fillMode || "mid", spot: chartSpotFor(sym), rate: rateNow });
  if(tpl){
    strategy = tpl;
    if(activeExpiry == null) activeExpiry = pExp;
  }
}
function applyTemplate(templateId){
  if(!labSym) labSym = chartSymbol();
  const se = symExpiries.get(labSym);
  const map = getChainsMap(labSym);
  if(!map.size){ loadChain(labSym); return; }
  const tplDef = STRATEGIES.find(s => s.id === templateId);
  const pExp = activeExpiry != null && map.has(activeExpiry) ? activeExpiry : [...map.keys()].sort((a, b) => a - b)[0];
  let farExp = null;
  if(tplDef?.multiExpiry && se?.expiries?.length > 1){
    const later = se.expiries.filter(e => e > pExp);
    const targetFar = pExp + 30 * 86400;
    farExp = later.length ? later.reduce((b, e) => Math.abs(e - targetFar) < Math.abs(b - targetFar) ? e : b, later[0]) : se.expiries[se.expiries.length - 1];
    if(farExp && !map.has(farExp)){
      loadChain(labSym, farExp).then(() => {
        const m2 = getChainsMap(labSym);
        const built = buildTemplate(templateId, m2, { primaryExpiry: pExp, farExpiry: farExp, fillMode: strategy?.fillMode || "mid", spot: chartSpotFor(labSym), rate: rateNow });
        if(built){ strategy = { ...built, showOnChart: strategy?.showOnChart ?? false }; rangePct = null; levelsChanged(); paintAllSoon(); }
      });
      return;
    }
  }
  const built = buildTemplate(templateId, map, { primaryExpiry: pExp, farExpiry: farExp, fillMode: strategy?.fillMode || "mid", spot: chartSpotFor(labSym), rate: rateNow });
  if(built){
    strategy = { ...built, showOnChart: strategy?.showOnChart ?? false, commission: strategy?.commission ?? 0 };
    rangePct = null;
    levelsChanged();
    paintAllSoon();
  }
}
function evalTsNow(sum){
  const nowTs = Math.floor(Date.now() / 1000);
  if(!sum?.horizonTs || sum.horizonTs <= nowTs) return nowTs;
  return Math.round(nowTs + (sum.horizonTs - nowTs) * Math.max(0, Math.min(1, dateFrac)));
}
function currentSummary(){
  if(!strategy || !strategy.legs.length) return null;
  const spot = chartSpotFor(strategy.symbol);
  const se = symExpiries.get(strategy.symbol);
  const off = se?.off ?? -5 * 3600;
  const nowTs = Math.floor(Date.now() / 1000);
  const baseSum = strategySummary(strategy, { spot, nowTs, evalTs: nowTs, ivShift, off });
  const evalTs = evalTsNow(baseSum);
  return { sum: strategySummary(strategy, { spot, nowTs, evalTs, ivShift, off }), spot, off, nowTs, evalTs };
}
function repriceLegFromChain(leg){
  if(leg.kind === "stock") return;
  const ch = getChainsMap(labSym).get(leg.expiry);
  const c = contractAt(ch, leg.strike, leg.kind);
  if(!c) return;
  leg.price = legEntryPrice(c, leg.side, strategy?.fillMode || "mid");
  leg.iv = c.iv ?? ch.atmIv ?? leg.iv;
}
function markCustom(){
  if(strategy) strategy.templateId = "custom";
}
function statusMeta(sym){
  const se = symExpiries.get(sym);
  if(se?.synthetic) return { label: "Simulated", cls: "sim", tip: `Theoretical BSM chain (no Yahoo options for ${sym}). Adjust Sim IV in More ▾.` };
  const ch = getActiveChain(sym);
  if(se?.optionSymbol && se.optionSymbol !== sym){
    return { label: `${se.optionSymbol} options`, cls: "", tip: `Real Yahoo equity option chain for ${se.optionSymbol} mapped from ${sym}${ch?.closed ? ` (last close ${ch.sessionDay || ""})` : ""}.` };
  }
  if(ch?.closed) return { label: "Closed", cls: "", tip: `Market closed: last session prices (${ch.sessionDay || "prior close"}), T=0 calibrated IV.` };
  return { label: "Live", cls: "", tip: "Live Yahoo option chain with T=0 calibrated implied volatility." };
}

/* ---------------- Chart levels integration (via js/insights.js) ---------------- */
export function optlabChartLevels(sym){
  const k = K(sym);
  if(strategy && strategy.showOnChart && K(strategy.symbol) === k && strategy.legs.length){
    const se = symExpiries.get(k);
    const sum = strategySummary(strategy, { spot: chartSpotFor(k), off: se?.off ?? -5 * 3600, ivShift });
    return strategyChartLevels(strategy, sum);
  }
  const pinned = savedList().find(s => s.symbol === k && s.showOnChart);
  if(pinned){
    const se = symExpiries.get(k);
    const sum = strategySummary(pinned, { spot: chartSpotFor(k), off: se?.off ?? -5 * 3600 });
    return strategyChartLevels(pinned, sum);
  }
  return [];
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
  // Gently refresh displayed spot readout if live price moved noticeably while visible
  if((isOptLabFullscreen() || isOptLabOpen()) && labSym === cSym){
    const s = chartSpotFor(cSym);
    const now = Date.now();
    if(lastLiveSpot !== null && s !== lastLiveSpot && now - tickThrottle > 1500){
      tickThrottle = now;
      lastLiveSpot = s;
      if(viewCtx?.symPx) viewCtx.symPx.textContent = fmtPrice(s, chartPrec(cSym));
    } else if(lastLiveSpot === null) lastLiveSpot = s;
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
  if(isOptLabOpen()) closeDrawer(ID);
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
}
export function closeOptLabFullscreen(){
  closeLegPopover();
  if(!fsEl || fsEl.hidden) return;
  fsEl.hidden = true;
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
  symTxt.append(el("span", "olab-sym-px", fmtPrice(chartSpotFor(sym), chartPrec(sym))));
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
    const cur = currentSummary();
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
        cell("Chance", sum.pop != null ? fmtPct(sum.pop, { digits: 0 }) : DASH),
        cell("Max profit", fmtMoneyAbs(sum.maxProfit, 0), sum.maxProfit > 0 ? "up" : ""),
        cell("Max loss", fmtMoneyAbs(sum.maxLoss, 0), sum.maxLoss < 0 ? "down" : "")
      );
      card.append(kpi);
      card.append(el("div", "olab-side-greeks num",
        `Δ ${sum.now.delta.toFixed(2)}  ·  Γ ${sum.now.gamma.toFixed(3)}  ·  Θ ${fmtSignedMoney(sum.now.theta, 1)}  ·  ν ${fmtSignedMoney(sum.now.vega, 1)}`));
      const chkRow = el("label", "olab-chk");
      const box = el("input"); box.type = "checkbox"; box.checked = !!strategy.showOnChart;
      box.addEventListener("change", () => { strategy.showOnChart = box.checked; levelsChanged(); });
      chkRow.append(box, el("span", null, "Show breakevens & strikes on chart"));
      card.append(chkRow);
    }
  } else if(strategy){
    card.append(el("p", "olab-muted", "No positions. Pick a quick strategy below or click Add + in Builder."));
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
        strategy = cleanStrategy(s);
        labSym = s.symbol;
        const firstExp = s.legs.find(l => l.expiry)?.expiry || null;
        if(firstExp) activeExpiry = firstExp;
        loadChain(s.symbol, firstExp);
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
  const followBtn = btn("olab-mini-btn outlined", "", () => { syncSymbol(chartSymbol(), { forceBuild: true }); paintView(); });
  const chartChkLbl = el("label", "olab-chk");
  const chartChk = el("input"); chartChk.type = "checkbox";
  chartChk.addEventListener("change", () => { if(strategy){ strategy.showOnChart = chartChk.checked; levelsChanged(); paintSidebar(); } });
  chartChkLbl.title = "Show strategy breakevens and strikes on the price chart";
  chartChkLbl.append(chartChk, el("span", null, "Chart lines"));
  const saveBtn = btn("olab-mini-btn outlined", "Save", () => { savePopOpen = !savePopOpen; addPopOpen = false; morePopOpen = false; paintView(); });
  const modeBtn = isFs
    ? btn("olab-mini-btn outlined", "Drawer", () => openOptLab(page), "Switch back to bottom drawer")
    : btn("olab-mini-btn outlined", "Fullscreen ⤢", () => openOptLabFullscreen(page), "Open OptionStrat-style Fullscreen Studio (Alt+Shift+O)");

  if(isFs){
    top.append(symBtn, statusTag, tabs, followBtn, el("span", "olab-acts-sp"), chartChkLbl, saveBtn, modeBtn);
  } else {
    top.append(tabs, symBtn, statusTag, followBtn, el("span", "olab-acts-sp"), chartChkLbl, saveBtn, modeBtn);
  }

  const pop = el("div", "olab-pop");
  const main = el("div", isFs ? "olab-main olab-fs-main" : "olab-main");

  root.append(top, pop, main);
  host.append(root);
  viewCtx = { isFs, root, tabBtns, symName, symPx, statusTag, followBtn, chartChk, saveBtn, pop, main, visHost: null, kpiHost: null, sliderHost: null, railHost: null };
}

function doExportCsv(){
  if(!strategy?.legs?.length) return;
  const cur = currentSummary();
  if(!cur) return;
  const mat = buildMatrix(strategy, { spot: cur.spot, nowTs: cur.nowTs, rangePct, ivShift, off: cur.off, mode: prefs.mode, rowCount: prefs.rowCount, summary: cur.sum });
  const csv = exportMatrixCsv(mat, strategy);
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `optlab-${strategy.symbol}-${strategy.templateId}.csv`);
  toast("Exported P&L matrix CSV", 2400, { id: "optlab-csv" });
}

function paintView(){
  if(!viewCtx) return;
  if(!labSym) syncSymbol(chartSymbol());
  const cSym = chartSymbol();
  const spot = chartSpotFor(labSym);
  const prec = chartPrec(labSym);
  const sm = statusMeta(labSym);
  if(drawerApi && !viewCtx.isFs) drawerApi.setTitle(`Options Lab · ${labSym} · ${PAGES.find(x => x[0] === page)[1]}`);
  for(const [id, b] of viewCtx.tabBtns) b.setAttribute("aria-pressed", String(id === page));
  viewCtx.symName.textContent = labSym;
  viewCtx.symPx.textContent = fmtPrice(spot, prec);
  viewCtx.statusTag.textContent = sm.label;
  viewCtx.statusTag.className = `olab-status-tag ${sm.cls}`;
  viewCtx.statusTag.title = sm.tip;
  viewCtx.followBtn.hidden = labSym === cSym;
  viewCtx.followBtn.textContent = `Follow ${cSym}`;
  viewCtx.chartChk.checked = !!strategy?.showOnChart;
  const hasLegs = !!strategy?.legs?.length;
  viewCtx.saveBtn.disabled = !hasLegs;
  if(!hasLegs) savePopOpen = false;

  // Inline Save popover
  viewCtx.pop.textContent = "";
  if(savePopOpen && strategy){
    viewCtx.pop.hidden = false;
    const form = el("form", "olab-save-form");
    const inp = el("input", "scr-field");
    inp.value = strategy.name; inp.maxLength = 60; inp.placeholder = "Strategy name";
    const go = el("button", "olab-btn", "Save strategy"); go.type = "submit";
    const cancel = btn("olab-mini-btn", "Cancel", () => { savePopOpen = false; paintView(); });
    form.addEventListener("submit", e => {
      e.preventDefault();
      strategy.name = inp.value.trim() || strategy.name || "Custom Strategy";
      if(saveStrategyToDoc(strategy)){
        savePopOpen = false;
        toast(`Saved "${strategy.name}"`, 2500, { id: "optlab-save" });
        paintView(); paintSidebar();
      }
    });
    form.append(el("span", null, "Save as"), inp, go, cancel);
    viewCtx.pop.append(form);
    if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => inp.focus?.());
  } else viewCtx.pop.hidden = true;

  // The Flow page stays in place (its scroll, focus and open menus) and refreshes only what changed
  if(page === "flow" && viewCtx.flow){ refreshFlow(); return; }
  if(page !== "flow") stopFlow();
  viewCtx.flow = null;
  cleanupChartRO();
  viewCtx.main.textContent = "";
  if(page === "flow") buildFlowPage();
  else if(page === "build") paintBuildPage(spot, prec);
  else if(page === "optimizer") paintOptimizerPage(spot, prec);
  else paintSavedPage();
}

/* ---- Build Page ---- */
function paintBuildPage(spot, prec){
  ensureDefaultStrategy(labSym);
  const se = symExpiries.get(labSym);
  const ch = getActiveChain(labSym);
  if(!strategy || !ch){
    viewCtx.main.append(el("div", "olab-empty", `Loading option chain for ${labSym}…`));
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
  const cust = el("option", null, "Custom"); cust.value = "custom"; sel.append(cust);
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
  renderStrikeRail(railHost, {
    chain: ch,
    expiries: se?.expiries || [ch.expiry],
    activeExpiry: activeExpiry ?? ch.expiry,
    strategy,
    spot,
    prec,
    chainOpen: prefs.chainOpen,
    onSelectExpiry: exp => {
      activeExpiry = exp;
      loadChain(labSym, exp).then(() => paintAllSoon());
      paintView();
    },
    onMoveAllToExpiry: exp => {
      loadChain(labSym, exp).then(newCh => {
        if(!newCh) return;
        for(const l of strategy.legs){
          if(l.kind !== "stock"){
            l.expiry = exp;
            const best = newCh.rows.reduce((b, r) => Math.abs(r.strike - l.strike) < Math.abs(b.strike - l.strike) ? r : b, newCh.rows[0]);
            if(best) l.strike = best.strike;
            repriceLegFromChain(l);
          }
        }
        levelsChanged();
        paintAllSoon();
      });
    },
    onPreviewLeg: (legId, newStrike, shiftAll) => {
      if(shiftAll) return;
      const l = strategy.legs.find(x => x.id === legId);
      if(!l) return;
      const savedK = l.strike, savedP = l.price, savedIv = l.iv;
      l.strike = newStrike;
      repriceLegFromChain(l);
      paintKpis();
      paintVisSoon();
      l.strike = savedK; l.price = savedP; l.iv = savedIv;
    },
    onMoveLeg: (legId, newStrike) => {
      const l = strategy.legs.find(x => x.id === legId);
      if(!l) return;
      l.strike = newStrike;
      repriceLegFromChain(l);
      markCustom();
      levelsChanged();
      paintAllSoon();
    },
    onEditLeg: (legId, patch) => {
      const l = strategy.legs.find(x => x.id === legId);
      if(!l) return;
      const expChanged = patch.expiry != null && patch.expiry !== l.expiry;
      if(patch.kind != null) l.kind = patch.kind;
      if(patch.side != null) l.side = patch.side;
      if(patch.qty != null) l.qty = patch.qty;
      if(patch.price != null) l.price = patch.price;
      if(patch.ivOffset != null) l.ivOffset = patch.ivOffset;
      if(patch.enabled != null) l.enabled = patch.enabled;
      if(expChanged){
        l.expiry = patch.expiry;
        loadChain(labSym, patch.expiry).then(newCh => {
          if(newCh?.rows?.length){
            const best = newCh.rows.reduce((b, r) => Math.abs(r.strike - l.strike) < Math.abs(b.strike - l.strike) ? r : b, newCh.rows[0]);
            if(best) l.strike = best.strike;
          }
          repriceLegFromChain(l);
          activeExpiry = patch.expiry;
          markCustom(); levelsChanged(); paintAllSoon();
        });
        return;
      }
      if(patch.reprice) repriceLegFromChain(l);
      markCustom();
      levelsChanged();
      paintAllSoon();
    },
    onRemoveLeg: legId => removeLeg(legId),
    onShiftAll: step => shiftAllLegs(step),
    onPickContract: (kind, side, strike, exp, contract) => {
      if(strategy.legs.length >= MAX_LEGS){ toast(`Maximum ${MAX_LEGS} legs reached`, 2400); return; }
      strategy.legs.push({
        id: newLegId(), kind, side, qty: 1, strike, expiry: exp,
        price: legEntryPrice(contract, side, strategy.fillMode),
        iv: contract.iv ?? ch.atmIv ?? SYNTH_IV, ivOffset: 0, enabled: true,
      });
      markCustom();
      levelsChanged();
      paintAllSoon();
    },
  });
  viewCtx.main.append(railHost);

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

function shiftAllLegs(step){
  const map = getChainsMap(labSym);
  for(const l of strategy.legs){
    if(l.kind === "stock") continue;
    const ch = map.get(l.expiry);
    if(!ch?.rows?.length) continue;
    const idx = ch.rows.findIndex(r => Math.abs(r.strike - l.strike) < 1e-6);
    if(idx < 0) continue;
    const next = Math.max(0, Math.min(ch.rows.length - 1, idx + step));
    l.strike = ch.rows[next].strike;
    repriceLegFromChain(l);
  }
  markCustom();
  levelsChanged();
  paintAllSoon();
}
function widenSpread(dir){
  const opt = strategy.legs.filter(l => l.kind !== "stock");
  if(opt.length < 2) return;
  const avg = opt.reduce((s, l) => s + l.strike, 0) / opt.length;
  const map = getChainsMap(labSym);
  for(const l of opt){
    const ch = map.get(l.expiry);
    if(!ch?.rows?.length) continue;
    const idx = ch.rows.findIndex(r => Math.abs(r.strike - l.strike) < 1e-6);
    if(idx < 0) continue;
    const sign = l.strike >= avg ? 1 : -1;
    const next = Math.max(0, Math.min(ch.rows.length - 1, idx + sign * dir));
    l.strike = ch.rows[next].strike;
    repriceLegFromChain(l);
  }
  markCustom();
  levelsChanged();
  paintAllSoon();
}
function addLeg(kind){
  if(strategy.legs.length >= MAX_LEGS){ toast(`Maximum ${MAX_LEGS} legs reached`, 2400); return; }
  const spot = chartSpotFor(labSym);
  if(kind === "stock"){
    strategy.legs.push({ id: newLegId(), kind: "stock", side: 1, qty: 100, strike: null, expiry: null, price: +spot.toFixed(2), iv: 0, ivOffset: 0, enabled: true });
  } else {
    const ch = getActiveChain(labSym);
    if(!ch?.rows?.length) return;
    const best = ch.rows.reduce((b, r) => Math.abs(r.strike - spot) < Math.abs(b.strike - spot) ? r : b, ch.rows[0]);
    const c = best[kind];
    strategy.legs.push({
      id: newLegId(), kind, side: 1, qty: 1, strike: best.strike, expiry: ch.expiry,
      price: legEntryPrice(c, 1, strategy.fillMode), iv: c?.iv ?? ch.atmIv ?? SYNTH_IV, ivOffset: 0, enabled: true,
    });
  }
  markCustom();
  levelsChanged();
  paintAllSoon();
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

    const qtyIn = el("input", "scr-field num olab-qty"); qtyIn.type = "number"; qtyIn.min = "1"; qtyIn.max = l.kind === "stock" ? "10000" : "100"; qtyIn.value = String(l.qty);
    qtyIn.addEventListener("change", () => { l.qty = Math.max(1, Math.round(Number(qtyIn.value) || 1)); paintAllSoon(); });

    const typeSel = el("select", "scr-field olab-type-sel");
    for(const [id, lbl] of [["call", "Call"], ["put", "Put"], ["stock", "Shares"]]){
      const o = el("option", null, lbl); o.value = id; typeSel.append(o);
    }
    typeSel.value = l.kind;
    typeSel.addEventListener("change", () => {
      const next = typeSel.value;
      l.kind = next;
      if(next === "stock"){ l.strike = null; l.expiry = null; l.qty = 100; l.price = +chartSpotFor(labSym).toFixed(2); l.iv = 0; }
      else {
        const ch = getActiveChain(labSym);
        l.expiry = ch?.expiry ?? exps[0];
        l.qty = 1;
        const best = ch?.rows?.reduce((b, r) => Math.abs(r.strike - chartSpotFor(labSym)) < Math.abs(b.strike - chartSpotFor(labSym)) ? r : b, ch.rows[0]);
        l.strike = best?.strike ?? chartSpotFor(labSym);
        repriceLegFromChain(l);
      }
      markCustom(); levelsChanged(); paintAllSoon();
    });

    const expTd = el("td");
    const kTd = el("td");
    const ivTd = el("td", "num");
    let legDelta = l.side * l.qty;

    if(l.kind === "stock"){
      expTd.textContent = "—"; kTd.textContent = "—"; ivTd.textContent = "—";
    } else {
      const eSel = el("select", "scr-field olab-exp-sel");
      for(const e of exps){
        const o = el("option", null, `${fmtDay(e)} (${dteLabel(e, se?.off)})`); o.value = String(e); eSel.append(o);
      }
      eSel.value = String(l.expiry);
      eSel.addEventListener("change", () => {
        const e = +eSel.value;
        l.expiry = e;
        loadChain(labSym, e).then(() => { repriceLegFromChain(l); markCustom(); levelsChanged(); paintAllSoon(); });
      });
      expTd.append(eSel);

      const ch = map.get(l.expiry) || getActiveChain(labSym);
      const kSel = el("select", "scr-field num olab-k-sel");
      for(const rw of ch?.rows || []){
        const o = el("option", null, String(rw.strike)); o.value = String(rw.strike); kSel.append(o);
      }
      kSel.value = String(l.strike);
      kSel.addEventListener("change", () => { l.strike = +kSel.value; repriceLegFromChain(l); markCustom(); levelsChanged(); paintAllSoon(); });
      kTd.append(kSel);

      const c = contractAt(ch, l.strike, l.kind);
      legDelta = c ? l.side * l.qty * 100 * (c.delta ?? 0) : 0;
      const ivWrap = el("div", "olab-iv-cell");
      ivWrap.append(el("span", "num", fmtPct(l.iv, { digits: 0 })));
      const offIn = el("input", "scr-field num olab-ivoff");
      offIn.type = "number"; offIn.step = "1"; offIn.min = "-50"; offIn.max = "100";
      offIn.value = String(Math.round((l.ivOffset || 0) * 100));
      offIn.title = "Per-leg IV offset (percentage points)";
      offIn.addEventListener("change", () => { l.ivOffset = (Number(offIn.value) || 0) / 100; paintAllSoon(); });
      ivWrap.append(offIn);
      ivTd.append(ivWrap);
    }

    const pxWrap = el("div", "olab-px-cell");
    const pxIn = el("input", "scr-field num olab-px"); pxIn.type = "number"; pxIn.step = "0.01"; pxIn.min = "0"; pxIn.value = l.price.toFixed(2);
    pxIn.addEventListener("change", () => { const n = Number(pxIn.value); if(fin(n) && n >= 0){ l.price = +n.toFixed(4); paintAllSoon(); } });
    pxWrap.append(pxIn);
    if(l.kind !== "stock"){
      const c = contractAt(map.get(l.expiry), l.strike, l.kind);
      if(c){
        for(const [lbl, val] of [["B", c.bid], ["M", c.mid ?? c.price], ["A", c.ask]]){
          if(val == null) continue;
          pxWrap.append(btn("olab-qb", lbl, () => { l.price = +val.toFixed(4); paintAllSoon(); }, `${lbl}: ${fmtPrice(val, prec)}`));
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

function paintKpis(){
  if(!viewCtx?.kpiHost) return;
  viewCtx.kpiHost.textContent = "";
  const cur = currentSummary();
  if(!cur) return;
  const { sum, spot, off } = cur;
  const prec = chartPrec(strategy.symbol);
  const k = (lbl, val, cls = "") => {
    const box = el("div", "olab-stat5");
    box.append(el("span", "olab-stat5-l", lbl), el("strong", "num " + cls, val));
    return box;
  };
  const beText = formatBreakevenText(strategy, sum, spot, prec, { off, ivShift });
  const row = el("div", "olab-stats5");
  row.append(
    k(sum.netCost >= 0 ? "NET DEBIT" : "NET CREDIT", fmtMoneyAbs(Math.abs(sum.netCost), 0)),
    k("MAX LOSS", fmtMoneyAbs(sum.maxLoss, 0), sum.maxLoss < 0 ? "down" : ""),
    k("MAX PROFIT", fmtMoneyAbs(sum.maxProfit, 0), sum.maxProfit > 0 ? "up" : ""),
    k("CHANCE OF PROFIT", sum.pop != null ? fmtPct(sum.pop, { digits: 1 }) : DASH, "pop"),
    k("BREAKEVEN", beText)
  );
  viewCtx.kpiHost.append(row);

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
  const cur = currentSummary();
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
  const ivRst = btn("olab-iv-rst", "reset", () => { ivShift = 0; paintSliders(); paintKpis(); paintVisuals(); }, "Reset IV to live value");
  ivRst.hidden = Math.abs(ivShift) < 0.01;
  ivCap.append(ivTxt, ivRst);
  const ivIn = el("input"); ivIn.type = "range"; ivIn.min = "10"; ivIn.max = "300"; ivIn.step = "5"; ivIn.value = String(Math.round(ivMult * 100));
  ivIn.addEventListener("input", () => {
    const mult = Number(ivIn.value) / 100;
    ivShift = mult - 1;
    ivTxt.textContent = `IMPLIED VOLATILITY: ${Math.max(1, Math.round(baseIvPct * mult))}%`;
    ivRst.hidden = Math.abs(ivShift) < 0.01;
    paintKpis();
    paintVisSoon();
  });
  ivWrap.append(ivCap, ivIn);

  row1.append(rngWrap, ivWrap);

  // Show DATE slider when Graph or Split is visible
  if(prefs.view !== "table"){
    const dtWrap = el("label", "olab-sl");
    const dateLbl = dateFrac >= 0.999 ? "DATE: Expiration" : dateFrac <= 0.001 ? `DATE: Now (${dteLeft.toFixed(0)}d)` : `DATE: ${fmtDay(evTs)} (${dteLeft.toFixed(1)}d)`;
    const dtTxt = el("span", "olab-sl-cap num", dateLbl);
    const dtIn = el("input"); dtIn.type = "range"; dtIn.min = "0"; dtIn.max = "1000"; dtIn.step = "1"; dtIn.value = String(Math.round(dateFrac * 1000));
    dtIn.addEventListener("input", () => {
      dateFrac = Number(dtIn.value) / 1000;
      const c2 = currentSummary();
      const dl = c2?.sum?.horizonTs ? Math.max(0, (c2.sum.horizonTs - c2.evalTs) / 86400) : 0;
      dtTxt.textContent = dateFrac >= 0.999 ? "DATE: Expiration" : dateFrac <= 0.001 ? `DATE: Now (${dl.toFixed(0)}d)` : `DATE: ${fmtDay(c2.evalTs)} (${dl.toFixed(1)}d)`;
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
        strategy.fillMode = id;
        for(const l of strategy.legs) repriceLegFromChain(l);
        paintAllSoon();
      });
      fb.setAttribute("aria-pressed", String(strategy.fillMode === id));
      fillSeg.append(fb);
    }

    const hasOpt = strategy.legs.some(l => l.enabled !== false && l.kind !== "stock");
    const legTools = el("div", "olab-mp-btns");
    const sL = btn("olab-mini-btn outlined", "◀ Shift", () => shiftAllLegs(-1)); sL.disabled = !hasOpt;
    const sR = btn("olab-mini-btn outlined", "Shift ▶", () => shiftAllLegs(1)); sR.disabled = !hasOpt;
    const nar = btn("olab-mini-btn outlined", "Narrow", () => widenSpread(-1)); nar.disabled = strategy.legs.filter(l => l.kind !== "stock").length < 2;
    const wid = btn("olab-mini-btn outlined", "Widen", () => widenSpread(1)); wid.disabled = nar.disabled;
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
      inp.addEventListener("change", () => { const n = Number(inp.value); if(fin(n)) onSet(Math.max(min, Math.min(max, n))); });
      w.append(inp);
      if(suffix) w.append(el("i", null, suffix));
      return w;
    };
    const asRow = el("div", "olab-mp-btns");
    asRow.append(
      numField("Rate", +(strategy.rate * 100).toFixed(2), 0.1, 0, 20, v => { strategy.rate = v / 100; paintAllSoon(); }, "%"),
      numField("Div", +(strategy.divYield * 100).toFixed(2), 0.1, 0, 20, v => { strategy.divYield = v / 100; paintAllSoon(); }, "%"),
      numField("Comm/ct", strategy.commission, 0.05, 0, 25, v => { strategy.commission = v; paintAllSoon(); }, "$")
    );
    if(se?.synthetic){
      asRow.append(numField("Sim IV", Math.round(simIv * 100), 1, 5, 300, v => { simIv = v / 100; refreshSyntheticChains(labSym); for(const l of strategy.legs) repriceLegFromChain(l); paintAllSoon(); }, "%"));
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
  if(!cur){
    host.append(el("div", "olab-empty", "No active positions. Click Add + or pick a strategy template above."));
    return;
  }
  const { sum, spot, off, nowTs, evalTs } = cur;
  const prec = chartPrec(strategy.symbol);

  if(prefs.view === "table" || prefs.view === "split"){
    const tHost = el("div", "olab-vis-pane");
    const mat = buildMatrix(strategy, { spot, nowTs, rangePct, ivShift, off, mode: prefs.mode, rowCount: prefs.rowCount, summary: sum });
    let selCol = 0, bestD = Infinity;
    for(let i = 0; i < mat.dates.length; i++){
      const d = Math.abs(mat.dates[i].ts - evalTs);
      if(d < bestD){ bestD = d; selCol = i; }
    }
    renderHeatmap(tHost, mat, {
      spot, summary: sum, strategy, mode: prefs.mode, selectedCol: selCol, prec,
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
      const curves = buildCurves(strategy, { spot, evalTs, nowTs, rangePct, ivShift, off, summary: sum });
      renderPayoffChart(cHost, curves, {
        spot, summary: sum, strategy, mode: prefs.mode, showProb: prefs.showProb, greekOverlay: prefs.greekOverlay, prec,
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
  const map = getChainsMap(labSym);
  const ch = (exp != null && map.get(exp)) || getActiveChain(labSym) || null;
  const d = defaultSentimentTarget(optState.sentiment, spot, ch, { expiry: exp ?? ch?.expiry });
  optState.targetPrice = d.targetPrice;
  optState.expectedMove = d.expectedMove;
  return d;
}

function paintOptimizerPage(spot, prec){
  const wrap = el("div", "olab-scroll-page olab-opt-page");
  const se = symExpiries.get(labSym);
  const exps = se?.expiries || [];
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
  tIn.value = (isDir ? optState.expectedMove : optState.targetPrice).toFixed(2);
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
    if(fin(n) && n > 0){
      optState.manualTarget = true;
      if(isDir){
        optState.expectedMove = n;
        optState.targetPrice = +(spot + n).toFixed(2);
      } else {
        optState.targetPrice = n;
        optState.expectedMove = +Math.abs(n - spot).toFixed(2);
      }
      tPctEl.textContent = pctLabel();
      runOpt();
    }
  });
  tWrap.append(tIn, tPctEl);

  const bWrap = el("label", "olab-opt-f");
  bWrap.append(el("span", null, "Budget: $"));
  const bIn = el("input", "scr-field num olab-budget-in");
  bIn.type = "number"; bIn.placeholder = "None"; bIn.value = optState.budget;
  bIn.addEventListener("change", () => { optState.budget = bIn.value.trim(); runOpt(); });
  bWrap.append(bIn);
  inputsRow.append(tWrap, bWrap);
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
        loadChain(labSym, exp).then(() => {
          if(!optState.manualTarget && optState.expiry === exp){
            applySentimentDefaults(spot, exp);
            if(page === "optimizer" && viewCtx) paintView();
          } else runOpt();
        });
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
    const pExp = optState.expiry ?? activeExpiry ?? exps[0];
    if(!pExp) return;
    const compute = () => {
      const map = getChainsMap(labSym);
      if(!optState.manualTarget && map.has(pExp)){
        applySentimentDefaults(spot, pExp);
        tIn.value = (isDir ? optState.expectedMove : optState.targetPrice).toFixed(2);
        tPctEl.textContent = pctLabel();
      }
      const budgetVal = Number(optState.budget);
      const move = Math.max(spot * 0.01, isDir ? optState.expectedMove : Math.abs(optState.targetPrice - spot));
      const targetLo = isDir ? Math.max(0.01, spot - move) : null;
      const targetHi = isDir ? spot + move : null;
      optState.results = recommendStrategies(map, {
        primaryExpiry: pExp,
        spot,
        sentiment: optState.sentiment,
        targetPrice: optState.targetPrice,
        expectedMove: isDir ? optState.expectedMove : null,
        targetLo,
        targetHi,
        budget: fin(budgetVal) && budgetVal > 0 ? budgetVal : null,
        balance: optState.balance,
        liquidOnly: !se?.synthetic,
        r: rateNow,
        q: se?.divYield ?? 0,
        fillMode: strategy?.fillMode || "mid",
      });
      paintOptCards(resHost, prec, spot, isDir ? { targetLo, targetHi } : { targetPrice: optState.targetPrice });
    };
    if(skipFetch && getChainsMap(labSym).has(pExp)){ compute(); return; }
    resHost.textContent = "";
    resHost.append(el("div", "olab-empty", "Ranking best strategies…"));
    loadChain(labSym, pExp).then(compute);
  }

  runOpt(getChainsMap(labSym).has(optState.expiry));
}

function paintOptCards(host, prec, spot, targetOpts = {}){
  host.textContent = "";
  if(!optState.results.length){
    host.append(el("div", "olab-empty", "No strategies matched this target price and budget. Try adjusting Target Price, picking a farther expiration, or clearing Budget."));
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
    const chPct = Math.round((item.chance || 0) * 100);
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
      strategy = cleanStrategy(st);
      const firstExp = strategy.legs.find(l => l.expiry)?.expiry;
      if(firstExp) activeExpiry = firstExp;
      page = "build";
      rangePct = null;
      levelsChanged();
      paintView();
      paintSidebar();
    });

    card.append(title, metrics, chartBox, openBtn);
    host.append(card);
  }
}

/* ---- Flow Page (js/optlab-flow.js does the figures) ---- */
const FLOW_LIVE_MS = 20000, FLOW_GAP_MS = 200, FLOW_EXPIRIES = 4, FLOW_LIVE_EXPIRIES = 2, FLOW_MAX_ROWS = 200, FLOW_STRIKES = 21;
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
  else { abortChannel(FLOW_CHANNEL); flow.key = null; }        // half a scan: the next visit starts over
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
/** The watchlist's symbols one after another, each one's nearest expiration. The chains are kept for Build. */
async function scanFlowRadar(alive){
  const syms = flowRadarList(), chains = [], none = [];
  for(const [i, sym] of syms.entries()){
    if(i) await new Promise(ok => setTimeout(ok, FLOW_GAP_MS));
    if(!alive()) return;
    flow.note = `Scanning ${sym} (${i + 1} of ${syms.length})`;
    flowChanged();
    let ch = null;
    try{ ch = parseLabChain((await fetchOptions(sym, null, { channel: FLOW_CHANNEL }))?.data, { r: rateNow }); }
    catch(e){ if(isAbortError(e)) return; }
    if(!alive()) return;
    if(!ch?.rows.length || ch.expiry == null){ none.push(sym); continue; }
    ch.symbol = sym;
    symExpiries.set(sym, { expiries: ch.expiries, off: ch.off, divYield: ch.divYield, spot: ch.spot, optionSymbol: sym, synthetic: false, at: Date.now(), failed: false });
    chainCache.set(`${sym}|${ch.expiry}`, { chain: ch, at: Date.now(), inflight: false, failed: false });
    chains.push(ch);
    analyzeFlow(chains);
  }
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
    legs: [{ kind: r.kind, side: 1, qty: 1, strike: r.strike, expiry: r.expiry, price: r.price, iv: r.iv }],
    rate: rateNow, divYield: symExpiries.get(r.symbol)?.divYield ?? 0,
  });
  if(!st) return;
  if(labSym !== st.symbol){
    labSym = st.symbol;
    Object.assign(optState, { targetPrice: null, expectedMove: null, manualTarget: false, expiry: null, results: [] });
  }
  strategy = st;
  activeExpiry = r.expiry;
  rangePct = null; ivShift = 0; dateFrac = 0;
  page = "build";
  loadChain(st.symbol, r.expiry);
  levelsChanged();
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

  const message = flow.synthetic ? `No Yahoo option chain for ${labSym}. The chain in Build is simulated: it has no volume or open interest, so there is no flow to show.`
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
    const b = btn("olab-flow-print num", "", () => {}, `${flowSideText(p)}, ${fmtDay(p.expiry)}, ${new Date(p.at * 1000).toLocaleTimeString()}. Open in Build.`);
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
    open.type = "button"; open.dataset.flow = r.key; open.title = `Open as a long ${r.kind} in Build`;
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
    const se = symExpiries.get(s.symbol);
    const sm = strategySummary(s, { spot: chartSpotFor(s.symbol), off: se?.off ?? -5 * 3600 });
    const nameTd = el("td", "olab-opt-name");
    nameTd.append(el("strong", null, s.name), el("small", "num", fmtLegsSummary(s.legs)));
    const chk = el("input"); chk.type = "checkbox"; chk.checked = !!s.showOnChart;
    chk.addEventListener("change", () => {
      const d = getDoc();
      if(d?.optStrategies?.[s.id]){ d.optStrategies[s.id] = { ...s, showOnChart: chk.checked }; commit(); levelsChanged(); }
    });
    const chkTd = el("td"); chkTd.append(chk);
    const acts = el("td", "olab-saved-acts");
    acts.append(
      btn("olab-mini-btn outlined", "Open", () => {
        strategy = cleanStrategy(s);
        labSym = s.symbol;
        const firstExp = s.legs.find(l => l.expiry)?.expiry;
        if(firstExp) activeExpiry = firstExp;
        page = "build";
        loadChain(s.symbol, firstExp);
        levelsChanged();
        paintView();
        paintSidebar();
      }),
      btn("olab-mini-btn", "Chart", () => { closeOptLabFullscreen(); setSymbol(s.symbol); }),
      btn("olab-mini-btn", "Dup", () => saveStrategyToDoc({ ...s, id: newStrategyId(), name: `${s.name} copy`, showOnChart: false })),
      btn("rs-x", "✕", () => deleteSavedStrategy(s.id), `Delete ${s.name}`)
    );
    tr.append(
      el("td", "num", s.symbol), nameTd,
      el("td", "num", `${sm.netCost >= 0 ? "DR" : "CR"} ${fmtMoneyAbs(Math.abs(sm.netCost), 0)}`),
      el("td", "num up", fmtMoneyAbs(sm.maxProfit, 0)),
      el("td", "num down", fmtMoneyAbs(sm.maxLoss, 0)),
      el("td", "num", sm.pop != null ? fmtPct(sm.pop, { digits: 0 }) : DASH),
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
  chainCache.clear(); symExpiries.clear(); strategy = null; labSym = null; seenChartSym = null; activeExpiry = null;
  ivShift = 0; dateFrac = 0; rangePct = null; started = false; sideTab = null; sideEl = null; drawerApi = null;
  savePopOpen = false; addPopOpen = false; morePopOpen = false; greeksOpen = false;
  if(fsEl){ fsEl.remove?.(); fsEl = null; }
  viewCtx = null;
}
