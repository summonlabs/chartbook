/* Local: js/research-model.js (statements, ratios, comparison, fair value, filings, insiders, screener filters) and
   js/planning-model.js (targets, stress tests, net worth) on small made-up companies whose answers are worked by hand. */
import * as R from "../js/research-model.js";
import * as P from "../js/planning-model.js";
import { withLevels } from "../js/chart.js";
import * as E from "../js/events.js";

const year = (y, o = {}) => ({ end: `${y}-12-31`, revenue: 1000, gross: 400, opinc: 200, pretax: 190, tax: 38, netinc: 100, fcf: 80, da: 50, divpaid: 40, shares: 10, equity: 500, debt: 200, cash: 50,
  assets: 1200, curassets: 300, curliab: 150, interest: 10, ...o });
const company = () => ({ currency: "USD", annual: [2019, 2020, 2021, 2022, 2023, 2024].map((y, i) => year(y, { revenue: 1000 * 1.1 ** i, netinc: 100 * 1.1 ** i, fcf: 80 * 1.1 ** i })), quarterly: [] });
const days = (from, n, close) => Array.from({ length: n }, (_, i) => ({ time: new Date(Date.parse(from + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10), close: close(i) }));
const r = (v, d = 4) => v == null ? null : +v.toFixed(d);

export default t => {
  t.test("research: a statement table is newest first, with each line's change from a year earlier and the ratios worked out", a => {
    const m = R.statementTable(company(), "income", "annual", 3), rev = m.rows.find(x => x.id === "revenue"), net = m.rows.find(x => x.id === "netm");
    a.eq(m.cols.map(c => c.label).join(), "Dec 2024,Dec 2023,Dec 2022");
    a.eq(rev.cells.map(c => r(c.g)).join(), "0.1,0.1,0.1"); a.eq(r(net.cells[0].v), 0.1); a.eq(net.cells[0].g, null);
    a.ok(!m.rows.some(x => x.id === "rnd"), "a line nobody filed is left out");
    a.eq(R.yoyOf([year(2020, { netinc: -5 }), year(2021)], 1, "netinc"), null, "no change from a loss");
  });
  t.test("research: the last four quarters make the latest year; three, or a newer year, do not", a => {
    const q = (end, v) => ({ end, revenue: v, equity: v * 2 }), c = company();
    c.quarterly = [q("2024-06-30", 10), q("2024-09-30", 20), q("2024-12-31", 30), q("2025-03-31", 40)];
    const l = R.latestYear(c); a.eq(l.revenue, 100); a.eq(l.equity, 80, "the balance sheet is the last one's"); a.eq(l.annual, false); a.eq(r(l.netinc), r(100 * 1.1 ** 5), "a line filed yearly");
    c.quarterly = c.quarterly.slice(1); a.eq(R.latestYear(c).annual, true);
    a.eq(R.latestYear({ annual: [], quarterly: [] }), null);
  });
  t.test("research: the last four quarters must be a year, a line some quarter has is never taken from another year, and the share count's change is over the years there are", a => {
    const q = (end, o = {}) => ({ end, revenue: 10, ...o }), c = company(), ends = (...l) => { c.quarterly = l.map(e => q(e)); return R.latestYear(c).annual; };
    a.eq(ends("2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31"), false);
    a.eq(ends("2024-09-01", "2024-11-24", "2025-02-16", "2025-05-11"), false, "12-week quarters after the long one: 252 days");
    a.eq(ends("2024-09-28", "2024-12-28", "2024-12-31", "2025-03-31"), true, "one quarter twice: 184 days");
    a.eq(ends("2024-06-29", "2024-06-30", "2024-12-31", "2025-03-31"), true, "one twice and one missing: 275 days");
    c.quarterly = [q("2024-06-30", { fcf: 5 }), q("2024-09-30", { fcf: 5 }), q("2024-12-31"), q("2025-03-31", { fcf: 5 })];
    const l = R.latestYear(c);
    a.eq(l.revenue, 40); a.eq(l.fcf, undefined, "filed by quarter, one of them missing: no figure rather than the year's"); a.eq(R.ratiosOf(l).fcfm, null);
    a.eq(l.divpaid, 40, "never filed by quarter: the year's");
    const by = list => R.companyFigures({ annual: list, quarterly: [] }, { price: 1, marketCap: 10 }).now.buyback;
    a.eq(r(by([2019, 2020, 2021, 2022, 2023, 2024].map((y, i) => year(y, { shares: 10 * 0.9 ** i }))), 3), -0.1);
    a.eq(by([2014, 2020, 2021, 2022, 2023, 2024].map((y, i) => year(y, { shares: 10 - i }))), null, "the sixth year back is ten years old");
  });
  t.test("research: today's multiples, and the past years' from the closes at their ends", a => {
    const bars = days("2019-12-01", 1900, () => 100), f = R.companyFigures(company(), { price: 200, marketCap: 2000 }, { bars });
    a.eq(f.shares, 10); a.eq(r(f.now.pe), r(2000 / (100 * 1.1 ** 5))); a.eq(r(f.now.revg5, 3), 0.1);
    a.eq(f.past.length, 6); a.eq(f.past[0].pe, 10, "100 a share x 10 shares / 100"); a.eq(R.closeOn(bars, "2018-01-01"), null);
    a.eq(R.companyFigures(company(), { price: 200, marketCap: 2000 }, { bars, fx: 2 }).past[0].pe, 5, "the filing's currency at 2");
    const t2 = R.compareTable(["A", "B"], { A: f, B: null }), pe = t2[0].rows[0];
    a.ok(pe.cells[0].usual > 0); a.eq(pe.cells[0].best, false, "one company alone is not the best"); a.eq(pe.cells[1].v, null);
    const g = { ...f, now: { ...f.now, pe: 5, roe: 0.01 } }, rows = R.compareTable(["A", "B"], { A: f, B: g }).flatMap(x => x.rows);
    a.eq(rows.find(x => x.id === "pe").cells.map(c => c.best).join(), "false,true", "the lower P/E"); a.eq(rows.find(x => x.id === "roe").cells.map(c => c.best).join(), "true,false", "the higher ROE");
  });
  t.test("research: fair value: a flat cash flow is worth c / r, the growth the price expects gives the price back, and the chart line", a => {
    a.eq(r(R.presentValue(100, 0, 0.1, 0), 6), 1000); a.eq(R.presentValue(100, 0, 0.02, 0.03), null, "never below the long-run growth");
    const f = R.companyFigures(company(), { price: 200, marketCap: 2000 }, { bars: days("2019-12-01", 1900, () => 100) }), as = { ...R.defaultAssumptions(f), pe: 10, pfcf: 10 }, v = R.fairValues(f, as);
    a.eq(r(v.multiples), r((100 + 80) / 2 * 1.1 ** 5)); a.eq(R.defaultUse(v).join(), "dcf,multiples"); a.eq(R.blended(v, ["multiples"]), v.multiples); a.eq(R.blended(v, []), null);
    const ig = R.impliedGrowth(f, as); a.ok(Math.abs(R.fairValues(f, { ...as, growth: ig }).dcf - 200) < 2, "at " + ig);
    const s = R.sensitivity(f, as); a.eq(r(s.rows[2].cells[2]), r(v.dcf)); a.ok(s.rows[0].cells[2] > s.rows[4].cells[2]);
    a.eq(R.cleanAssumption("discount", "9,5 %"), 9.5); a.eq(R.cleanAssumption("discount", "99"), 25); a.eq(R.cleanAssumption("discount", "x"), null);
    a.eq(R.fairLine({ A: { line: true, value: 12.5 } }, "A").price, 12.5); a.eq(R.fairLine({ A: { line: true, value: 12.5 } }, "A").fit, true);
    const info = { priceRange: { minValue: 280, maxValue: 360 } };
    a.ok(withLevels(info, [216]) === info, "an auto level that far stays off screen"); a.eq(withLevels(info, [216], [216]).priceRange.minValue, 216, "the fair value is taken in");
    a.eq(withLevels(info, null, [500]).priceRange.maxValue, 500); a.ok(withLevels(info, null, null) === info); a.eq(R.fairLine({ A: { line: false, value: 12.5 } }, "A"), null); a.eq(R.fairLine({}, "constructor"), null);
  });
  t.test("2026-12-31: a debt that is not given is not 0: the last one filed within 400 days with its day, else no EV / EBITDA, return on capital or cash-flow value", a => {
    const at = { price: 200, marketCap: 2000 }, of = (o, more) => R.companyFigures({ ...company(), annual: [...company().annual.slice(0, 5), year(2024, o)], ...more }, at), as = f => ({ ...R.defaultAssumptions(f), pe: 10, pfcf: 10 });
    const full = of({}), none = of({ debt: undefined }, { annual: [year(2024, { debt: undefined })] });
    a.eq(r(full.now.evebitda), r((2000 + 200 - 50) / 250)); a.eq(full.last.debtEnd, undefined);
    a.eq(none.now.evebitda, null, "was (2000 - 50) / 250"); a.eq(none.now.roic, null); a.eq(none.now.ndebitda, null); a.eq(none.past[0].roic, null);
    const v = R.fairValues(none, as(none)); a.eq(v.dcf, null, "was the value without any debt"); a.ok(v.multiples > 0, "the multiples need none"); a.eq(R.impliedGrowth(none, as(none)), null);
    const held = of({ debt: undefined });              // 2023's 200, a year before
    a.eq(held.last.debt, 200); a.eq(held.last.debtEnd, "2023-12-31"); a.eq(held.now.evebitda, full.now.evebitda);
    const old = of({ debt: undefined }, { annual: [year(2021), year(2022, { debt: undefined }), year(2023, { debt: undefined }), year(2024, { debt: undefined })] });
    a.eq(old.now.evebitda, null, "three years old: none");
    a.eq(R.companyFigures({ annual: [year(2024, { cash: undefined })], quarterly: [] }, at).now.evebitda, null, "nor is an unknown cash 0");
    a.eq(R.debtWords(held.last), "debt of Dec 2023"); a.eq(R.debtWords(full.last), "");
  });
  t.test("2026-12-31: a last year without a share count (from Yahoo): the past years' multiples still count that year's shares", a => {
    const bars = days("2019-12-01", 2300, () => 100), list = [2022, 2023, 2024].map((y, i) => year(y, { shares: [20, 15, 10][i] })), at = { price: 100, marketCap: 1000 };
    const pe = annual => R.companyFigures({ annual, quarterly: [] }, at, { bars }).past.map(p => p.pe).join();
    a.eq(pe(list), "20,15,10"); a.eq(pe([...list, { ...year(2025), shares: undefined, from: "yahoo" }]), "20,15,10,10", "was 10,10,10,10");
  });
  t.test("2026-12-31: what the figures cover is named: 12 months to the last quarter, or the year", a => {
    a.eq(R.coversText({ end: "2026-09-30", annual: false }), "12 months to Sep 2026"); a.eq(R.coversText({ end: "2025-12-31", annual: true }), "Year to Dec 2025"); a.eq(R.coversText(null), "");
    a.eq(R.fromYahoo({ annual: [year(2024), { ...year(2025), from: "yahoo" }] }, "annual"), "Dec 2025"); a.eq(R.fromYahoo({ annual: [year(2024)] }, "annual"), "");
  });
  t.test("2026-12-31: the screener's rows never contradict its filters or its order: P/E 22.6 is no answer to below 15, BP's P/B is a share's over an ADR's price, a preferred share is no company", a => {
    const q = (symbol, trailingPE, priceToBook, o = {}) => ({ symbol, trailingPE, priceToBook, marketCap: 1e10, ...o });
    const raw = [q("OLED", 14.8, 1.97), q("ST", 14.6, 1.7), q("KRG", 14.9, 1.7), q("VC", 22.6, 1.5), q("BP", 13.1, 7.4), q("RNR-PF", undefined, 0.07), q("BF-B", 12, 1), q("NEW", undefined, 1)];
    const f = R.SCREEN_PRESETS.find(p => p.id === "value").filters, v = R.screenRows(raw, f, "trailingPE", "asc");
    a.eq(v.rows.map(x => x.symbol).join(), "BF-B,BP,ST,OLED,KRG,NEW", "by the P/E shown, one without last"); a.eq(v.left, 2, "VC and the preferred share");
    a.eq(v.rows.find(x => x.symbol === "BP").priceToBook, null, "no figure rather than one that says the filter failed"); a.eq(raw[4].priceToBook, 7.4, "the answer itself is not changed");
    a.eq(R.screenRows(raw, [], "trailingPE", "desc").rows.map(x => x.symbol).join(), "VC,KRG,OLED,ST,BP,BF-B,NEW"); a.eq(R.screenRows(raw, [], null, "desc").rows[0].symbol, "OLED", "another sort: as the server gives it");
    a.ok(f.some(x => x.join() === "pb,gt,0"), "Value: a negative book value is not a low one");
  });
  t.test("research: filings in words, what is new, insiders' trades and the screener's filters", a => {
    a.eq(R.formWords("10-K"), "Annual report"); a.eq(R.itemWords("2.02,9.01,5.02"), "Results, Directors or officers changed");
    const l = [{ id: "c", date: "2025-03-01", form: "8-K", items: "2.02" }, { id: "b", date: "2025-02-01", form: "4" }, { id: "a", date: "2025-01-01", form: "10-K" }];
    a.eq(R.newFilings(l, { id: "a", date: "2025-01-01" }).map(f => f.id).join(), "c", "a Form 4 is no alert"); a.eq(R.newFilings(l, null).length, 0); a.eq(R.newFilings(l, { id: "gone", date: "2025-02-15" }).length, 1);
    a.eq(R.filingText("KO", l[0]), "KO filed a 8-K: Results".replace("a 8", "an 8"));
    const tr = R.insiderTrades({ insiderTransactions: { transactions: [{ startDate: 86400, filerName: "DOE JANE", transactionText: "Sale at price 10", shares: 5, value: 50 }, { startDate: 172800, filerName: "X", transactionText: "Stock Gift" }, { startDate: 259200, filerName: "Y", transactionText: "Purchase at price 1" }] } });
    a.eq(tr.map(x => x.side).join(), "buy,,sell"); a.eq(tr[2].name, "Doe Jane"); a.eq(tr[2].price, 10); a.eq(R.insiderMarks(tr).map(x => x.kind).join(), "ibuy,isell");
    a.eq(R.filterParam([["mcap", "gt", 0.3], ["pe", "lt", 15], ["nope", "gt", 1], ["pe", "eq", 1]]), "mcap:gt:300000000,pe:lt:15");
  });
  t.test("planning: trades to the targets; buying only shares out the cash there is", a => {
    const rows = [{ sym: "A", value: 600, last: 10 }, { sym: "B", value: 300, last: 30 }], p = P.rebalance(rows, 100, { A: 50, B: 40, C: 10 }, { prices: { C: 5 } });
    a.eq(p.rows.map(x => x.sym + x.trade).join(), "A-100,B100,C100"); a.eq(p.rows[2].shares, 20); a.eq(p.cashAfter, 0); a.eq(p.sum, 100);
    const b = P.rebalance(rows, 100, { A: 50, B: 40, C: 10 }, { buyOnly: true });
    a.eq(b.rows.map(x => x.trade).join(), "0,50,50"); a.eq(b.cashAfter, 0);
    a.eq(P.rebalance(rows, 100, { A: 60 }).rows[1].trade, 0, "no target: left alone"); a.eq(JSON.stringify(P.cleanTargets({ A: 5, B: -1, C: "x", D: 101 })), '{"A":5}');
  });
  t.test("planning: stress tests: the real fall where the history reaches, the beta's estimate where not", a => {
    const wave = i => 100 * Math.exp(0.05 * Math.sin(i / 9)), spx = days("2018-01-01", 2900, i => i < 779 || i > 812 ? wave(i) : 60);
    const own = days("2022-11-01", 1100, i => 100 * Math.exp(0.1 * Math.sin((i + 1765) / 9)));        // twice the index's moves
    const s = P.slope(own, spx); a.ok(s > 1.9 && s < 2.15, "beta " + s); a.eq(P.slope(days("2025-01-01", 100, wave), spx), null, "too short");
    a.eq(P.changeBetween(days("2020-02-01", 60, i => i < 30 ? 100 : 70), "2020-02-19", "2020-03-23"), -30.000000000000004); a.eq(P.changeBetween(own, "2020-02-19", "2020-03-23"), null);
    const x = P.stressTests([{ sym: "OWN", value: 1000 }, { sym: "NEW", value: 500 }], 500, { OWN: own }, spx, []).find(c => c.id === "2020");
    a.eq(x.rows[0].est, true); a.ok(Math.abs(x.change - 10 * s * -33.9) < 1e-6); a.eq(r(x.pct), r(x.change / 20)); a.eq(x.missing.join(), "NEW");
  });
  t.test("planning: net worth and its daily record", a => {
    const w = P.netWorth(1000, [{ id: "1", type: "property", value: 500 }, { id: "2", type: "mortgage", value: 300 }, { id: "3", type: "property", value: 100 }, { id: "4", type: "cash", value: -5 }]);
    a.eq([w.assets, w.debts, w.net].join(), "1600,300,1300"); a.eq(w.parts.map(p => p.label).join(), "Portfolio,Property,Mortgage");
    const l = P.recordWorth([["2025-01-01", 5]], "2025-01-02", 7.4); a.eq(JSON.stringify(l), '[["2025-01-01",5],["2025-01-02",7]]'); a.ok(P.recordWorth(l, "2025-01-02", 7) === l);
    a.eq(["250,000", "$1.2m", "40k", "x", ""].map(P.parseAmount).join(), "250000,1200000,40000,,");
  });
  t.test("2026-12-15: planning: targets from the weights now, typed percents, the net worth line", a => {
    a.eq(JSON.stringify(P.currentWeights([{ sym: "A", value: 600 }, { sym: "B", value: 300 }, { sym: "C", value: null }], 100)), '{"A":60,"B":30}');
    a.eq(["", "12.5", "12.5%", " 7 % ", "5.", ".5", "101", "-1", "x", "1e2"].map(P.parsePercent).map(String).join(), "null,12.5,12.5,7,5,0.5,undefined,undefined,undefined,undefined");
    const p = P.worthPath([["2026-12-01", 100], ["2026-12-02", 300], ["2026-12-04", 200]], 30, 10);
    a.eq(p.d, "M0.0 8.0L10.0 2.0L30.0 5.0"); a.eq([p.min, p.max, p.first.join(), p.last.join()].join("|"), "100|300|2026-12-01,100|2026-12-04,200");
    a.eq(P.worthPath([["2026-12-01", 5], ["2026-12-03", 5]], 30, 10).d, "M0.0 5.0L30.0 5.0", "flat: the middle"); a.eq(P.worthPath([["2026-12-01", 5]], 30, 10), null);
  });
  t.test("research: a check of followed filings alerts only those after the newest seen, once, and counts from the newest", a => {
    const l = [{ id: "c", date: "2025-03-01", form: "8-K", items: "2.02" }, { id: "b", date: "2025-02-01", form: "4" }, { id: "a", date: "2025-01-01", form: "10-K" }];
    const first = R.filingCheck("KO", l, null, new Set(), 5);
    a.eq(first.entries.length, 0, "first read: nothing alerts"); a.eq(JSON.stringify(first.seen), '{"id":"c","date":"2025-03-01","ids":["c"]}');
    const c = R.filingCheck("KO", l, { id: "a", date: "2025-01-01" }, new Set(), 5);
    a.eq(JSON.stringify(c.entries), JSON.stringify([{ at: 5, alertId: "filing:c", symbol: "KO", kind: "filing", text: "KO filed an 8-K: Results", price: null, value: null, note: "" }]));
    a.eq(R.filingCheck("KO", l, { id: "a", date: "2025-01-01" }, new Set(["filing:c"])).entries.length, 0, "already in the history");
    a.eq(JSON.stringify(R.filingCheck("KO", [], { id: "a", date: "2025-01-01" }).seen), '{"id":"a","date":"2025-01-01"}', "an empty answer keeps what was seen");
    a.eq(R.filingCheck("KO", [{ id: 1 }, null], null).seen, null, "rows without an id or a date are left out");
  });
  t.test("research: a second filing on the newest day alerts wherever the list puts it, once", a => {
    const f = (id, date, form = "8-K") => ({ id, date, form }), old = f("a", "2025-02-01"), morning = f("m", "2025-03-01"), evening = f("e", "2025-03-01", "10-Q");
    const one = R.filingCheck("KO", [morning, f("x", "2025-03-01", "4"), old], { id: "a", date: "2025-02-01", ids: ["a"] });
    a.eq(one.entries.map(x => x.alertId).join(), "filing:m"); a.eq(one.seen.ids.join(), "m", "only what alerts is kept");
    const two = R.filingCheck("KO", [morning, evening, old], one.seen);                 // listed under the one seen
    a.eq(two.entries.map(x => x.alertId).join(), "filing:e", "was hidden"); a.eq(two.seen.ids.join(), "m,e");
    a.eq(R.filingCheck("KO", [evening, morning, old], two.seen).entries.length, 0, "in any order: nothing new");
    a.eq(R.newFilings([evening, morning, old], { id: "m", date: "2025-03-01" }).map(x => x.id).join(), "e", "saved before the day's list was kept: those above it");
    a.eq(R.newFilings([morning, evening, old], { id: "m", date: "2025-03-01" }).length, 0);
  });
  t.test("research: a repaint gives the keyboard back to the control like the one that had it", a => {
    let active = null;
    const control = (text, f) => { const e = { dataset: f ? { f } : {}, textContent: text, getAttribute: () => null, closest: () => null, focus(){ active = e; } }; return e; };
    const host = { list: [], contains(e){ return this.list.includes(e); }, querySelectorAll(){ return this.list; } };
    const paint = (...l) => R.keepFocus(host, () => { host.list = l; }, () => active);
    paint(control("Income statement"), control("Balance sheet"), control("Open drawer", "toggle"));
    a.eq(active, null, "nothing had it: nothing gets it");
    active = host.list[1]; paint(control("Income statement"), control("Balance sheet"), control("Open drawer", "toggle"));
    a.ok(active === host.list[1], "the same words, a new button");
    active = host.list[2]; paint(control("Income statement"), control("Close drawer", "toggle"));
    a.ok(active === host.list[1], "its key: the words changed");
    host.list = [control("Watch"), control("Watch")]; active = host.list[1]; paint(control("Watch"), control("Watch"));
    a.ok(active === host.list[1], "the same place among those alike");
    const out = control("elsewhere"); active = out; paint(control("Watch")); a.ok(active === out, "outside: left alone");
  });
  t.test("research: insiders' trades on the chart: a green I under the bar, a red I over it, worded in the tooltip", a => {
    a.eq(E.KIND_TEXT.ibuy + E.KIND_TEXT.isell, "II"); a.eq(E.markSide("ibuy") + E.markSide("isell"), "belowabove"); a.eq(E.markShape("isell"), "circle");
    a.eq(E.markColorKey({ kind: "ibuy", items: [] }) + E.markColorKey({ kind: "isell", items: [] }), "buyMarksellMark");
    const tr = R.insiderTrades({ insiderTransactions: { transactions: [{ startDate: 1735689600, filerName: "COOK TIMOTHY D", filerRelation: "Chief Executive Officer", transactionText: "Sale at price 250.00", shares: 6000, value: 1500000 }] } });
    const [m] = R.insiderMarks(tr);
    a.eq(JSON.stringify(E.tipLine(m, { currency: "USD" })), JSON.stringify({ main: "Insider sale: Cook Timothy D, Chief Executive Officer", sub: "6,000 shares at $250.00, $1.5M · 2025-01-01" }));
    a.eq(E.tipLine({ kind: "ibuy", local: 1735689600, name: "X" }, {}).sub, "2025-01-01", "no amounts: the day alone");
    const many = Array.from({ length: E.TRADE_TIP_MAX + 2 }, () => m), lines = E.tipLines([{ kind: "isell", items: many }], { currency: "USD" });
    a.eq(lines.length, E.TRADE_TIP_MAX + 1); a.eq(lines[lines.length - 1].main, "+2 more insider sales in Research › Filings");
    a.eq([999, 1500, 2.5e6, 1.25e9, 150e6].map(v => E.fmtWorth(v)).join(), "$999,$1.5K,$2.5M,$1.3B,$150M"); a.eq(E.fmtWorth(2e6, "EUR"), "2M EUR");
    const placed = E.placeOnBars([m], [{ time: "2024-12-31" }, { time: "2025-01-01" }, { time: "2025-01-02" }], false, "1d");
    a.eq(placed.length, 1); a.eq(placed[0].i, 1, "on its day's bar");
  });
};
