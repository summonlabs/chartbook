/* ---------------- company research: statements, ratios, comparison, fair value, filings (local) ----------------
   Pure (no requests; the DOM only in keepFocus). Reads the server's /api/company answer (server/sec.py): {name, currency,
   annual: [{end, revenue, netinc, ...}], quarterly: [...]}, oldest first, amounts in the filing's own
   currency and per-share figures adjusted for later splits. js/research.js shows what these return.
   A figure the company does not file is null everywhere, never 0. */
const fin = v => typeof v === "number" && Number.isFinite(v);
const num = v => fin(v) ? v : null;
const div = (a, b) => fin(a) && fin(b) && b !== 0 ? a / b : null;
/** a / b only while b is above zero (a multiple of a loss, a return on negative equity mean nothing). */
const over = (a, b) => fin(b) && b > 0 ? div(a, b) : null;

/* ---------------- statements ---------------- */
/** The lines of each statement: [id, label, kind]. kind: money | share (per share) | count | pct, times (worked out). */
export const STATEMENTS = [
  { id: "income", label: "Income statement", rows: [
    ["revenue", "Revenue", "money"], ["cogs", "Cost of revenue", "money"], ["gross", "Gross profit", "money"], ["rnd", "Research and development", "money"],
    ["sga", "Selling, general and administrative", "money"], ["opinc", "Operating income", "money"], ["interest", "Interest expense", "money"],
    ["pretax", "Income before tax", "money"], ["tax", "Income tax", "money"], ["netinc", "Net income", "money"],
    ["eps", "Diluted earnings per share", "share"], ["dps", "Dividends per share", "share"], ["shares", "Diluted shares", "count"],
    ["grossm", "Gross margin", "pct"], ["opm", "Operating margin", "pct"], ["netm", "Net margin", "pct"]] },
  { id: "balance", label: "Balance sheet", rows: [
    ["cash", "Cash and equivalents", "money"], ["stinv", "Short-term investments", "money"], ["receivables", "Receivables", "money"], ["inventory", "Inventory", "money"],
    ["curassets", "Current assets", "money"], ["ppe", "Property, plant and equipment", "money"], ["goodwill", "Goodwill", "money"],
    ["intangibles", "Other intangible assets", "money"], ["assets", "Total assets", "money"], ["payables", "Accounts payable", "money"],
    ["stdebt", "Debt due within a year", "money"], ["curliab", "Current liabilities", "money"], ["ltdebt", "Long-term debt", "money"],
    ["liabilities", "Total liabilities", "money"], ["retained", "Retained earnings", "money"], ["equity", "Shareholders' equity", "money"],
    ["debt", "Total debt", "money"], ["current", "Current ratio", "times"], ["de", "Debt to equity", "pct"]] },
  { id: "cash", label: "Cash flow", rows: [
    ["cfo", "Cash from operations", "money"], ["da", "Depreciation and amortization", "money"], ["sbc", "Stock-based pay", "money"],
    ["capex", "Capital spending", "money"], ["fcf", "Free cash flow", "money"], ["acquisitions", "Acquisitions", "money"], ["cfi", "Cash from investing", "money"],
    ["divpaid", "Dividends paid", "money"], ["buybacks", "Share buybacks", "money"], ["debtissued", "Debt raised", "money"], ["debtrepaid", "Debt repaid", "money"],
    ["cff", "Cash from financing", "money"], ["fcfm", "Free cash flow margin", "pct"]] },
];
const FLOWS = ["revenue", "cogs", "gross", "rnd", "sga", "opinc", "interest", "pretax", "tax", "netinc", "eps", "dps", "cfo", "da", "sbc", "capex", "fcf",
               "acquisitions", "cfi", "divpaid", "buybacks", "debtissued", "debtrepaid", "cff"];

/** Are the debt and the cash known? Neither is ever taken as 0 (short-term investments not given: there are none). */
const owes = p => fin(p?.debt) && fin(p?.cash);
/** One period's ratios (fractions; multiples where named so), from the period's own lines. */
export function ratiosOf(p){
  if(!p) return {};
  const invested = fin(p.equity) && owes(p) ? p.equity + p.debt - p.cash - (p.stinv ?? 0) : null;
  const rate = over(p.tax, p.pretax), kept = rate == null ? 0.79 : 1 - Math.min(0.5, Math.max(0, rate));
  return { grossm: over(p.gross, p.revenue), opm: over(p.opinc, p.revenue), netm: over(p.netinc, p.revenue), fcfm: over(p.fcf, p.revenue),
           roe: over(p.netinc, p.equity), roa: over(p.netinc, p.assets), roic: fin(p.opinc) ? over(p.opinc * kept, invested) : null,
           current: over(p.curassets, p.curliab), de: over(p.debt, p.equity), cover: over(p.opinc, p.interest) };
}
const dayMs = d => Date.parse(d + "T00:00:00Z");
const daysBetween = (a, b) => (dayMs(b) - dayMs(a)) / 86400000;
/** The change from the same period a year earlier (a fraction), or null (none filed, or from zero or a loss). */
export function yoyOf(list, i, id){
  const p = list[i]; if(!p || !fin(p[id])) return null;
  for(let k = i - 1; k >= 0; k--){
    const days = daysBetween(list[k].end, p.end);
    if(days > 400) return null;
    if(days >= 345) return fin(list[k][id]) && list[k][id] > 0 ? p[id] / list[k][id] - 1 : null;
  }
  return null;
}
/** `p` with the last total debt filed before it when it gives none (a 10-Q that leaves it out), at most 400 days old; `debtEnd`:
    that day. Without one the debt stays unknown. */
function withDebt(company, p){
  if(!p || fin(p.debt)) return p;
  let best = null;
  for(const x of [...(company?.annual || []), ...(company?.quarterly || [])])
    if(fin(x.debt) && x.end < p.end && daysBetween(x.end, p.end) <= 400 && (!best || x.end > best.end)) best = x;
  return best ? { ...p, debt: best.debt, debtEnd: best.end } : p;
}
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const periodLabel = end => `${MON[+end.slice(5, 7) - 1]} ${end.slice(0, 4)}`;
/** What a period of latestYear covers: "12 months to Sep 2026", "Year to Dec 2025". */
export const coversText = p => p ? `${p.annual ? "Year" : "12 months"} to ${periodLabel(p.end)}` : "";
/** "debt of Dec 2025" when the period's own is not given (withDebt), else "". */
export const debtWords = p => p?.debtEnd ? `debt of ${periodLabel(p.debtEnd)}` : "";
/** The periods of a table that come from Yahoo (server/sec.py fill_from): "Jun 2026, Sep 2026", or "". */
export const fromYahoo = (company, period) => ((period === "quarterly" ? company?.quarterly : company?.annual) || []).filter(p => p.from === "yahoo").map(p => periodLabel(p.end)).join(", ");
/** A statement as a table: {cols: [{end, label}], rows: [{id, label, kind, cells: [{v, g}]}]}, newest first.
    A line no period has is left out. `period`: "annual" | "quarterly"; `max` columns. */
export function statementTable(company, statementId, period = "annual", max = 20){
  const all = (period === "quarterly" ? company?.quarterly : company?.annual) || [];
  const spec = STATEMENTS.find(s => s.id === statementId) || STATEMENTS[0], idx = [];
  for(let i = all.length - 1; i >= Math.max(0, all.length - max); i--) idx.push(i);
  const rat = all.map(ratiosOf), worked = k => k === "pct" || k === "times";
  const rows = spec.rows.map(([id, label, kind]) => ({ id, label, kind,
    cells: idx.map(i => ({ v: num(worked(kind) ? rat[i][id] : all[i][id]), g: worked(kind) ? null : yoyOf(all, i, id) })) }))
    .filter(r => r.cells.some(c => c.v != null));
  return { cols: idx.map(i => ({ end: all[i].end, label: periodLabel(all[i].end) })), rows };
}

/** The last four quarters added up (balance sheet: the last one's), or the latest year when the quarters are not
    there (a foreign company files years only) or the year is as new. {end, annual: bool, ...lines}, or null. The first
    quarter's end to the last's is 36 to 41 weeks (quarters of 12 to 17); less is one quarter twice, more is one missing. */
export function latestYear(company){
  const a = company?.annual || [], year = a[a.length - 1] || null, qs = company?.quarterly || [], l = qs.slice(-4);
  const span = l.length === 4 ? daysBetween(l[0].end, l[3].end) : 0;
  const whole = span >= 245 && span < 300 && l.every((p, i) => !i || daysBetween(l[i - 1].end, p.end) > 60);
  if(!whole || (year && year.end >= l[3].end)) return year ? { ...year, annual: true } : null;
  const out = { ...l[3], annual: false };
  for(const k of FLOWS){
    const vs = l.map(p => p[k]);
    if(vs.every(fin)) out[k] = vs.reduce((s, v) => s + v, 0); else delete out[k];
  }
  // a line filed only once a year: the year's. One that some quarter has stays out: a ratio is never of two periods
  if(year && daysBetween(year.end, out.end) < 370) for(const k of FLOWS) if(!fin(out[k]) && fin(year[k]) && !qs.some(p => fin(p[k]))) out[k] = year[k];
  return out;
}
/** The yearly growth between the latest year and the one `n` years before it (a fraction), or null. */
export function cagr(company, id, n){
  const a = company?.annual || [], end = a[a.length - 1], start = a[a.length - 1 - n];
  if(!end || !start || !fin(end[id]) || !fin(start[id]) || end[id] <= 0 || start[id] <= 0) return null;
  const years = daysBetween(start.end, end.end) / 365.25;
  return years > n - 0.5 && years < n + 0.5 ? (end[id] / start[id]) ** (1 / years) - 1 : null;
}
export function median(list){
  const v = list.filter(fin).sort((a, b) => a - b), n = v.length;
  return n ? n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2 : null;
}

/* ---------------- price multiples, now and at each year's end ----------------
   Shares are the market's: market cap / price, the whole company in shares of the class on screen (a foreign
   company's ADR, Berkshire's B). An earlier year's are scaled by the company's own diluted share count. `fx`:
   one unit of the filing's currency in the price's currency, today's for every year. */
export const barDay = b => typeof b.time === "string" ? b.time.slice(0, 10) : new Date((b.time ?? b.ts) * 1000).toISOString().slice(0, 10);
/** The last close on or before `day` (bars ascending), at most 10 days earlier, or null. */
export function closeOn(bars, day){
  if(!bars?.length) return null;
  let lo = 0, hi = bars.length - 1, at = -1;
  while(lo <= hi){ const m = (lo + hi) >> 1; if(barDay(bars[m]) <= day){ at = m; lo = m + 1; } else hi = m - 1; }
  return at >= 0 && daysBetween(barDay(bars[at]), day) <= 10 ? num(bars[at].close) : null;
}
/** The multiples of period `p` at a market value `cap` (the price's currency). */
export function multiplesAt(p, cap, fx = 1){
  if(!p || !fin(cap) || cap <= 0 || !fin(fx)) return {};
  const ev = owes(p) ? cap + (p.debt - p.cash - (p.stinv ?? 0)) * fx : null;
  const ebitda = fin(p.opinc) && fin(p.da) ? p.opinc + p.da : null, x = v => fin(v) ? v * fx : null;
  return { pe: over(cap, x(p.netinc)), ps: over(cap, x(p.revenue)), pb: over(cap, x(p.equity)), pfcf: over(cap, x(p.fcf)),
           evebitda: fin(ev) && ev > 0 ? over(ev, x(ebitda)) : null, divy: fin(p.divpaid) ? p.divpaid * fx / cap : null };
}
/** Everything one company's comparison and valuation read. `quote`: {price, marketCap}; `bars` its daily closes.
    -> {company, last, price, cap, shares, fx, now: {ratios, multiples, growth}, past: [{end, ...}]} */
export function companyFigures(company, quote, { bars = null, fx = 1 } = {}){
  const last = withDebt(company, latestYear(company)), price = num(quote?.price), cap = num(quote?.marketCap), annual = company?.annual || [];
  const shares = over(cap, price), ref = num(annual.findLast(p => fin(p.shares))?.shares) ?? num(last?.shares);   // (a year from Yahoo has no count)
  const now = { ...ratiosOf(last), ...multiplesAt(last, cap, fx), revg: cagr(company, "revenue", 1), revg5: cagr(company, "revenue", 5), nig5: cagr(company, "netinc", 5),
                fcfg5: cagr(company, "fcf", 5), payout: over(last?.divpaid, last?.netinc), ndebitda: null, buyback: cagr(company, "shares", 5) };
  if(owes(last) && fin(last.opinc) && fin(last.da)) now.ndebitda = over(last.debt - last.cash - (last.stinv ?? 0), last.opinc + last.da);
  const past = annual.map((year, i) => {
    const p = withDebt(company, year);
    const c = closeOn(bars, p.end), sh = shares == null ? null : shares * (fin(p.shares) && ref > 0 ? p.shares / ref : 1);
    return { end: p.end, ...ratiosOf(p), ...multiplesAt(p, c != null && sh != null ? c * sh : null, fx), revg: yoyOf(annual, i, "revenue") };
  }).slice(-10);
  return { company, last, price, cap, shares, fx, now, past };
}

/* ---------------- comparison ---------------- */
/** The comparison's lines: [id, label, kind, better: 1 higher | -1 lower | 0 neither, own history?]. */
export const COMPARE_ROWS = [
  { id: "val", label: "Valuation", rows: [["pe", "Price / earnings", "x", -1, 1], ["pfcf", "Price / free cash flow", "x", -1, 1], ["ps", "Price / sales", "x", -1, 1],
    ["pb", "Price / book", "x", -1, 1], ["evebitda", "EV / EBITDA", "x", -1, 1], ["divy", "Dividend yield", "pct", 0, 1]] },
  { id: "growth", label: "Growth", rows: [["revg", "Revenue, last year", "pct", 1, 1], ["revg5", "Revenue, 5 years a year", "pct", 1, 0], ["nig5", "Net income, 5 years a year", "pct", 1, 0],
    ["fcfg5", "Free cash flow, 5 years a year", "pct", 1, 0], ["buyback", "Share count, 5 years a year", "pct", -1, 0]] },
  { id: "profit", label: "Profitability", rows: [["grossm", "Gross margin", "pct", 1, 1], ["opm", "Operating margin", "pct", 1, 1], ["netm", "Net margin", "pct", 1, 1],
    ["fcfm", "Free cash flow margin", "pct", 1, 1], ["roe", "Return on equity", "pct", 1, 1], ["roic", "Return on invested capital", "pct", 1, 1]] },
  { id: "debt", label: "Debt and strength", rows: [["de", "Debt to equity", "pct", -1, 1], ["ndebitda", "Net debt / EBITDA", "x", -1, 0], ["cover", "Interest covered", "x", 1, 1],
    ["current", "Current ratio", "x", 1, 1], ["payout", "Earnings paid as dividends", "pct", 0, 0]] },
];
/** The comparison table: figures by symbol ({sym: companyFigures | null}) -> groups of rows of cells
    {v, usual (the median of the company's own last 10 years, from 3 of them), best}. */
export function compareTable(syms, figs){
  return COMPARE_ROWS.map(g => ({ id: g.id, label: g.label, rows: g.rows.map(([id, label, kind, better, hist]) => {
    const cells = syms.map(s => {
      const f = figs[s], past = hist && f ? f.past.map(p => p[id]).filter(fin) : [];
      return { v: num(f?.now[id]), usual: past.length >= 3 ? median(past) : null, best: false };
    });
    const vs = cells.map(c => c.v).filter(fin);
    if(better && vs.length > 1){ const top = better > 0 ? Math.max(...vs) : Math.min(...vs); for(const c of cells) if(c.v === top) c.best = true; }
    return { id, label, kind, cells };
  }) }));
}

/* ---------------- fair value ---------------- */
/** What each assumption may be, and its words. Percent or multiple. */
export const ASSUMPTIONS = {
  growth: { label: "Growth, first 5 years", unit: "%", min: -30, max: 60, tip: "Yearly growth of free cash flow for 5 years. It then slides to the long-run rate over 5 more." },
  discount: { label: "Return you require", unit: "%", min: 4, max: 25, tip: "The discount rate: the yearly return that makes the investment worthwhile to you." },
  terminal: { label: "Long-run growth", unit: "%", min: -5, max: 3.5, tip: "Yearly growth from year 10 on." },
  pe: { label: "Fair price / earnings", unit: "×", min: 1, max: 100, tip: "Starts at the middle of the company's own last 10 years." },
  pfcf: { label: "Fair price / free cash flow", unit: "×", min: 1, max: 100, tip: "Starts at the middle of the company's own last 10 years." },
  divg: { label: "Dividend growth, first 5 years", unit: "%", min: -20, max: 30, tip: "Yearly growth of the dividend for 5 years, then the long-run rate." },
};
const round1 = v => Math.round(v * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** The starting assumptions, from the company's own record (percent; multiples). */
export function defaultAssumptions(f){
  const g = median([f.now.revg5, f.now.fcfg5, f.now.nig5]), a = f.company?.annual || [];
  const per = p => p && fin(p.divpaid) && p.shares > 0 ? p.divpaid / p.shares : null;
  const dg = over(per(a[a.length - 1]), per(a[a.length - 6]));
  const pick = id => { const m = median(f.past.map(p => p[id])); return m == null ? null : round1(clamp(m, 1, 100)); };
  return { growth: round1(clamp((g ?? 0.05) * 100, 0, 15)), discount: 9, terminal: 2.5, pe: pick("pe"), pfcf: pick("pfcf"),
           divg: round1(clamp(((dg == null ? 1.04 : dg ** 0.2) - 1) * 100, 0, 12)) };
}
/** The present value of a yearly cash flow `c0` growing at g for 5 years, sliding to gt over 5 more, then gt for ever. */
export function presentValue(c0, g, r, gt){
  if(!(r > gt)) return null;
  let c = c0, pv = 0;
  for(let y = 1; y <= 10; y++){ c *= 1 + (y <= 5 ? g : g + (gt - g) * (y - 5) / 5); pv += c / (1 + r) ** y; }
  return pv + c * (1 + gt) / (r - gt) / (1 + r) ** 10;
}
/** Fair value per share by each method (the price's currency): {dcf, multiples, dividend}, null where the company has
    no such figure (no free cash flow filed, a loss, no dividend). `a`: assumptions in percent and multiples. */
export function fairValues(f, a){
  const p = f?.last, sh = f?.shares; if(!p || !(sh > 0) || !fin(f.fx)) return { dcf: null, multiples: null, dividend: null };
  const per = v => v * f.fx / sh, net = owes(p) ? p.cash + (p.stinv ?? 0) - p.debt : null, pos = v => fin(v) && v > 0 ? v : null;
  const g = a.growth / 100, r = a.discount / 100, t = a.terminal / 100;
  const pv = p.fcf > 0 ? presentValue(p.fcf, g, r, t) : null;
  const parts = [fin(a.pe) && p.netinc > 0 ? per(p.netinc) * a.pe : null, fin(a.pfcf) && p.fcf > 0 ? per(p.fcf) * a.pfcf : null].filter(fin);
  const dv = p.divpaid > 0 ? presentValue(p.divpaid, a.divg / 100, r, t) : null;
  return { dcf: pv == null || net == null ? null : pos(per(pv + net)), multiples: parts.length ? parts.reduce((s, v) => s + v, 0) / parts.length : null, dividend: dv == null ? null : pos(per(dv)) };
}
export const METHODS = [
  { id: "dcf", label: "Discounted cash flow", tip: "What the company's future free cash flow is worth today, plus its cash and less its debt" },
  { id: "multiples", label: "Past multiples", tip: "The last 12 months' earnings and free cash flow at the fair multiples you set" },
  { id: "dividend", label: "Dividends", tip: "What the future dividends are worth today, without what the company keeps or spends on buybacks" },
];
/** The methods used at first: cash flow and multiples; dividends only when neither has a value. */
export function defaultUse(v){
  const use = ["dcf", "multiples"].filter(k => v[k] != null);
  return use.length ? use : v.dividend != null ? ["dividend"] : [];
}
/** The average of the methods in use that have a value, or null. */
export function blended(v, use){
  const xs = use.map(k => v[k]).filter(fin);
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}
/** The growth (percent) of the first 5 years that makes the cash-flow value equal today's price: what the price
    expects, or null (no free cash flow, or outside -30% to 60%). */
export function impliedGrowth(f, a){
  const at = g => fairValues(f, { ...a, growth: g }).dcf ?? -Infinity;
  let lo = -30, hi = 60;
  if(!fin(f?.price) || !(f.last?.fcf > 0) || at(lo) > f.price || at(hi) < f.price) return null;
  for(let i = 0; i < 40; i++){ const m = (lo + hi) / 2; if(at(m) < f.price) lo = m; else hi = m; }
  return round1((lo + hi) / 2);
}
/** The cash-flow value for growth (columns) x required return (rows) around the assumptions. */
export function sensitivity(f, a){
  const gs = [-4, -2, 0, 2, 4].map(d => round1(a.growth + d)), rs = [-2, -1, 0, 1, 2].map(d => round1(a.discount + d));
  return { growth: gs, rows: rs.map(r => ({ discount: r, cells: gs.map(g => fairValues(f, { ...a, growth: g, discount: r }).dcf) })) };
}
/** A typed assumption -> its number within bounds, or null. */
export function cleanAssumption(id, text){
  const s = ASSUMPTIONS[id], v = parseFloat(String(text).replace(",", ".").replace(/[%×x\s]/g, ""));
  return s && fin(v) ? clamp(v, s.min, s.max) : null;
}
const own = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null;
/** The chart's fair-value line of `sym` from the saved valuations ({SYM: {value, line}}), or null. */
export function fairLine(saved, sym){
  const v = own(saved, sym);
  return v && v.line === true && fin(v.value) && v.value > 0 ? { key: "fair", price: v.value, title: "Fair value", group: "fair", fit: true } : null;
}

/* ---------------- filings ---------------- */
const FORM_WORDS = [[/^10-K|^20-F|^40-F/, "Annual report"], [/^10-Q/, "Quarterly report"], [/^8-K/, "News report"], [/^6-K/, "Foreign company report"], [/^(3|4|5)(\/A)?$/, "Insider trade"],
  [/^144/, "Planned insider sale"], [/^SC(HEDULE)? 13D/, "Stake above 5%, active"], [/^SC(HEDULE)? 13G/, "Stake above 5%, passive"], [/14A$/, "Shareholder vote"],
  [/^S-|^F-|^424|^FWP|^POS/, "Share or bond offering"], [/^11-K/, "Employee savings plan"], [/^SD/, "Supply chain report"]];
export const formWords = form => FORM_WORDS.find(([re]) => re.test(form))?.[1] || "";
const ITEMS_8K = { "1.01": "New material agreement", "1.02": "Agreement ended", "1.03": "Bankruptcy", "1.05": "Cybersecurity incident", "2.01": "Purchase or sale completed", "2.02": "Results",
  "2.03": "New debt", "2.04": "Debt called early", "2.05": "Restructuring costs", "2.06": "Write-down", "3.01": "Listing notice", "3.02": "Unregistered share sale", "3.03": "Change to shareholder rights",
  "4.01": "Auditor changed", "4.02": "Past results withdrawn", "5.01": "Change of control", "5.02": "Directors or officers changed", "5.03": "Bylaws changed", "5.07": "Vote results",
  "7.01": "Presentation or guidance", "8.01": "Other event" };
/** What an 8-K reports, from its item numbers: "Results, Directors or officers changed". */
export const itemWords = items => [...new Set(String(items || "").split(",").map(x => own(ITEMS_8K, x.trim())).filter(Boolean))].join(", ");
export const FILING_GROUPS = [
  { id: "reports", label: "Reports", test: f => /^(10-|20-F|40-F|8-K|6-K)/.test(f) },
  { id: "insider", label: "Insiders", test: f => /^(3|4|5|144)(\/A)?$/.test(f) },
  { id: "owners", label: "Large owners", test: f => /13[DG]/.test(f) },
  { id: "all", label: "All", test: () => true },
];
/** The filings an alert is for. */
export const alertForm = form => /^(10-[KQ]|20-F|40-F|8-K|6-K|SC 13D|SCHEDULE 13D)/.test(form);
/** What is new since the last check (`seen`: {date, id, ids}: the newest day, its newest filing and all its alerting
    ones): the alerting filings of a later day, and those of that day not among `ids`, newest first. A `seen` saved before
    `ids` were kept: those listed above its filing. None seen yet: nothing is new. */
export function newFilings(list, seen){
  if(!seen) return [];
  const i = list.findIndex(f => f.id === seen.id), ids = Array.isArray(seen.ids) ? seen.ids : null;
  const fresh = ids ? list.filter(f => f.date > seen.date || (f.date === seen.date && !ids.includes(f.id)))
    : i >= 0 ? list.slice(0, i) : list.filter(f => f.date > seen.date);
  return fresh.filter(f => alertForm(f.form));
}
/** One company's check (js/filing-alerts.js): the alert history entries of its new filings (none already in the
    history: `logged`, their alertIds) and what to count from next time ({id, date, ids}: newFilings' `seen`; the one
    held when the list is empty). */
export function filingCheck(sym, list, seen, logged = new Set(), now = Date.now()){
  const l = Array.isArray(list) ? list.filter(f => f && typeof f.id === "string" && typeof f.date === "string") : [];
  const entries = newFilings(l, seen).filter(f => !logged.has("filing:" + f.id))
    .map(f => ({ at: now, alertId: "filing:" + f.id, symbol: sym, kind: "filing", text: filingText(sym, f), price: null, value: null, note: "" }));
  const top = l[0];
  return { entries, seen: top ? { id: top.id, date: top.date, ids: l.filter(f => f.date === top.date && alertForm(f.form)).map(f => f.id) } : seen || null };
}
export const filingText = (sym, f) => `${sym} filed ${/^8/.test(f.form) ? "an" : "a"} ${f.form}: ${itemWords(f.items) || formWords(f.form).toLowerCase() || "new filing"}`;

const titleCase = s => String(s || "").toLowerCase().replace(/(^|[\s.\-'])([a-z])/g, (m, a, b) => a + b.toUpperCase());
/** Yahoo's insider transactions -> [{day, ts, name, role, side: "buy" | "sell" | null, shares, value, price, text}],
    newest first. Only open-market trades have a side: a grant, a gift or an option exercise is neither. */
export function insiderTrades(summary){
  const rows = summary?.insiderTransactions?.transactions;
  return (Array.isArray(rows) ? rows : []).map(x => {
    const text = String(x.transactionText || "").trim(), ts = num(x.startDate), shares = num(x.shares), value = num(x.value);
    const side = /^(sale|sold)\b/i.test(text) ? "sell" : /^(purchase|bought|buy)\b/i.test(text) ? "buy" : null;
    return { ts, day: ts == null ? "" : new Date(ts * 1000).toISOString().slice(0, 10), name: titleCase(x.filerName), role: String(x.filerRelation || ""), side, shares, value,
             price: over(value, shares), text };
  }).filter(x => x.ts != null).sort((a, b) => b.ts - a.ts);
}
/** The chart's insider markers: the open-market trades, each on its day. */
export const insiderMarks = trades => trades.filter(x => x.side).map(x => ({ kind: x.side === "buy" ? "ibuy" : "isell", ts: x.ts, local: dayMs(x.day) / 1000,
  name: x.name, role: x.role, shares: x.shares, price: x.price, value: x.value }));

/* ---------------- the keyboard's place ---------------- */
const nameOf = e => e.dataset?.f || e.getAttribute("aria-label") || (e.closest("label") || e).textContent;
/** Run `fill`, which builds `host`'s controls again (js/research.js). When one of them had the keyboard (`active()`), its
    like among the new ones gets it: the same key (dataset.f, for words that change) or else the same words, and the same
    place among those. Focus that `fill` moved out of `host` is left there. */
export function keepFocus(host, fill, active = () => document.activeElement){
  const had = active(), name = had && had !== host && host.contains(had) ? nameOf(had) : null;
  const like = () => [...host.querySelectorAll("button, input, select, a")].filter(e => nameOf(e) === name), at = name == null ? -1 : like().indexOf(had);
  fill();
  if(at < 0) return;
  const now = active(), l = like();
  if(!now || now === had || now.isConnected === false || now.tagName === "BODY") (l[at] || l[0])?.focus?.();
}

/* ---------------- the market screener ---------------- */
/** The filters (ids as server/sec.py SCREEN_FIELDS). Units as Yahoo screens them: percent, multiples, dollars. */
export const SCREEN_FILTERS = [
  ["mcap", "Market value", "$B", "Size"], ["price", "Share price", "$", "Size"], ["rev", "Revenue", "$B", "Size"],
  ["pe", "Price / earnings", "×", "Valuation"], ["peg", "PEG (5-year)", "×", "Valuation"], ["pb", "Price / book", "×", "Valuation"], ["ps", "Price / sales", "×", "Valuation"],
  ["evebitda", "EV / EBITDA", "×", "Valuation"],
  ["gross", "Gross margin", "%", "Profitability"], ["ebitda", "EBITDA margin", "%", "Profitability"], ["net", "Net margin", "%", "Profitability"],
  ["roe", "Return on equity", "%", "Profitability"], ["roa", "Return on assets", "%", "Profitability"], ["roic", "Return on capital", "%", "Profitability"], ["fcf", "Free cash flow", "$B", "Profitability"],
  ["revg", "Revenue growth, 1 year", "%", "Growth"], ["epsg", "EPS growth, 1 year", "%", "Growth"], ["nig", "Net income growth, 1 year", "%", "Growth"],
  ["de", "Debt to equity", "%", "Debt"], ["ndebitda", "Net debt / EBITDA", "×", "Debt"], ["current", "Current ratio", "×", "Debt"], ["altman", "Altman Z-score", "", "Debt"],
  ["yield", "Dividend yield", "%", "Dividends"], ["divyears", "Years of dividend increases", "", "Dividends"],
  ["beta", "Beta", "", "Price"], ["y1", "52-week change", "%", "Price"],
].map(([id, label, unit, group]) => ({ id, label, unit, group }));
export const SCREEN_SECTORS = ["Basic Materials", "Communication Services", "Consumer Cyclical", "Consumer Defensive", "Energy", "Financial Services",
  "Healthcare", "Industrials", "Real Estate", "Technology", "Utilities"];
export const SCREEN_PRESETS = [
  { id: "value", label: "Value", filters: [["mcap", "gt", 2], ["pe", "gt", 0], ["pe", "lt", 15], ["pb", "gt", 0], ["pb", "lt", 2], ["de", "lt", 100], ["roe", "gt", 10]] },
  { id: "quality", label: "Quality", filters: [["mcap", "gt", 10], ["roic", "gt", 15], ["net", "gt", 15], ["de", "lt", 100], ["revg", "gt", 5]] },
  { id: "growth", label: "Growth", filters: [["mcap", "gt", 2], ["revg", "gt", 25], ["epsg", "gt", 25], ["gross", "gt", 40]] },
  { id: "dividend", label: "Dividend growers", filters: [["mcap", "gt", 5], ["yield", "gt", 2], ["divyears", "gt", 10], ["de", "lt", 200]] },
  { id: "small", label: "Profitable small caps", filters: [["mcap", "gt", 0.3], ["mcap", "lt", 2], ["net", "gt", 10], ["roe", "gt", 15], ["revg", "gt", 10]] },
];
/** The rows as shown: {rows, left (how many of `raw` are left out)}. Yahoo picks and sorts by figures it does not send; the
    ones it sends can say otherwise. So a row whose P/E breaks a filter is left out; a P/B that does is not shown (an ADR's is
    a share's book value under the price of several); preferred shares are no companies; and the rows are in the order of the
    figures on screen (`key`: the row's field, null: as the server sorts), those without one last. */
export function screenRows(raw, filters, key, dir){
  const breaks = (id, v) => fin(v) && filters.some(([f, op, x]) => f === id && !(op === "gt" ? v > x : v < x));
  const rows = raw.filter(r => !/-P[A-Z]?$/.test(r.symbol) && !breaks("pe", r.trailingPE)).map(r => breaks("pb", r.priceToBook) ? { ...r, priceToBook: null } : r);
  if(key){ const m = dir === "asc" ? 1 : -1; rows.sort((a, b) => fin(a[key]) && fin(b[key]) ? m * (a[key] - b[key]) : fin(b[key]) - fin(a[key])); }
  return { rows, left: raw.length - rows.length };
}
/** Saved filters -> clean ones: known ids, a finite number, at most 16. */
export const cleanFilters = list => (Array.isArray(list) ? list : []).filter(f => Array.isArray(f) && SCREEN_FILTERS.some(x => x.id === f[0]) && (f[1] === "gt" || f[1] === "lt")
  && fin(f[2]) && Math.abs(f[2]) < 1e6).slice(0, 16).map(f => [f[0], f[1], f[2]]);
/** The filters as the server's `f` parameter (billions in dollars). */
export const filterParam = list => cleanFilters(list).map(([id, op, v]) =>
  `${id}:${op}:${Number((v * (SCREEN_FILTERS.find(x => x.id === id).unit === "$B" ? 1e9 : 1)).toFixed(4))}`).join(",");
