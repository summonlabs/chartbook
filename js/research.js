/* ---------------- company research: the bottom drawer (local) ----------------
   Five pages over the chart: Statements (SEC filings: income statement, balance sheet, cash flow), Compare
   (companies side by side, each ratio against its own usual level), Valuation (fair value from cash flow,
   past multiples and dividends; its line on the chart), Filings (with insiders' trades and owners) and
   Screener (the US market by fundamentals: js/research-screen.js). The figures are worked out in
   js/research-model.js; the server reads them in server/sec.py. Opened from the Financials tab and the palette.
   Saved (js/sync.js): doc.research = {page, statement, period, compare: [SYM], screen: {filters, sector, sort,
   dir}} and doc.valuations = {SYM: {a, use, value, line, at}}. The chart's fair-value line is drawn from the
   latter by js/insights.js, with no request. Statements, Valuation and Filings follow the chart's symbol. */
import { toast } from "./dom.js";
import { getDoc, commit, onRemoteChange } from "./sync.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { showChartView } from "./layout.js";
import { registerSidebarTab, sidebarMode, setSidebarOpen } from "./sidebar.js";
import { fetchCompany, fetchFilings, fetchQuote, fetchSummary, isAbortError } from "./api.js";
import { activeChart, forEachChart } from "./chart-instance.js";
import { isQuoteless } from "./userdata.js";
import { dailyHistory, ensureDailyHistory, onDailyHistory } from "./performance.js";
import { setSymbol } from "./loader.js";
import { levelsChanged } from "./insights.js";
import { fmtBig, fmtPct, fmtNum, fmtPrice, fmtInt, DASH } from "./format.js";
import { el, btn, segment, check, table, rowHead, cell, groupRow, note } from "./research-ui.js";
import { paintScreener, SCREEN_DEFAULT } from "./research-screen.js";
import { STATEMENTS, statementTable, companyFigures, compareTable, ASSUMPTIONS, METHODS, defaultAssumptions, cleanAssumption, fairValues, defaultUse, blended, impliedGrowth, sensitivity,
         coversText, debtWords, fromYahoo, FILING_GROUPS, formWords, itemWords, insiderTrades, insiderMarks, SCREEN_SECTORS, cleanFilters, keepFocus } from "./research-model.js";
import { setTip } from "./tooltip.js";

const ID = "research", K = s => String(s || "").toUpperCase(), own = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null;
const RETRY_MS = 60000, COMPARE_MAX = 6, FILINGS_SHOWN = 100;
const PAGES = [["statements", "Statements"], ["compare", "Compare"], ["valuation", "Valuation"], ["filings", "Filings"], ["screener", "Screener"]];
const RESEARCH_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H11v17H4.5A2.5 2.5 0 0 0 2 22V5.5Z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H13v17h6.5a2.5 2.5 0 0 1 2.5 2V5.5Z"/></svg>';
const PAGE_META = {
  statements: "SEC income statement, balance sheet & cash flow",
  compare: "Side-by-side ratios vs peers",
  valuation: "DCF, multiples & fair-value chart line",
  filings: "10-K / 10-Q / 8-K, Form 4 insiders & owners",
  screener: "Screen the US market by fundamentals",
};
const fin = v => typeof v === "number" && Number.isFinite(v);

/* ---------------- what is saved ---------------- */
function prefs(){
  const r = getDoc()?.research, o = r && typeof r === "object" ? r : {}, s = o.screen && typeof o.screen === "object" ? o.screen : {};
  return { page: PAGES.some(p => p[0] === o.page) ? o.page : "statements", statement: STATEMENTS.some(x => x.id === o.statement) ? o.statement : "income",
           period: o.period === "quarterly" ? "quarterly" : "annual", compare: (Array.isArray(o.compare) ? o.compare : []).filter(x => typeof x === "string" && x).slice(0, COMPARE_MAX),
           screen: { filters: cleanFilters(s.filters ?? SCREEN_DEFAULT), sector: SCREEN_SECTORS.includes(s.sector) ? s.sector : "",
                     sort: typeof s.sort === "string" ? s.sort : "mcap", dir: s.dir === "asc" ? "asc" : "desc" } };
}
function save(patch){
  const d = getDoc(); if(!d) return;
  d.research = { ...prefs(), ...patch };
  commit();
  if(sideTab?.isShown()) paintSidebar();
}
function saveValuation(sym, v){
  const d = getDoc(); if(!d) return;
  const all = { ...(d.valuations || {}) };
  if(v) all[sym] = v; else delete all[sym];
  d.valuations = all;
  commit();
  levelsChanged();
  if(sideTab?.isShown()) paintSidebar();
}

/* ---------------- what is held ----------------
   One entry per request: {data, error, at, tried, busy}. A failure is asked again after RETRY_MS. */
const held = new Map();
function need(key, maxAge, ask){
  const e = held.get(key) || { data: null, error: null, at: 0, tried: 0, busy: false }, now = Date.now();
  held.set(key, e);
  if(e.busy || (e.data && now - e.at < maxAge) || now - e.tried < RETRY_MS) return e;
  e.busy = true; e.tried = now;
  ask().then(r => { e.data = r.data; e.error = null; e.at = Date.now(); }, err => { if(isAbortError(err)) e.tried = 0; else e.error = err; })
    .finally(() => { e.busy = false; paintSoon(); if(key.startsWith("in:")) syncChartInsiders(); });
  return e;
}
const HOUR = 3600000;
const company = sym => need("co:" + sym, 12 * HOUR, () => fetchCompany(sym, { channel: "company:" + sym, timeout: 60000 }));
const filings = sym => need("fi:" + sym, HOUR / 4, () => fetchFilings(sym, { channel: "filings:" + sym, timeout: 60000 }));
const insiders = sym => need("in:" + sym, 6 * HOUR, () => fetchSummary(sym, ["insiderTransactions", "majorHoldersBreakdown", "institutionOwnership"], { channel: "insiders:" + sym, timeout: 20000 }));
const quoteOf = sym => need("q:" + sym, RETRY_MS, () => fetchQuote([sym], { channel: "research-q:" + sym }));
const rowOf = e => e.data?.quoteResponse?.result?.[0] || null;
/** Why a company's page is empty, in words. */
function whyNot(e, sym){
  if(e.error?.status === 404) return `${sym} files no reports with the SEC.`;
  return `${sym}'s filings could not be read (${e.error?.detail || e.error?.message || "no answer"}). They are asked again in a minute.`;
}
/** What the comparison and the valuation read for `sym`: {fig, name, currency, bars} | {why} | {} (still reading). */
function figuresFor(sym){
  const c = company(sym); if(!c.data) return c.error ? { why: whyNot(c, sym) } : {};
  const qe = quoteOf(sym), q = rowOf(qe), cur = c.data.currency || "USD";
  if(!q) return qe.error || qe.data ? { why: `No quote for ${sym} just now.` } : {};
  let fx = 1;
  if(q.currency && cur !== q.currency){
    const f = quoteOf(`${cur}${q.currency}=X`), r = rowOf(f);
    if(!r) return f.error || f.data ? { why: `No ${cur} to ${q.currency} rate just now.` } : {};
    fx = r.regularMarketPrice;
  }
  ensureDailyHistory(sym, "research:" + sym);
  const h = dailyHistory(sym), bars = h?.bars || null;
  return { fig: companyFigures(c.data, { price: q.regularMarketPrice, marketCap: q.marketCap }, { bars, fx }), name: c.data.name, currency: q.currency || "USD", settled: !!bars || h?.last === "failed" };
}

/* ---------------- opening ---------------- */
let started = false, sideTab = null, sideEl = null;
let api = null, dom = null, page = null, frame = 0, retry = null, builtFor = "", seenSym = null;
export const isResearchOpen = () => drawerOpen() === ID;
export function toggleResearch(p){ if(isResearchOpen() && (!p || p === page)) closeDrawer(ID); else openResearch(p); }
export function openResearch(p = null){
  page = p || prefs().page;
  if(isResearchOpen()){ selectPage(page); return; }
  if(p && p !== prefs().page) save({ page: p });
  showChartView();
  if(sidebarMode() === "overlay") setSidebarOpen(false, { save: false });
  api = openDrawer({ id: ID, title: "Research", mount, onClose: () => { api = null; dom = null; builtFor = ""; clearTimeout(retry); if(sideTab?.isShown()) paintSidebar(); } });
  paint();
  if(sideTab?.isShown()) paintSidebar();
  dom?.tabs.get(page)?.focus?.();
}
function mount(body){
  const bar = el("div", "wt-bar rs-bar"), seg = el("div", "wt-seg"), tabs = new Map();
  seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Page");
  for(const [id, label] of PAGES){ const b = btn("wt-b", label, () => selectPage(id)); seg.append(b); tabs.set(id, b); }
  const tools = el("div", "rs-tools"), host = el("div", "rs-page");
  host.tabIndex = 0; host.setAttribute("role", "region");
  bar.append(seg, tools); body.append(bar, host);
  dom = { tabs, tools, host }; builtFor = "";
}
function selectPage(id){ page = id; builtFor = ""; save({ page: id }); paint(); if(sideTab?.isShown()) paintSidebar(); }
const chartSymbol = () => K(activeChart()?.model?.symbol || "SPY");
function mountSidebar(panel){
  sideEl = panel;
  panel.classList.add("rs-side-panel");
  paintSidebar();
}
function paintSidebar(){ if(sideEl) keepFocus(sideEl, fillSidebar); }
function fillSidebar(){
  const sym = chartSymbol(), p = prefs(), open = isResearchOpen(), curPage = open ? page : null;
  const fv = own(getDoc()?.valuations, sym)?.value;
  sideEl.textContent = "";

  const head = el("div", "dt-head"), toggle = btn("rs-side-toggle", open ? "Close drawer" : "Open drawer", () => toggleResearch());
  toggle.dataset.f = "toggle";
  head.append(el("span", "t", "Research"), toggle);
  sideEl.append(head);

  const body = el("div", "dt-scroll rs-side-body");
  const symBar = el("div", "rs-side-sym");
  symBar.append(el("strong", "num", sym));
  if(fin(fv)) symBar.append(el("span", "rs-side-tag num", `Fair value ${fmtPrice(fv)}`));
  else if(isQuoteless(sym)) symBar.append(el("span", "rs-side-note", "Screener & Compare work on any symbol"));
  body.append(symBar);

  const nav = el("div", "rs-side-nav");
  nav.setAttribute("role", "group"); nav.setAttribute("aria-label", "Research pages");
  for(const [id, label] of PAGES){
    const b = btn("rs-side-item", "", () => openResearch(id));
    b.dataset.page = id; b.dataset.f = "page:" + id;
    b.setAttribute("aria-pressed", String(curPage === id));
    const top = el("div", "rs-side-row");
    top.append(el("span", "rs-side-title", label));
    if(id === "compare" && p.compare.length) top.append(el("span", "rs-side-tag num", String(p.compare.length)));
    else if(id === "valuation" && fin(fv)) top.append(el("span", "rs-side-tag num", fmtPrice(fv)));
    b.append(top, el("span", "rs-side-desc", PAGE_META[id]));
    nav.append(b);
  }
  body.append(nav);

  if(p.compare.length){
    const sec = el("div", "rs-side-sec");
    const sh = el("div", "rs-side-sec-h");
    sh.append(el("span", null, "Comparing"), btn("rs-side-link", "Open Compare", () => openResearch("compare")));
    const chips = el("div", "rs-side-chips");
    for(const s of p.compare) chips.append(btn("rs-side-chip num", s, () => setSymbol(s), `Show ${s} on the chart`));
    sec.append(sh, chips);
    body.append(sec);
  }
  sideEl.append(body);
}
function paintSoon(){
  if(!api || frame) return;
  frame = requestAnimationFrame(() => { frame = 0; paint(); });
}
/** The loader's repaints: the pages of one company follow the chart's symbol; each chart's insider markers. */
export function researchTick(){
  syncChartInsiders();
  const sym = chartSymbol();
  if(sym === seenSym) return;
  seenSym = sym;
  if(sideTab?.isShown()) paintSidebar();
  if(api && page !== "screener" && page !== "compare") paintSoon();
}
function paint(){
  if(!api || !dom) return;
  const sym = seenSym = chartSymbol(), one = page !== "compare" && page !== "screener", key = page + "|" + (one ? sym : ""), same = builtFor === key;
  for(const [id, b] of dom.tabs) b.setAttribute("aria-pressed", String(id === page));
  const label = PAGES.find(p => p[0] === page)[1];
  api.setTitle(one ? `Research · ${sym} · ${label}` : `Research · ${label}`);
  dom.host.setAttribute("aria-label", label);
  const top = dom.host.scrollTop, left = dom.host.scrollLeft;
  builtFor = key;
  ({ statements: paintStatements, compare: paintCompare, valuation: paintValuation, filings: paintFilings,
     screener: (s, kept) => paintScreener({ show, tools, kept, get: () => prefs().screen, set: x => save({ screen: { ...prefs().screen, ...x } }), repaint: paintSoon, compare: addCompare }) })[page](sym, same);
  dom.host.scrollTop = same ? top : 0; dom.host.scrollLeft = same ? left : 0;
  clearTimeout(retry);                                        // a failure is asked again
  if([...held.values()].some(e => e.error && !e.busy)) retry = setTimeout(paintSoon, RETRY_MS + 1000);
}
const fill = (host, nodes) => keepFocus(host, () => { host.textContent = ""; host.append(...nodes); });
const show = (...nodes) => fill(dom.host, nodes);
const tools = (...nodes) => fill(dom.tools, nodes);

/* ---------------- statements ---------------- */
const figure = (kind, v) => v == null ? DASH : kind === "pct" ? fmtPct(v, { digits: 1 }) : kind === "times" || kind === "share" ? fmtNum(v, 2) : fmtBig(v);
function paintStatements(sym){
  const p = prefs(), e = company(sym), quarterly = p.period === "quarterly";
  tools(segment("Statement", STATEMENTS.map(s => [s.id, s.label]), p.statement, id => { save({ statement: id }); paint(); }),
        segment("Period", [["annual", "Yearly"], ["quarterly", "Quarterly"]], p.period, id => { save({ period: id }); paint(); }));
  if(!e.data) return show(note(e.error ? whyNot(e, sym) : `Reading ${sym}'s filings…`));
  const m = statementTable(e.data, p.statement, p.period), label = STATEMENTS.find(s => s.id === p.statement).label;
  if(!m.rows.length) return show(note(quarterly ? `${e.data.name} files yearly statements only.` : "No figures for this statement."));
  const { t, tbody } = table(`${e.data.name}: ${label}`, [`${e.data.currency}, ${quarterly ? "quarter" : "year"} to`, ...m.cols.map(c => c.label)]);
  for(const r of m.rows){
    const tr = el("tr", r.kind === "pct" || r.kind === "times" ? "rs-ratio" : ""); tr.append(rowHead(r.label));
    for(const c of r.cells){
      const td = cell(figure(r.kind, c.v), c.v == null ? "na" : c.v < 0 ? "down" : "");
      if(c.g != null) td.append(el("small", null, fmtPct(c.g, { digits: Math.abs(c.g) >= 1 ? 0 : 1, sign: true })));
      tr.append(td);
    }
    tbody.append(tr);
  }
  const yahoo = fromYahoo(e.data, p.period);
  show(t, note(`${e.data.name}, from its SEC filings${yahoo ? ` (${yahoo}: from Yahoo)` : ""}. The small figure is the change from a year earlier. Per-share figures are adjusted for splits.`));
}

/* ---------------- comparison ---------------- */
const multiple = (kind, v) => v == null ? DASH : kind === "pct" ? fmtPct(v, { digits: 1 }) : fmtNum(v, Math.abs(v) >= 100 ? 0 : 1) + "×";
function addCompare(sym){
  const list = prefs().compare, s = K(sym).trim(); if(!s || list.includes(s)) return false;
  if(list.length >= COMPARE_MAX){ toast(`Compare holds ${COMPARE_MAX} companies`); return false; }
  save({ compare: [...list, s] });
  if(page === "compare") paint();
  return true;
}
function addForm(){
  const f = el("form", "rs-add"), i = el("input", "scr-field"), b = el("button", "btn", "Add"); b.type = "submit";
  i.placeholder = "SYMBOL"; i.setAttribute("aria-label", "Symbol to compare"); i.autocomplete = "off"; i.spellcheck = false; i.maxLength = 20;
  i.addEventListener("input", () => { const a = i.selectionStart; i.value = i.value.toUpperCase(); i.setSelectionRange(a, a); });
  f.append(i, b);
  f.addEventListener("submit", ev => { ev.preventDefault(); if(i.value.trim()){ addCompare(i.value); i.value = ""; } });
  return f;
}
function paintCompare(sym, same){
  if(!same) tools(addForm(), btn("btn", "Add the chart's symbol", () => addCompare(chartSymbol())));
  const list = prefs().compare;
  if(!list.length) return show(note("Add up to six companies to see them side by side."));
  const got = {}, figs = {};
  for(const s of list){ got[s] = figuresFor(s); figs[s] = got[s].fig || null; }
  const heads = list.map(s => {
    const h = el("span", "rs-co"), x = btn("rs-x", "✕", () => { save({ compare: prefs().compare.filter(v => v !== s) }); paint(); });
    x.setAttribute("aria-label", `Remove ${s} from the comparison`);
    h.append(btn("wt-open", s, () => setSymbol(s), `Show ${s} on the chart`), x); return h;
  });
  const { t, tbody } = table("Comparison", ["", ...heads]);
  const line = (label, of) => { const tr = el("tr"); tr.append(rowHead(label), ...list.map(of)); tbody.append(tr); };
  line("Company", s => el("td", "rs-name", got[s].why || got[s].name || "Reading…"));
  line("Price", s => cell(figs[s]?.price != null ? `${fmtPrice(figs[s].price)} ${got[s].currency}` : DASH));
  line("Market value", s => cell(fmtBig(figs[s]?.cap)));
  line("Figures", s => cell(coversText(figs[s]?.last) || DASH));
  for(const g of compareTable(list, figs)){
    tbody.append(groupRow(g.label, list.length + 1));
    for(const r of g.rows){
      const tr = el("tr"); tr.append(rowHead(r.label));
      r.cells.forEach((c, i) => {
        const td = cell(multiple(r.kind, c.v), (c.best ? "rs-best" : "") + (c.v == null ? " na" : ""));
        const old = r.id === "de" && c.v != null ? debtWords(figs[list[i]]?.last) : "";
        if(old) td.append(el("small", null, old));
        if(c.usual != null) td.append(el("small", null, `usually ${multiple(r.kind, c.usual)}`));
        tr.append(td);
      });
      tbody.append(tr);
    }
  }
  show(t, note("“Usually” is the middle of the company's own last 10 years. The best of each row is marked."));
}

/* ---------------- valuation ----------------
   The inputs are built once for a company and kept while its data refreshes, so typing is never interrupted. */
let val = null;       // {sym, a, use, fig, currency, line, out}
function paintValuation(sym, same){
  const g = figuresFor(sym);
  if(!g.fig || !g.settled){ val = null; tools(); return show(note(g.why || `Reading ${sym}'s filings and prices…`)); }
  if(same && val?.sym === sym){ val.fig = g.fig; return outcome(); }
  const s = own(getDoc()?.valuations, sym), a = defaultAssumptions(g.fig);
  for(const k of Object.keys(ASSUMPTIONS)) if(fin(s?.a?.[k])) a[k] = cleanAssumption(k, s.a[k]);
  val = { sym, a, fig: g.fig, currency: g.currency, line: s?.line === true, out: el("div", "rs-out"),
          use: Array.isArray(s?.use) ? s.use.filter(u => METHODS.some(m => m.id === u)) : defaultUse(fairValues(g.fig, a)) };
  const form = el("form", "rs-inputs"); form.addEventListener("submit", ev => ev.preventDefault());
  form.append(el("h3", null, "Assumptions"));
  for(const [id, spec] of Object.entries(ASSUMPTIONS)){
    const l = el("label", "rs-in"), i = el("input", "scr-field num"); i.value = a[id] ?? ""; i.placeholder = DASH; i.inputMode = "decimal";
    l.append(el("span", null, spec.label), i, el("i", null, spec.unit)); setTip(l, spec.tip);
    i.addEventListener("input", () => { const v = cleanAssumption(id, i.value); if(v != null){ val.a[id] = v; outcome(); } });
    i.addEventListener("change", () => { i.value = val.a[id] ?? ""; keep(); });
    form.append(l);
  }
  form.append(btn("btn", "Back to the company's own record", () => { saveValuation(sym, null); builtFor = ""; paint(); }));
  tools();
  const wrap = el("div", "rs-val"); wrap.append(form, val.out);
  show(wrap); outcome();
}
function keep(){
  const v = blended(fairValues(val.fig, val.a), val.use);
  saveValuation(val.sym, { a: { ...val.a }, use: [...val.use], value: v == null ? null : Math.round(v * 100) / 100, line: val.line, at: Date.now() });
}
function outcome(){
  const { fig, a, use, out } = val, v = fairValues(fig, a), fair = blended(v, use), price = fig.price, focus = document.activeElement?.dataset?.f;
  out.textContent = "";
  const head = el("div", "rs-fair");
  head.append(el("b", "num", fair == null ? DASH : fmtPrice(fair)), el("span", null, fair == null ? "No method with a value is selected."
    : `fair value in ${val.currency}. The price, ${fmtPrice(price)}, is ${fmtPct(Math.abs(price / fair - 1), { digits: 0 })} ${price > fair ? "above" : "below"} it.`));
  const line = check("Draw it on the chart", val.line, on => { val.line = on; keep(); }); line.input.dataset.f = "line"; line.input.disabled = fair == null;
  head.append(line.label); out.append(head);
  const { t, tbody } = table("Fair value by method", ["Method", "Fair value", "Against the price"]);
  for(const m of METHODS){
    const x = v[m.id], d = x != null && price ? x / price - 1 : null, tr = el("tr"), th = rowHead("");
    const c = check(m.label, x != null && use.includes(m.id), on => { val.use = [...val.use.filter(u => u !== m.id), ...(on ? [m.id] : [])]; keep(); outcome(); }, m.tip);
    c.input.disabled = x == null; c.input.dataset.f = m.id; th.append(c.label);
    tr.append(th, cell(x == null ? DASH : fmtPrice(x)), cell(fmtPct(d, { digits: 0, sign: true }), d == null ? "na" : d >= 0 ? "up" : "down")); tbody.append(tr);
  }
  out.append(t);
  const ig = impliedGrowth(fig, a);
  if(ig != null) out.append(el("p", "rs-line", `Today's price expects free cash flow to grow ${fmtNum(ig, 1)}% a year for 5 years.${fig.now.fcfg5 == null ? "" : ` Over the last 5 it changed by ${fmtPct(fig.now.fcfg5, { digits: 1, sign: true })} a year.`}`));
  if(v.dcf != null){
    const s = sensitivity(fig, a), g = table("Cash-flow value by growth and required return", ["Return required", ...s.growth.map(x => `${fmtNum(x, 1)}% growth`)]);
    s.rows.forEach((r, k) => {
      const tr = el("tr"); tr.append(rowHead(`${fmtNum(r.discount, 1)}%`));
      r.cells.forEach((x, i) => tr.append(cell(x == null ? DASH : fmtPrice(x), (k === 2 && i === 2 ? "rs-best " : "") + (x == null ? "na" : x >= price ? "up" : "down"))));
      g.tbody.append(tr);
    });
    out.append(el("h3", null, "Cash-flow value at other assumptions"), g.t);
  }
  out.append(note(`From ${fig.last.annual ? "the year" : "the 12 months"} to ${fig.last.end}${fig.last.debtEnd ? `, debt of ${fig.last.debtEnd}` : ""}. Green is above today's price, red below.`));
  if(focus) out.querySelector(`[data-f="${focus}"]`)?.focus?.();
}

/* ---------------- the chart's insider markers ----------------
   Indicators > Insider trades: each chart's company's open-market buys (a green "I" under the bar) and sales (a red
   one over it), from the answer the Filings page reads. Only a company's chart asks: a fund, a coin or an index has
   no insiders. */
const INSIDERS = Symbol("insiders");
function sendInsiders(inst){
  const m = inst.model;
  if(!m.ind?.insiders) return;
  const s = K(m.symbol), L = inst.layer(INSIDERS, () => ({ sym: null, src: undefined }));
  const src = s && !isQuoteless(s) && m.meta?.instrumentType === "EQUITY" && K(m.meta.symbol) === s ? insiders(s).data : null;
  if(s === L.sym && src === L.src) return;
  L.sym = s; L.src = src;
  inst.view.setInsiders(s, src ? insiderMarks(insiderTrades(src.modules)) : null);
}
/** Hand every chart with Insider trades on its company's trades (asked when missing or older than 6 hours). */
export function syncChartInsiders(){ forEachChart(sendInsiders); }
/** The Indicators menu's Insider trades toggle changed (toolbar.js), here or in another window (main.js). */
export function insiderMarksChanged(){ syncChartInsiders(); }

/* ---------------- filings, insiders and owners ---------------- */
let filingGroup = "reports", follow = null;
/** js/filing-alerts.js hands over {on(sym), set(sym, on), holdings(), setHoldings(on)}. */
export function setFilingFollow(f){ follow = f; if(page === "filings") paintSoon(); }
const SEC_LINK = /^https:\/\/([\w-]+\.)*sec\.gov\//;
function paintFilings(sym){
  const e = filings(sym), n = insiders(sym), nodes = [segment("Filings", FILING_GROUPS.map(g => [g.id, g.label]), filingGroup, id => { filingGroup = id; paint(); })];
  if(follow) nodes.push(check(`Alert me to ${sym}'s filings`, follow.on(sym), v => follow.set(sym, v), "Annual, quarterly and news reports, and active stakes above 5%").label,
                        check("And all my holdings'", follow.holdings(), v => follow.setHoldings(v), "Every company in your portfolio").label);
  tools(...nodes);
  const left = el("section", "rs-col"), right = el("section", "rs-col rs-side");
  if(!e.data) left.append(note(e.error ? whyNot(e, sym) : `Reading ${sym}'s filings…`));
  else {
    const test = FILING_GROUPS.find(g => g.id === filingGroup).test, list = e.data.filings.filter(f => test(f.form)), { t, tbody } = table(`${e.data.name}: filings`, ["Filed", "Form", "What it is"]);
    for(const f of list.slice(0, FILINGS_SHOWN)){
      const tr = el("tr"), td = el("td", "rs-what"), words = itemWords(f.items) || formWords(f.form) || f.title || f.form, link = SEC_LINK.test(f.url || ""), a = el(link ? "a" : "span", link ? "dt-link" : "", words);
      if(link){ a.href = f.url; a.target = "_blank"; a.rel = "noopener noreferrer"; }
      td.append(a); tr.append(rowHead(f.date), el("td", "rs-form", f.form), td); tbody.append(tr);
    }
    left.append(list.length ? t : note("None of this kind."));
  }
  const mod = n.data?.modules, h = mod?.majorHoldersBreakdown, dl = el("dl", "dt-rows");
  const row = (label, v) => { const r = el("div", "dt-row"); r.append(el("dt", "rs-cut", label), el("dd", "num", fmtPct(v, { digits: 1 }))); dl.append(r); };
  row("Held by insiders", h?.insidersPercentHeld); row("Held by institutions", h?.institutionsPercentHeld);
  for(const o of (mod?.institutionOwnership?.ownershipList || []).slice(0, 6)) row(o.organization, o.pctHeld);
  right.append(el("h3", null, "Owners"), dl, el("h3", null, "Insider trades"));
  const trades = insiderTrades(mod);
  if(!trades.length) right.append(note(n.data ? "None reported." : n.error ? "No insider data for this symbol." : "Reading…"));
  else {
    const { t, tbody } = table("Insider trades", ["Date", "Who", "Trade", "Shares"]);
    for(const x of trades.slice(0, 40)){
      const tr = el("tr"), who = el("td", "rs-who", x.name); setTip(who, x.role);
      tr.append(rowHead(x.day), who, cell(x.side === "buy" ? "Bought" : x.side === "sell" ? "Sold" : "Other", x.side === "buy" ? "up" : x.side === "sell" ? "down" : "na", x.text), cell(fmtInt(x.shares))); tbody.append(tr);
    }
    right.append(t);
  }
  const wrap = el("div", "rs-two"); wrap.append(left, right); show(wrap);
}

export function initResearch(){
  if(started) return;
  started = true;
  sideTab = registerSidebarTab({ id: ID, label: "Research", icon: RESEARCH_ICON, order: 32, mount: mountSidebar, onShow: paintSidebar });
  onDailyHistory(sym => { if(page === "compare" ? prefs().compare.includes(sym) : page === "valuation" && sym === seenSym) paintSoon(); }, "research");
  onRemoteChange(() => { levelsChanged(); if(sideTab?.isShown()) paintSidebar(); if(page !== "valuation") paintSoon(); });
}
/** Test hook: what is open and held. */
export const researchInfo = () => ({ open: isResearchOpen(), page, held: [...held.keys()] });
export function resetResearchForTests(){
  clearTimeout(retry); retry = null; frame = 0;
  started = false; sideTab = null; sideEl = null; api = null; dom = null; page = null; builtFor = ""; seenSym = null; val = null;
  held.clear();
}
