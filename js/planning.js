/* ---------------- local: the Plan drawer: target weights, stress tests, net worth ----------------
   Three pages over the portfolio (all accounts), opened by the Portfolio tab's Plan button or the command palette:
   - Targets: a target weight for each holding, and for a symbol not held yet; the trades that reach them, with new
     money put in or buying only (planning-model.js rebalance). A holding without a target is left alone; what no
     target takes stays in cash.
   - Stress tests: the portfolio through the 2008, dot-com, Covid and 2022 falls, and long-term rates up 1 and 2 points
     (planning-model.js stressTests), from the daily histories of the holdings, the S&P 500 and the 10-year yield.
   - Net worth: the portfolio, cash, property and the rest, less mortgages, loans and cards. One figure a day is kept
     while every holding has a price; the line under it shows them.
   While the drawer is open the quote poll asks the held symbols' prices (as the Portfolio tab does while it is shown).
   Saved in the user's document: planning {page, targets {SYM: percent}, buyOnly, items [{id, name, type, value}]} and
   netWorth [[day, net]]. New money is for this session only. */
import { getDoc, commit, onRemoteChange } from "./sync.js";
import { openDrawer, closeDrawer, drawerOpen } from "./drawer.js";
import { showChartView } from "./layout.js";
import { sidebarMode, setSidebarOpen } from "./sidebar.js";
import { fetchQuote, isAbortError } from "./api.js";
import { onQuotes } from "./quote-store.js";
import { addQuoteSymbols, quoteSymbolsChanged } from "./watchlist.js";
import { dailyHistory, ensureDailyHistory, onDailyHistory } from "./performance.js";
import { portfolioPlan, heldSymbols, onPortfolioChange, setPlanOpener } from "./portfolio.js";
import { money, signedPct } from "./portfolio-model.js";
import { cleanTargets, rebalance, currentWeights, parsePercent, CRISES, stressTests, WORTH_TYPES, worthType, cleanItems, netWorth, recordWorth,
         parseAmount, worthPath } from "./planning-model.js";
import { fmtNum, fmtDayKey, DASH } from "./format.js";
import { el, btn, check, table, rowHead, cell, groupRow, note } from "./research-ui.js";
import { setTip } from "./tooltip.js";

const ID = "planning", K = s => String(s ?? "").trim().toUpperCase(), fin = v => typeof v === "number" && Number.isFinite(v);
const PAGES = [["targets", "Targets"], ["stress", "Stress tests"], ["worth", "Net worth"]];
const SPX = "^GSPC", TNX = "^TNX", AT_ONCE = 2, RETRY_MS = 60000, SYM_RE = /^[A-Z0-9^][A-Z0-9.\-=^&]{0,19}$/;
const NO_PORTFOLIO = "Add your trades in the Portfolio tab first: the targets and the stress tests read them.";
const usd = (v, sign = false, digits = 2) => money(v, { sign, digits, fmt: (x, d) => fmtNum(x, d) });
const pct = v => fin(v) ? `${v.toFixed(1)}%` : DASH;
const tone = v => !fin(v) || Math.abs(v) < 0.005 ? "na" : v > 0 ? "up" : "down";
const amount = v => fmtNum(v, Number.isInteger(v) ? 0 : 2);
const longDay = d => fmtDayKey(d, { weekday: false, year: true });
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const setCell = (td, text, cls = "") => { td.textContent = text; td.className = "num " + cls; };
const findF = key => [...(dom?.host.querySelectorAll("[data-f]") || [])].find(x => x.dataset.f === key) || null;

/* ---------------- what is saved ---------------- */
function prefs(){
  const p = getDoc()?.planning, o = p && typeof p === "object" && !Array.isArray(p) ? p : {}, targets = {};
  for(const [k, v] of Object.entries(cleanTargets(o.targets))) if(SYM_RE.test(k)) targets[k] = v;
  return { page: PAGES.some(x => x[0] === o.page) ? o.page : "targets", targets, buyOnly: o.buyOnly === true, items: cleanItems(o.items) };
}
function save(patch){
  const d = getDoc(); if(!d) return;
  d.planning = { ...prefs(), ...patch };
  commit();
}

/* ---------------- opening ---------------- */
let api = null, dom = null, page = "targets", frame = 0, tickFrame = 0, builtFor = "", started = false;
let tg = null, nw = null, stressSyms = "";
export const isPlanningOpen = () => drawerOpen() === ID;
export function togglePlanning(p){ if(isPlanningOpen() && (!p || p === page)) closeDrawer(ID); else openPlanning(p); }
export function openPlanning(p = null){
  page = PAGES.some(x => x[0] === p) ? p : prefs().page;
  if(isPlanningOpen()){ selectPage(page); return; }
  if(page !== prefs().page) save({ page });
  showChartView();
  if(sidebarMode() === "overlay") setSidebarOpen(false, { save: false });
  api = openDrawer({ id: ID, title: "Plan", mount, onClose: () => { api = null; dom = null; builtFor = ""; tg = nw = null; quoteSymbolsChanged({ ask: false }); } });
  quoteSymbolsChanged();
  paint();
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
function selectPage(id){ page = id; builtFor = ""; save({ page: id }); paint(); }
function paintSoon(){
  if(!api || frame) return;
  frame = requestAnimationFrame(() => { frame = 0; paint(); });
}
function rebuild(){ builtFor = ""; paint(); }
/** New quotes: the figures of the page shown (the stress tests again only when the holdings with a price changed). */
function tickSoon(){
  if(!api || tickFrame) return;
  tickFrame = requestAnimationFrame(() => {
    tickFrame = 0;
    if(!api || !dom) return;
    if(page === "targets") refreshTargets();
    else if(page === "worth") refreshWorth(false);
    else if((portfolioPlan()?.rows || []).filter(r => r.value != null).map(r => r.sym).join() !== stressSyms) paint();
  });
}
function paint(){
  if(!api || !dom) return;
  const same = builtFor === page;
  for(const [id, b] of dom.tabs) b.setAttribute("aria-pressed", String(id === page));
  const label = PAGES.find(p => p[0] === page)[1];
  api.setTitle(`Plan · ${label}`);
  dom.host.setAttribute("aria-label", label);
  const top = dom.host.scrollTop;
  builtFor = page;
  if(page !== "targets") tg = null;
  if(page !== "worth") nw = null;
  ({ targets: paintTargets, stress: paintStress, worth: paintWorth })[page](same);
  dom.host.scrollTop = same ? top : 0;
}
const show = (...nodes) => { dom.host.textContent = ""; dom.host.append(...nodes); };
const tools = (...nodes) => { dom.tools.textContent = ""; dom.tools.append(...nodes); };

/* ---------------- targets ---------------- */
let addMoney = 0, draft = {};
const quotes = new Map();
/** A target not held: its quote, asked once (again a minute after a failure); the page is refreshed when it lands. */
function quoteFor(sym){
  let e = quotes.get(sym);
  if(!e){ e = { price: null, none: false, busy: false, tried: -Infinity }; quotes.set(sym, e); }
  if(!e.busy && e.price == null && !e.none && Date.now() - e.tried > RETRY_MS){
    e.busy = true; e.tried = Date.now();
    fetchQuote([sym], { channel: "plan-q:" + sym }).then(r => {
      const q = r?.data?.quoteResponse?.result?.[0];
      if(q && fin(q.regularMarketPrice)) e.price = q.regularMarketPrice; else e.none = true;
    }, err => { if(isAbortError(err)) e.tried = -Infinity; }).finally(() => { e.busy = false; tickSoon(); });
  }
  return e;
}
function paintTargets(same){
  const pf = portfolioPlan();
  if(!pf){ tg = null; tools(); return show(note(NO_PORTFOLIO)); }
  if(same && tg) return refreshTargets();
  const p = prefs(), held = new Set(pf.rows.map(r => r.sym));
  draft = { ...p.targets };
  // the tools: new money, buying only, the targets from the weights now, none
  const ml = el("label", "rs-in pl-money"), mi = el("input", "scr-field num");
  mi.inputMode = "decimal"; mi.placeholder = "0"; mi.value = addMoney ? amount(addMoney) : ""; mi.dataset.f = "add";
  ml.append(el("span", null, "New money"), mi);
  setTip(ml, "Money you put in now: the trades spend it too. 250,000, 40k and 1.2m are read.");
  mi.addEventListener("input", () => {
    const v = mi.value.trim() === "" ? 0 : parseAmount(mi.value), ok = v != null && v >= 0;
    mi.setAttribute("aria-invalid", String(!ok));
    if(ok){ addMoney = v; refreshTargets(); }
  });
  const only = check("Buy only", p.buyOnly, on => { save({ buyOnly: on }); refreshTargets(); }, "Sell nothing: the cash and the new money go to what is below its target");
  const now = btn("btn", "Current weights", () => {
    const f = portfolioPlan(); if(!f) return;
    save({ targets: { ...draft, ...currentWeights(f.rows, f.cash) } }); rebuild();
  }, "Set each holding's target to its weight now");
  const none = btn("btn", "Clear", () => { save({ targets: {} }); rebuild(); }, "Remove every target");
  none.disabled = !Object.keys(draft).length;
  tools(ml, only.label, now, none);
  // a row for each holding, then each target not held
  const { t, tbody } = table("Target weights and the trades that reach them", ["Symbol", "Value", "Weight", "Target", "Trade", "Shares", "After"]);
  const cells = new Map();
  for(const sym of [...held, ...Object.keys(draft).filter(s => !held.has(s))]){
    const tr = el("tr"), th = rowHead(sym), td = el("td", "num"), inp = el("input", "scr-field num pl-in");
    inp.inputMode = "decimal"; inp.placeholder = DASH; inp.value = sym in draft ? String(draft[sym]) : ""; inp.dataset.f = "t:" + sym;
    inp.setAttribute("aria-label", `${sym}'s target, percent`);
    inp.addEventListener("input", () => {
      const v = parsePercent(inp.value);
      inp.setAttribute("aria-invalid", String(v === undefined));
      if(v === undefined) return;
      if(v == null) delete draft[sym]; else draft[sym] = v;
      none.disabled = !Object.keys(draft).length;
      refreshTargets();
    });
    inp.addEventListener("change", () => {
      if(parsePercent(inp.value) === undefined){ inp.value = sym in draft ? String(draft[sym]) : ""; inp.removeAttribute("aria-invalid"); }
      save({ targets: { ...draft } });
    });
    td.append(inp, el("i", "pl-unit", "%"));
    if(!held.has(sym)) th.append(" ", btn("rs-x", "✕", () => { delete draft[sym]; save({ targets: { ...draft } }); rebuild(); findF("new-sym")?.focus(); }, `Remove ${sym}'s target`));
    const c = { value: cell(""), weight: cell(""), trade: cell(""), shares: cell(""), after: cell("") };
    tr.append(th, c.value, c.weight, td, c.trade, c.shares, c.after);
    tbody.append(tr); cells.set(sym, c);
  }
  // a target for a symbol not held
  const add = el("form", "rs-add pl-add"), as = el("input", "scr-field"), ap = el("input", "scr-field num pl-pct"), go = el("button", "btn", "Add");
  as.placeholder = "Symbol"; as.spellcheck = false; as.autocomplete = "off"; as.dataset.f = "new-sym";
  as.setAttribute("aria-label", "A symbol to give a target");
  ap.placeholder = "%"; ap.inputMode = "decimal"; ap.setAttribute("aria-label", "Its target, percent"); go.type = "submit";
  as.addEventListener("input", () => { const a = as.selectionStart, b = as.selectionEnd; as.value = as.value.toUpperCase(); as.setSelectionRange?.(a, b); as.removeAttribute("aria-invalid"); });
  ap.addEventListener("input", () => ap.removeAttribute("aria-invalid"));
  add.addEventListener("submit", ev => {
    ev.preventDefault();
    const s = K(as.value), v = parsePercent(ap.value);
    if(!SYM_RE.test(s)){ as.setAttribute("aria-invalid", "true"); as.focus(); return; }
    if(v === undefined){ ap.setAttribute("aria-invalid", "true"); ap.focus(); return; }
    save({ targets: { ...draft, [s]: v ?? 0 } }); rebuild();
    findF("t:" + s)?.focus();
  });
  add.append(as, ap, go);
  const foot = el("p", "rs-note pl-foot");
  tg = { cells, foot };
  show(t, add, foot, note("A holding without a target is left alone. The trades are at the last price."));
  refreshTargets();
}
function refreshTargets(){
  const pf = portfolioPlan();
  if(!tg || !pf) return;
  const prices = {}, asked = {};
  for(const s of Object.keys(draft)) if(!pf.rows.some(r => r.sym === s)){ const q = asked[s] = quoteFor(s); if(fin(q.price)) prices[s] = q.price; }
  const opt = { add: addMoney, buyOnly: prefs().buyOnly, prices }, r = rebalance(pf.rows, pf.cash, draft, opt);
  for(const x of r.rows){
    const c = tg.cells.get(x.sym); if(!c) continue;
    const q = asked[x.sym], idle = x.target == null || x.value == null, still = idle || Math.abs(x.trade) < 0.005;
    setCell(c.value, x.value == null ? "No price" : usd(x.value), x.value == null ? "na" : "");
    setCell(c.weight, pct(x.weight), x.weight == null ? "na" : "");
    setCell(c.trade, idle ? DASH : still ? "None" : `${x.trade > 0 ? "Buy" : "Sell"} ${usd(Math.abs(x.trade))}`, still ? "na" : "");
    setCell(c.shares, still ? DASH : x.shares != null ? fmtNum(Math.abs(x.shares), Math.abs(x.shares) < 10 ? 3 : 2) : q?.none ? "No quote" : "…",
            still || x.shares == null ? "na" : "");
    setCell(c.after, idle ? DASH : pct(x.after), idle ? "na" : "");
  }
  const holdings = pf.rows.reduce((s, x) => s + (x.value ?? 0), 0), sum = Math.round(r.sum * 100) / 100, two = v => Math.round(v * 100) / 100;
  const out = [`Total ${usd(r.total)}: holdings ${usd(holdings)}, cash ${usd(pf.cash)}${addMoney ? `, new money ${usd(addMoney)}` : ""}.`];
  if(!Object.keys(draft).length) out.push("Type a target for each holding to see its trade.");
  else {
    out.push(sum > 100 ? `The targets add up to ${sum}%, ${two(sum - 100)}% more than there is.`
           : `The targets add up to ${sum}%${sum < 100 && !opt.buyOnly ? `; the other ${two(100 - sum)}% stays in cash` : ""}.`);
    out.push(`Cash after the trades: ${usd(r.cashAfter)}.`);
    if(opt.buyOnly){
      const need = rebalance(pf.rows, pf.cash, draft, { ...opt, buyOnly: false }).rows.reduce((s, x) => s + Math.max(0, x.trade), 0), have = Math.max(0, pf.cash + addMoney);
      if(need > have + 0.005) out.push(`Buying only, the ${usd(have)} there is buys ${Math.round(have / need * 100)}% of each shortfall.`);
    }
  }
  const unpriced = pf.rows.filter(x => x.value == null).map(x => x.sym);
  if(unpriced.length) out.push(`No price yet for ${unpriced.join(", ")}: not in the total.`);
  tg.foot.textContent = out.join(" ");
}

/* ---------------- stress tests ---------------- */
let pick = null;
/** The daily histories of `syms`, two at a time, each on a channel of its own; each answer repaints (onDailyHistory). */
function askHistories(syms){
  let busy = syms.filter(s => dailyHistory(s)?.inflight).length;
  for(const s of syms){
    if(busy >= AT_ONCE) break;
    const h = dailyHistory(s);
    if(h && (h.inflight || h.bars)) continue;
    ensureDailyHistory(s, "plan:" + s);
    if(dailyHistory(s)?.inflight) busy++;
  }
}
/** A history answered: its bars, or a failure (asked again a minute later by performance.js's own rule). */
const settled = s => { const h = dailyHistory(s); return !!h && !h.inflight && (!!h.bars || (!!h.last && h.last !== "ok")); };
function paintStress(){
  tools();
  const pf = portfolioPlan();
  if(!pf) return show(note(NO_PORTFOLIO));
  const priced = pf.rows.filter(r => r.value != null), unpriced = pf.rows.filter(r => r.value == null).map(r => r.sym);
  stressSyms = priced.map(r => r.sym).join();
  if(!priced.length) return show(note(pf.rows.length ? "Waiting for the holdings' prices…" : "Nothing is held now: there is nothing to test."));
  const syms = [...priced.map(r => r.sym), SPX, TNX];
  askHistories(syms);
  const ready = syms.filter(settled).length;
  if(ready < syms.length) return show(note(`Reading the price histories: ${ready} of ${syms.length}…`));
  const hist = Object.fromEntries(syms.map(s => [s, dailyHistory(s)?.bars || null]));
  const tests = stressTests(pf.rows, pf.cash, hist, hist[SPX], hist[TNX]);
  if(!tests.some(x => x.id === pick)) pick = [...tests].filter(x => x.change != null).sort((a, b) => a.change - b.change)[0]?.id ?? tests[0].id;
  const { t, tbody } = table("The portfolio in each test", ["Test", "When", "S&P 500", "Portfolio", "Change"]);
  for(const x of tests){
    const c = CRISES.find(k => k.id === x.id), th = rowHead(""), tr = el("tr");
    const b = btn("pl-pick", x.label, () => { pick = x.id; paint(); dom?.host.querySelector('.pl-pick[aria-pressed="true"]')?.focus(); });
    b.setAttribute("aria-pressed", String(x.id === pick)); th.append(b);
    tr.append(th, cell(c ? `${longDay(c.from)} – ${longDay(c.to)}` : "From today", "rs-form"), cell(c ? signedPct(c.spx) : DASH, c ? "down" : "na"),
              cell(x.pct == null ? DASH : signedPct(x.pct), tone(x.pct)), cell(x.change == null ? DASH : usd(x.change, true), tone(x.change)));
    tbody.append(tr);
  }
  const sel = tests.find(x => x.id === pick), crisis = CRISES.some(k => k.id === sel.id);
  const { t: t2, tbody: b2 } = table(`${sel.label}: each holding`, ["Holding", "Value", "Move", "Change"]);
  for(const r of sel.rows){
    const mv = cell(signedPct(r.pct), tone(r.pct), r.est ? (crisis ? "Estimated from its beta to the S&P 500: it did not trade then" : "Estimated from its weekly moves with the 10-year yield") : "");
    if(r.est) mv.append(el("small", null, "est."));
    const tr = el("tr"); tr.append(rowHead(r.sym), cell(usd(priced.find(p => p.sym === r.sym).value)), mv, cell(usd(r.change, true), tone(r.change)));
    b2.append(tr);
  }
  const nodes = [t, el("h3", null, sel.label), t2];
  if(sel.missing.length) nodes.push(note(`Not in this test, their histories being too short: ${sel.missing.join(", ")}.`));
  if(unpriced.length) nodes.push(note(`No price yet for ${unpriced.join(", ")}: not in the tests.`));
  nodes.push(note("A fall: each holding's own move from the market's top to its bottom. One that did not trade then (est.) moves by its beta to "
    + "the S&P 500, from five years of weekly moves, times the index's fall. Rates up: each holding's move per point of the 10-year Treasury "
    + "yield, from five years of weekly moves, times the rise (est.). Cash does not move."));
  show(...nodes);
}

/* ---------------- net worth ---------------- */
const SVG = "http://www.w3.org/2000/svg";
function paintWorth(same){
  if(same && nw) return refreshWorth(false);
  tools();
  const head = el("div", "rs-fair"), parts = el("div"), line = el("div"), items = el("div", "pl-items"), sum = el("div", "pl-sum"), wrap = el("div", "pl-worth");
  sum.append(head, parts, line); wrap.append(sum, items);
  nw = { head, parts, line, items, shown: "" };
  show(wrap);
  buildItems(); refreshWorth(true);
}
function typeSelect(cur, label){
  const s = el("select", "scr-field"); s.setAttribute("aria-label", label);
  for(const side of [1, -1]){
    const g = el("optgroup"); g.label = side > 0 ? "Assets" : "Debts";
    for(const x of WORTH_TYPES.filter(t => t.side === side)){ const o = el("option", null, x.label); o.value = x.id; g.append(o); }
    s.append(g);
  }
  s.value = cur;
  return s;
}
const newItemId = () => "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function buildItems(){
  const host = nw.items, list = prefs().items, td = (node, cls = "") => { const c = el("td", cls); c.append(node); return c; };
  host.textContent = "";
  host.append(el("h3", null, "What you own and owe"));
  if(list.length){
    const { t, tbody } = table("What you own and owe", ["Name", "Type", "Value", ""]);
    for(const th of [...t.querySelectorAll("thead th")].slice(0, 2)) th.classList.add("pl-left");
    for(const x of list){
      const what = x.name || worthType(x.type).label, name = el("input", "scr-field pl-name"), type = typeSelect(x.type, `${what}: type`), val = el("input", "scr-field num pl-val");
      name.value = x.name; name.placeholder = worthType(x.type).label; name.maxLength = 60; name.dataset.f = "n:" + x.id; name.setAttribute("aria-label", `${what}: name`);
      val.value = amount(x.value); val.inputMode = "decimal"; val.dataset.f = "v:" + x.id; val.setAttribute("aria-label", `${what}: value`);
      name.addEventListener("change", () => updateItem(x.id, { name: name.value.trim() }));
      type.addEventListener("change", () => { updateItem(x.id, { type: type.value }); name.placeholder = worthType(type.value).label; });
      val.addEventListener("input", () => { const v = parseAmount(val.value); val.setAttribute("aria-invalid", String(v == null || v < 0)); });
      val.addEventListener("change", () => {
        const v = parseAmount(val.value), ok = v != null && v >= 0;
        if(ok) updateItem(x.id, { value: v });
        val.value = amount(ok ? v : prefs().items.find(i => i.id === x.id)?.value ?? 0); val.removeAttribute("aria-invalid");
      });
      const tr = el("tr");
      tr.append(td(name, "pl-left"), td(type, "pl-left"), td(val, "num"), td(btn("rs-x", "✕", () => removeItem(x.id), `Remove ${what}`)));
      tbody.append(tr);
    }
    host.append(t);
  }
  const form = el("form", "rs-add pl-additem"), name = el("input", "scr-field pl-name"), type = typeSelect("cash", "Type of the new one"), val = el("input", "scr-field num pl-val"), go = el("button", "btn", "Add");
  name.placeholder = "Name"; name.maxLength = 60; name.dataset.f = "new-name"; name.setAttribute("aria-label", "Name of the new one");
  val.placeholder = "Value"; val.inputMode = "decimal"; val.setAttribute("aria-label", "Value of the new one"); go.type = "submit";
  val.addEventListener("input", () => val.removeAttribute("aria-invalid"));
  form.addEventListener("submit", ev => {
    ev.preventDefault();
    const v = parseAmount(val.value);
    if(v == null || v < 0){ val.setAttribute("aria-invalid", "true"); val.focus(); return; }
    save({ items: [...prefs().items, { id: newItemId(), name: name.value.trim().slice(0, 60), type: type.value, value: v }] });
    buildItems(); refreshWorth(true);
    findF("new-name")?.focus();
  });
  form.append(name, type, val, go);
  host.append(form, note("A debt is what is owed. 250,000, 40k and 1.2m are read."));
}
function updateItem(id, patch){ save({ items: prefs().items.map(x => x.id === id ? { ...x, ...patch } : x) }); refreshWorth(true); }
function removeItem(id){ save({ items: prefs().items.filter(x => x.id !== id) }); buildItems(); refreshWorth(true); findF("new-name")?.focus(); }
/** The figures; `record`: today's figure goes into the daily record (also when today has none yet), while every holding is priced. */
function refreshWorth(record){
  if(!nw) return;
  const pf = portfolioPlan(), w = netWorth(pf ? pf.value : null, prefs().items), d = getDoc();
  const log = Array.isArray(d?.netWorth) ? d.netWorth : [], day = today();
  if(d && w.parts.length && !pf?.unpriced && (record || !log.some(x => Array.isArray(x) && x[0] === day))){
    const next = recordWorth(d.netWorth, day, w.net);
    if(next !== d.netWorth){ d.netWorth = next; commit(); }
  }
  const key = JSON.stringify([w, pf?.unpriced ?? 0, d?.netWorth?.length ?? 0, (d?.netWorth || []).at?.(-1)]);
  if(key === nw.shown) return;
  nw.shown = key;
  nw.head.textContent = "";
  nw.head.append(el("b", "num", usd(w.net)), el("span", null, w.parts.length ? `net worth: ${usd(w.assets)} of assets less ${usd(w.debts)} of debts.`
    : "net worth. Add what you own and owe; the portfolio counts once it has trades."));
  nw.parts.textContent = "";
  if(w.parts.length){
    const { t, tbody } = table("Net worth by part", ["Part", "Value", "Share"]);
    for(const side of [1, -1]){
      const list = w.parts.filter(x => x.side === side), all = side > 0 ? w.assets : w.debts;
      if(!list.length) continue;
      tbody.append(groupRow(side > 0 ? "Assets" : "Debts", 3));
      for(const x of list){ const tr = el("tr"); tr.append(rowHead(x.label), cell(usd(side * x.value)), cell(pct(all > 0 ? x.value / all * 100 : null))); tbody.append(tr); }
    }
    nw.parts.append(t);
  }
  if(pf?.unpriced) nw.parts.append(note(`No price yet for ${pf.unpriced} holding${pf.unpriced === 1 ? "" : "s"}: not in the portfolio's figure.`));
  paintLine(d?.netWorth);
}
function paintLine(log){
  const host = nw.line, p = worthPath(log, 560, 120);
  host.textContent = "";
  host.append(el("h3", null, "By day"));
  if(!p){ host.append(note("One figure a day is kept while every holding has a price; the line starts on the second day.")); return; }
  const svg = document.createElementNS(SVG, "svg"), path = document.createElementNS(SVG, "path"), whole = v => usd(v, false, 0);
  svg.setAttribute("viewBox", "0 0 560 120"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("class", "pl-line"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Net worth from ${whole(p.first[1])} on ${longDay(p.first[0])} to ${whole(p.last[1])} on ${longDay(p.last[0])}`);
  path.setAttribute("d", p.d); svg.append(path);
  host.append(svg, el("p", "rs-note", `${longDay(p.first[0])}: ${whole(p.first[1])} · ${longDay(p.last[0])}: ${whole(p.last[1])} `
    + `(${usd(p.last[1] - p.first[1], true, 0)}) · low ${whole(p.min)} · high ${whole(p.max)}`));
}

/* ---------------- start ---------------- */
export function initPlanning(){
  if(started) return;
  started = true;
  setPlanOpener(() => togglePlanning());
  addQuoteSymbols("planning", () => isPlanningOpen() ? heldSymbols() : []);
  onQuotes(() => { if(isPlanningOpen()) tickSoon(); }, "planning");
  onPortfolioChange(() => { if(isPlanningOpen()){ builtFor = ""; paintSoon(); } }, "planning");
  onDailyHistory(() => { if(isPlanningOpen() && page === "stress") paintSoon(); }, "planning");
  onRemoteChange(() => { if(isPlanningOpen() && !dom?.host.contains(document.activeElement)){ builtFor = ""; paintSoon(); } });
}
