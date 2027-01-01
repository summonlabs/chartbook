/* ---------------- the research drawer's Screener page (local) ----------------
   The US market by fundamentals (server/sec.py /api/screen). The filters and the sort are saved by js/research.js;
   the server sorts, so the order covers every match, not only the rows loaded. */
import { toast } from "./dom.js";
import { fetchScreen, isAbortError } from "./api.js";
import { setSymbol } from "./loader.js";
import { addToWatch } from "./watchlist.js";
import { fmtBig, fmtPct, fmtNum, fmtPrice, fmtInt, DASH } from "./format.js";
import { el, btn, table, rowHead, cell, note } from "./research-ui.js";
import { SCREEN_FILTERS, SCREEN_SECTORS, SCREEN_PRESETS, filterParam, screenRows } from "./research-model.js";

export const SCREEN_DEFAULT = SCREEN_PRESETS[1].filters;
const fin = v => typeof v === "number" && Number.isFinite(v), pct = (v, o = {}) => fmtPct(v, { ratio: false, ...o });
/** [the sort's field (null: none), label, the row's key, format, up / down colours?] */
const COLS = [["mcap", "Market value", "marketCap", fmtBig], ["price", "Price", "regularMarketPrice", v => fmtPrice(v)], [null, "Day", "regularMarketChangePercent", v => pct(v, { sign: true }), true],
  ["pe", "P/E", "trailingPE", v => fmtNum(v, 1)], [null, "Forward P/E", "forwardPE", v => fmtNum(v, 1)], ["pb", "P/B", "priceToBook", v => fmtNum(v, 1)],
  ["yield", "Yield", "dividendYield", v => pct(v)], ["y1", "52 weeks", "fiftyTwoWeekChangePercent", v => pct(v, { sign: true, digits: 0 }), true]];

let run = { key: null, rows: [], total: null, busy: false, error: null }, gen = 0, results = null;
async function ask(ctx, more = false){
  const s = ctx.get(), f = filterParam(s.filters), mine = ++gen;
  if(!more) run = { key: JSON.stringify(s), rows: [], total: null, busy: true, error: null }; else run.busy = true;
  ctx.repaint();
  try{
    const r = await fetchScreen({ f, sector: s.sector, sort: s.sort, dir: s.dir, offset: run.rows.length }, { channel: "screen", timeout: 30000 });
    if(mine !== gen) return;
    const seen = new Set(run.rows.map(x => x.symbol));
    run.rows.push(...r.data.rows.filter(x => !seen.has(x.symbol))); run.total = r.data.total; run.error = null;
  }catch(e){ if(mine !== gen) return; if(!isAbortError(e)) run.error = e; }
  run.busy = false; ctx.repaint();
}
const option = (text, value, on = false) => { const o = el("option", null, text); o.value = value; o.selected = on; return o; };
const select = (label, options, pick) => { const s = el("select", "scr-field"); s.setAttribute("aria-label", label); s.append(...options); s.addEventListener("change", () => pick(s.value)); return s; };

/** `ctx`: {show, tools, kept (the controls are on the page already), get() -> the saved screen, set(patch), repaint, compare(sym)}. */
export function paintScreener(ctx){
  const s = ctx.get(), change = patch => { ctx.set(patch); build(ctx, change); ask(ctx); };
  if(!ctx.kept || !results) build(ctx, change);
  if(run.key !== JSON.stringify(s) && !run.busy) ask(ctx);
  paintResults(ctx, s, change);
}
function build(ctx, change){
  const s = ctx.get(), now = JSON.stringify(s.filters);
  const add = select("Add a filter", [option("Add a filter", "")], id => { if(id && ctx.get().filters.length < 16) change({ filters: [...ctx.get().filters, [id, "gt", 0]] }); });
  for(const g of new Set(SCREEN_FILTERS.map(x => x.group))){
    const og = el("optgroup"); og.label = g; og.append(...SCREEN_FILTERS.filter(x => x.group === g).map(x => option(x.label, x.id))); add.append(og);
  }
  ctx.tools(select("Ready-made screens", [option("Ready-made screens", ""), ...SCREEN_PRESETS.map(p => option(p.label, p.id, JSON.stringify(p.filters) === now))],
                   id => { const p = SCREEN_PRESETS.find(x => x.id === id); if(p) change({ filters: p.filters }); }),
            select("Sector", [option("All sectors", ""), ...SCREEN_SECTORS.map(x => option(x, x, x === s.sector))], v => change({ sector: v })), add);
  const chips = el("div", "rs-filters");
  s.filters.forEach(([id, op, v], n) => {
    const x = SCREEN_FILTERS.find(q => q.id === id), c = el("div", "rs-filter"), i = el("input", "scr-field num");
    const edit = () => { const t = parseFloat(i.value.replace(",", ".")); if(!fin(t)){ i.value = String(v); return; } change({ filters: ctx.get().filters.map((f, k) => k === n ? [id, o.value, t] : f) }); };
    const o = select(`${x.label}: above or below`, [option("above", "gt", op === "gt"), option("below", "lt", op === "lt")], edit);
    i.value = String(v); i.inputMode = "decimal"; i.setAttribute("aria-label", x.label); i.addEventListener("change", edit);
    const del = btn("rs-x", "✕", () => change({ filters: ctx.get().filters.filter((f, k) => k !== n) })); del.setAttribute("aria-label", `Remove the filter ${x.label}`);
    c.append(el("span", null, x.label), o, i, el("i", null, x.unit === "$B" ? "$ billion" : x.unit), del); chips.append(c);
  });
  results = el("div", "rs-results");
  ctx.show(chips, results);
}
function paintResults(ctx, s, change){
  results.textContent = "";
  if(run.error && !run.rows.length){ results.append(note(`The screener did not answer (${run.error.detail || run.error.message}).`), btn("btn rs-moreb", "Try again", () => ask(ctx))); return; }
  if(run.total == null){ results.append(note("Searching the US market…")); return; }
  const at = COLS.findIndex(c => c[0] === s.sort), { rows, left } = screenRows(run.rows, s.filters, at >= 0 ? COLS[at][2] : null, s.dir), total = run.total - left;
  results.append(note(`${fmtInt(total)} ${total === 1 ? "company matches" : "companies match"}.`));
  if(!run.rows.length) return;
  const { t, tbody } = table("Companies that match", ["Symbol", ...COLS.map(([id, label]) => id ? btn("wt-sort", label, () => change({ sort: id, dir: s.sort === id && s.dir === "desc" ? "asc" : "desc" })) : label), ""]);
  if(at >= 0) t.querySelectorAll("thead th")[at + 1].setAttribute("aria-sort", s.dir === "asc" ? "ascending" : "descending");
  for(const r of rows){
    const tr = el("tr"), th = rowHead("", "wt-symc"), td = el("td");
    th.append(btn("wt-open", r.symbol, () => setSymbol(r.symbol)), el("span", "wt-name", r.shortName || r.longName || ""));
    tr.append(th, ...COLS.map(([, , key, fmt, tone]) => { const v = r[key]; return cell(fin(v) ? fmt(v) : DASH, !fin(v) ? "na" : tone ? v >= 0 ? "up" : "down" : ""); }));
    const w = btn("rs-mini", "Watch", () => toast(addToWatch(r.symbol) ? `${r.symbol} added to the watchlist` : `${r.symbol} is in the watchlist already`));
    const c = btn("rs-mini", "Compare", () => { if(ctx.compare(r.symbol)) toast(`${r.symbol} added to the comparison`); });
    w.setAttribute("aria-label", `Add ${r.symbol} to the watchlist`); c.setAttribute("aria-label", `Add ${r.symbol} to the comparison`);
    td.append(w, c); tr.append(td); tbody.append(tr);
  }
  results.append(t);
  if(run.rows.length < run.total){ const b = btn("btn rs-moreb", run.busy ? "Loading…" : "Show 100 more", () => ask(ctx, true)); b.disabled = run.busy; results.append(b); }
}
