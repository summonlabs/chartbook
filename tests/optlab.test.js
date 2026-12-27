/* Local: Options Lab pure-logic test suite (js/optlab-model.js & js/optlab-optimizer.js).
   Verifies BSM pricing, put-call parity, Greeks vs finite differences, IV solver round-trips,
   Yahoo chain parsing & pricing waterfall, synthetic chains, all 37 strategy templates,
   multi-leg valuation (including calendars), POP/EV invariants, heatmap matrix, curves,
   chart level lines, CSV export, sanitization, and optimizer ranking/filtering. */
import * as M from "../js/optlab-model.js";
import * as O from "../js/optlab-optimizer.js";

const NOW_S = 1798300000;
const NOW_MS = NOW_S * 1000;
const EXP_NEAR = 1798300000 + 30 * 86400; // aligned later with syntheticChain
const approx = (a, b, tol, msg) => a.ok(Math.abs(a._val - b) <= tol, msg);

export default t => {
  t.test("optlab BSM: put-call parity, American floor, dividend yield, and T=0 intrinsic limits", a => {
    const S = 100, K = 100, T = 0.5, r = 0.05, q = 0.02, sigma = 0.25;
    const eu = { americanFloor: false };
    const c = M.bsPrice(S, K, T, r, q, sigma, "call", eu);
    const p = M.bsPrice(S, K, T, r, q, sigma, "put", eu);
    // Put-call parity: C - P = S*e^(-qT) - K*e^(-rT)
    const lhs = c - p;
    const rhs = S * Math.exp(-q * T) - K * Math.exp(-r * T);
    a.near(lhs, rhs, 1e-6, "put-call parity holds with continuous dividend yield");
    // American early-exercise intrinsic floor prevents deep-ITM puts from pricing below intrinsic
    a.ok(M.bsPrice(50, 100, 1, 0.05, 0, 0.20, "put", eu) < 50, "European deep-ITM put sits below intrinsic");
    a.eq(M.bsPrice(50, 100, 1, 0.05, 0, 0.20, "put"), 50, "American floor clamps deep-ITM put to intrinsic");
    // Reference sanity for q=0, S=100, K=100, T=1, r=0.05, sigma=0.20 -> C ≈ 10.4506, P ≈ 5.5735
    a.near(M.bsPrice(100, 100, 1, 0.05, 0, 0.20, "call"), 10.4506, 0.005, "ATM 1y call reference");
    a.near(M.bsPrice(100, 100, 1, 0.05, 0, 0.20, "put"), 5.5735, 0.005, "ATM 1y put reference");
    // Higher dividend lowers call and raises put
    a.ok(M.bsPrice(S, K, T, r, 0.04, sigma, "call") < c, "dividend lowers call");
    a.ok(M.bsPrice(S, K, T, r, 0.04, sigma, "put") > p, "dividend raises put");
    // T = 0 -> exact intrinsic
    a.eq(M.bsPrice(110, 100, 0, r, q, sigma, "call"), 10);
    a.eq(M.bsPrice(90, 100, 0, r, q, sigma, "call"), 0);
    a.eq(M.bsPrice(90, 100, 0, r, q, sigma, "put"), 10);
  });

  t.test("optlab T=0 calibration & prefs defaults: Mid entry yields ~$0.00 P&L at Now, Natural shows slippage", a => {
    const syn = M.syntheticChain("SNDK", 87.71, { nowMs: NOW_MS, iv: 0.35, r: 0.045 });
    const e1 = syn.expiries[2];
    const c1 = M.syntheticChain("SNDK", 87.71, { nowMs: NOW_MS, iv: 0.35, r: 0.045, expiry: e1, expiries: syn.expiries });
    const midSt = M.buildTemplate("long-call", new Map([[e1, c1]]), { primaryExpiry: e1, spot: 87.71, rate: 0.045, fillMode: "mid" });
    const midPnl = M.evalStrategy(midSt, 87.71, NOW_S, { r: 0.045, q: 0 }).pnl;
    a.ok(Math.abs(midPnl) < 0.05, `synthetic Mid entry has ~0 P&L at Now (got ${midPnl.toFixed(4)})`);
    const natSt = M.buildTemplate("long-call", new Map([[e1, c1]]), { primaryExpiry: e1, spot: 87.71, rate: 0.045, fillMode: "natural" });
    const natPnl = M.evalStrategy(natSt, 87.71, NOW_S, { r: 0.045, q: 0 }).pnl;
    a.ok(natPnl < 0, `Natural Ask entry reflects bid-ask slippage (got ${natPnl.toFixed(2)})`);
    // Live parsed chain T=0 calibration
    const rawLive = {
      optionChain: { result: [{ underlyingSymbol: "AAPL", expirationDates: [e1],
        quote: { symbol: "AAPL", regularMarketPrice: 200, regularMarketTime: NOW_S, marketState: "REGULAR", gmtOffSetMilliseconds: -5 * 3600000 },
        options: [{ expirationDate: e1, calls: [{ strike: 200, bid: 9.8, ask: 10.2, lastPrice: 10.0, lastTradeDate: NOW_S, impliedVolatility: 0.42, contractSize: "REGULAR" }], puts: [] }],
      }] },
    };
    const parsed = M.parseLabChain(rawLive, { r: 0.045, nowMs: NOW_MS });
    const liveSt = M.buildTemplate("long-call", new Map([[e1, parsed]]), { primaryExpiry: e1, spot: 200, rate: 0.045, fillMode: "mid" });
    const livePnl = M.evalStrategy(liveSt, 200, NOW_S, { r: 0.045, q: 0 }).pnl;
    a.ok(Math.abs(livePnl) < 0.05, `live Mid entry calibrated to $0 P&L at Now (got ${livePnl.toFixed(4)})`);
    // Prefs defaults & clamping
    const def = M.cleanOptLabPrefs(null);
    a.eq(def.legsOpen, false); a.eq(def.rowCount, 25); a.eq(def.visHeight, null); a.eq(def.splitRatio, 0.54);
    const clamped = M.cleanOptLabPrefs({ rowCount: 41, visHeight: 9999, splitRatio: 0.1 });
    a.eq(clamped.rowCount, 41); a.eq(clamped.visHeight, 1600); a.eq(clamped.splitRatio, 0.30);
    a.eq(M.cleanOptLabPrefs({ rowCount: 99 }).rowCount, 25);
  });

  t.test("optlab Greeks: analytical values match central finite differences", a => {
    const S = 150, K = 155, T = 45 / 365, r = 0.045, q = 0.015, sig = 0.28;
    for(const kind of ["call", "put"]){
      const g = M.bsGreeks(S, K, T, r, q, sig, kind);
      const dS = 0.01;
      const fdDelta = (M.bsPrice(S + dS, K, T, r, q, sig, kind) - M.bsPrice(S - dS, K, T, r, q, sig, kind)) / (2 * dS);
      const fdGamma = (M.bsPrice(S + dS, K, T, r, q, sig, kind) - 2 * g.price + M.bsPrice(S - dS, K, T, r, q, sig, kind)) / (dS * dS);
      const dV = 0.0001;
      const fdVega = (M.bsPrice(S, K, T, r, q, sig + dV, kind) - M.bsPrice(S, K, T, r, q, sig - dV, kind)) / (2 * dV * 100);
      const dR = 0.0001;
      const fdRho = (M.bsPrice(S, K, T, r + dR, q, sig, kind) - M.bsPrice(S, K, T, r - dR, q, sig, kind)) / (2 * dR * 100);
      const dT = 1 / 365;
      const fdTheta = M.bsPrice(S, K, T - dT, r, q, sig, kind) - g.price;
      a.near(g.delta, fdDelta, 1e-4, `${kind} delta`);
      a.near(g.gamma, fdGamma, 1e-4, `${kind} gamma`);
      a.near(g.vega, fdVega, 1e-4, `${kind} vega`);
      a.near(g.rho, fdRho, 1e-4, `${kind} rho`);
      a.near(g.theta, fdTheta, 0.01, `${kind} theta`);
    }
    // At expiry T=0
    const expC = M.bsGreeks(110, 100, 0, r, q, sig, "call");
    a.eq(expC.delta, 1); a.eq(expC.gamma, 0); a.eq(expC.theta, 0); a.eq(expC.vega, 0);
  });

  t.test("optlab impliedVol: accurate round-trips and null below intrinsic", a => {
    const S = 200, T = 0.25, r = 0.04, q = 0.01;
    for(const kind of ["call", "put"]){
      for(const K of [170, 200, 230]){
        for(const sig of [0.15, 0.35, 0.85]){
          const px = M.bsPrice(S, K, T, r, q, sig, kind, { americanFloor: false });
          const solved = M.impliedVol(px, S, K, T, r, q, kind);
          a.ok(solved != null, `solved ${kind} K=${K} sig=${sig}`);
          a.near(solved, sig, 1e-4, `round-trip ${kind} K=${K} sig=${sig}`);
        }
      }
    }
    a.eq(M.impliedVol(0, S, 200, T, r, q, "call"), null);
    a.eq(M.impliedVol(1, S, 150, T, r, q, "call"), null, "below intrinsic");
    a.eq(M.impliedVol(5, S, 200, 0, r, q, "call"), null, "zero time");
  });

  t.test("optlab parseLabChain: waterfall pricing, dividend yield, and synthetic fallback", a => {
    const exp = M.upcomingFridays(NOW_MS, 2)[0];
    const raw = {
      optionChain: {
        result: [{
          underlyingSymbol: "AAPL",
          expirationDates: [exp],
          quote: { symbol: "AAPL", regularMarketPrice: 200, regularMarketTime: NOW_S, marketState: "POST", gmtOffSetMilliseconds: -5 * 3600000, trailingAnnualDividendYield: 0.005 },
          options: [{
            expirationDate: exp,
            calls: [
              { strike: 195, bid: 8.0, ask: 8.4, lastPrice: 8.1, lastTradeDate: NOW_S, impliedVolatility: 0.28, openInterest: 100, volume: 20, contractSize: "REGULAR" },
              { strike: 200, bid: 0, ask: 0, lastPrice: 5.0, lastTradeDate: NOW_S, impliedVolatility: 0.00001, openInterest: 0, volume: 5, contractSize: "REGULAR" },
              { strike: 205, bid: 0, ask: 0, lastPrice: 2.2, lastTradeDate: NOW_S - 5 * 86400, impliedVolatility: 0.00001, openInterest: 0, volume: 1, contractSize: "REGULAR" },
              { strike: 210, bid: 0, ask: 0, lastPrice: 0, lastTradeDate: 0, impliedVolatility: 0, openInterest: 0, volume: 0, contractSize: "REGULAR" },
            ],
            puts: [
              { strike: 200, bid: 4.5, ask: 4.9, lastPrice: 4.7, lastTradeDate: NOW_S, impliedVolatility: 0.26, openInterest: 80, volume: 12, contractSize: "REGULAR" },
            ],
          }],
        }],
      },
    };
    const ch = M.parseLabChain(raw, { r: 0.045, nowMs: NOW_MS });
    a.ok(ch && !ch.synthetic);
    a.eq(ch.divYield, 0.005);
    const byK = new Map(ch.rows.map(r => [r.strike, r]));
    a.eq(byK.get(195).call.src, "mid"); a.near(byK.get(195).call.price, 8.2, 1e-6);
    a.eq(byK.get(200).call.src, "last"); a.eq(byK.get(200).call.price, 5.0);
    a.eq(byK.get(205).call.src, "stale"); a.eq(byK.get(205).call.price, 2.2);
    a.eq(byK.get(210).call.src, "model"); a.ok(byK.get(210).call.price > 0);
    // Synthetic chain
    const syn = M.syntheticChain("BTCUSDC.P", 95000, { nowMs: NOW_MS, iv: 0.55 });
    a.ok(syn.synthetic && syn.rows.length >= 25 && syn.expiries.length >= 4);
    a.ok(syn.rows.every(r => r.call.price >= 0.01 && r.put.price >= 0.01));
  });

  t.test("optlab templates: all 37 preset strategies build cleanly on a chain", a => {
    const ch1 = M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv: 0.20 });
    const e1 = ch1.expiries[1];
    const e2 = ch1.expiries[3];
    const c1 = M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv: 0.20, expiry: e1, expiries: ch1.expiries });
    const c2 = M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv: 0.21, expiry: e2, expiries: ch1.expiries });
    const map = new Map([[e1, c1], [e2, c2]]);
    a.ok(M.STRATEGIES.length >= 34, `has ${M.STRATEGIES.length} presets`);
    for(const tpl of M.STRATEGIES){
      const st = M.buildTemplate(tpl.id, map, { primaryExpiry: e1, farExpiry: e2, spot: 500 });
      a.ok(st && st.legs.length >= 1, `${tpl.id} built`);
      const sum = M.strategySummary(st, { spot: 500, nowTs: NOW_S });
      a.ok(sum.collateral > 0, `${tpl.id} collateral > 0`);
      a.ok(sum.pop >= 0 && sum.pop <= 1, `${tpl.id} POP in [0,1]`);
    }
  });

  t.test("optlab valuation: Covered Call cap, Naked Call unlimited loss, Iron Condor dual BE, Calendar retains back-month value", a => {
    const base = M.syntheticChain("AAPL", 100, { nowMs: NOW_MS, iv: 0.30, r: 0.04, divYield: 0 });
    const e1 = base.expiries[1], e2 = base.expiries[4];
    const c1 = M.syntheticChain("AAPL", 100, { nowMs: NOW_MS, iv: 0.30, expiry: e1, expiries: base.expiries, r: 0.04 });
    const c2 = M.syntheticChain("AAPL", 100, { nowMs: NOW_MS, iv: 0.30, expiry: e2, expiries: base.expiries, r: 0.04 });
    const map = new Map([[e1, c1], [e2, c2]]);

    // Covered call: finite max profit
    const cc = M.buildTemplate("covered-call", map, { primaryExpiry: e1, spot: 100, rate: 0.04 });
    const ccSum = M.strategySummary(cc, { spot: 100, nowTs: NOW_S, r: 0.04 });
    a.ok(Number.isFinite(ccSum.maxProfit) && ccSum.maxProfit > 0, "covered call caps upside profit");

    // Naked call: unlimited max loss
    const nc = M.buildTemplate("naked-call", map, { primaryExpiry: e1, spot: 100, rate: 0.04 });
    const ncSum = M.strategySummary(nc, { spot: 100, nowTs: NOW_S, r: 0.04 });
    a.eq(ncSum.maxLoss, -Infinity, "naked call has unlimited loss");
    a.ok(ncSum.collateral > 500, "Reg-T margin collateral > credit");

    // Iron condor: finite risk, finite profit, 2 breakevens
    const ic = M.buildTemplate("iron-condor", map, { primaryExpiry: e1, spot: 100, rate: 0.04 });
    const icSum = M.strategySummary(ic, { spot: 100, nowTs: NOW_S, r: 0.04 });
    a.ok(Number.isFinite(icSum.maxProfit) && icSum.maxProfit > 0);
    a.ok(Number.isFinite(icSum.maxLoss) && icSum.maxLoss < 0);
    a.eq(icSum.breakevens.length, 2, "iron condor has 2 breakevens");

    // Calendar spread: at front expiration, back-month leg still has positive BSM time value
    const cal = M.buildTemplate("call-calendar", map, { primaryExpiry: e1, farExpiry: e2, spot: 100, rate: 0.04 });
    const calAtFront = M.evalStrategy(cal, 100, M.expiryClose(e1, -5 * 3600), { r: 0.04, q: 0 });
    a.ok(calAtFront.pnl > 0, "ATM calendar profits at front expiry from theta differential");
    // Risk-neutral EV sanity: a single fair BSM call priced at exact bsPrice has EV near 0
    const T = (M.expiryClose(e1, -5 * 3600) - NOW_S) / (365 * 86400);
    const fairPx = M.bsPrice(100, 100, T, 0.04, 0, 0.30, "call");
    const fairCall = { legs: [{ id: "f1", kind: "call", side: 1, qty: 1, strike: 100, expiry: e1, price: fairPx, iv: 0.30, ivOffset: 0, enabled: true }], rate: 0.04, divYield: 0, commission: 0 };
    const fcSum = M.strategySummary(fairCall, { spot: 100, nowTs: NOW_S, r: 0.04, q: 0 });
    a.ok(Math.abs(fcSum.ev) < 25, `fair BSM call EV ≈ 0 (got ${fcSum.ev.toFixed(2)})`);
  });

  t.test("optlab matrix, curves, chart levels, CSV export, and cleanStrategy", a => {
    const ch = M.syntheticChain("QQQ", 400, { nowMs: NOW_MS, iv: 0.25 });
    const e1 = ch.expiries[1];
    const c1 = M.syntheticChain("QQQ", 400, { nowMs: NOW_MS, iv: 0.25, expiry: e1, expiries: ch.expiries });
    const st = M.buildTemplate("bull-call-spread", new Map([[e1, c1]]), { primaryExpiry: e1, spot: 400 });
    st.showOnChart = true;
    const sum = M.strategySummary(st, { spot: 400, nowTs: NOW_S });

    const mat = M.buildMatrix(st, { spot: 400, nowTs: NOW_S, rowCount: 11, colCount: 6, mode: "pnl", summary: sum });
    a.eq(mat.prices.length, 11); a.eq(mat.cells.length, 11);
    a.ok(mat.dates[0].label === "Now" && mat.dates[mat.dates.length - 1].isExp);
    a.ok(mat.cells.every(row => row.every(c => Math.abs(c.intensity) <= 1)));

    const curves = M.buildCurves(st, { spot: 400, nowTs: NOW_S, evalTs: NOW_S, samples: 60, summary: sum });
    a.ok(curves.points.length >= 60);
    a.ok(curves.points.some(p => Math.abs(p.price - 400) < 1e-6));

    const lvls = M.strategyChartLevels(st, sum);
    a.ok(lvls.some(l => l.fit === true && l.title.startsWith("BE ")), "includes breakeven line");
    a.ok(lvls.some(l => l.fit === false && l.group === "optlab"), "includes strike line");

    const csv = M.exportMatrixCsv(mat, st);
    a.ok(csv.includes("Price") && csv.includes("QQQ") && csv.split("\r\n").length >= 12);

    const cleaned = M.cleanStrategy({ ...st, commission: 99, extraField: 123, legs: [...st.legs, { kind: "bad" }] });
    a.eq(cleaned.commission, 25, "commission clamped");
    a.eq(cleaned.legs.length, st.legs.length, "bad leg stripped");
    a.eq(M.cleanStrategy({ symbol: "", legs: [] }), null);
  });

  t.test("optlab optimizer: directionality, budget cap, and deterministic ranking", a => {
    const ch = M.syntheticChain("NVDA", 120, { nowMs: NOW_MS, iv: 0.45 });
    const e1 = ch.expiries[1], e2 = ch.expiries[3];
    const c1 = M.syntheticChain("NVDA", 120, { nowMs: NOW_MS, iv: 0.45, expiry: e1, expiries: ch.expiries });
    const c2 = M.syntheticChain("NVDA", 120, { nowMs: NOW_MS, iv: 0.46, expiry: e2, expiries: ch.expiries });
    const map = new Map([[e1, c1], [e2, c2]]);

    const bull = O.optimizeStrategies(map, { primaryExpiry: e1, spot: 120, targetPrice: 135, nowTs: NOW_S, goal: "roi", maxResults: 10 });
    a.ok(bull.length > 0, "finds bullish candidates");
    a.ok(bull[0].pnlAtTarget > 0 && bull[0].roiAtTarget >= bull[bull.length - 1].roiAtTarget, "sorted by ROI descending");
    a.ok(bull[0].spark.length === 24, "includes sparkline");

    const neut = O.optimizeStrategies(map, { primaryExpiry: e1, spot: 120, targetPrice: 120, nowTs: NOW_S, families: ["condor", "butterfly"], goal: "balanced", maxResults: 10 });
    a.ok(neut.length > 0 && neut.every(r => ["iron-condor", "iron-butterfly", "long-call-butterfly", "long-put-butterfly"].includes(r.strategy.templateId)), "respects family filter");

    const capped = O.optimizeStrategies(map, { primaryExpiry: e1, spot: 120, targetPrice: 130, nowTs: NOW_S, budget: 500, maxResults: 10 });
    a.ok(capped.every(r => r.summary.collateral <= 500), "respects max budget");
  });

  t.test("optlab Phase 3: baseEquitySymbol, month-grouped expiries, trading-day axis, plain English helpers & liquidity notes", a => {
    // baseEquitySymbol maps Hyperliquid stock perps to real equity tickers
    a.eq(M.baseEquitySymbol("SNDKUSDC.P"), "SNDK");
    a.eq(M.baseEquitySymbol("nvdausdt.p"), "NVDA");
    a.eq(M.baseEquitySymbol("TSLAUSDH.P"), "TSLA");
    a.eq(M.baseEquitySymbol("AAPL"), null);
    a.eq(M.baseEquitySymbol("BTC-USD"), null);

    // groupExpiriesByMonth marks January / cross-year with 'YY
    const d26 = Date.UTC(2026, 11, 31) / 1000;
    const j27a = Date.UTC(2027, 0, 8) / 1000;
    const j27b = Date.UTC(2027, 0, 15) / 1000;
    const f27 = Date.UTC(2027, 1, 19) / 1000;
    const refMs = Date.UTC(2026, 11, 27, 18, 0, 0);
    const groups = M.groupExpiriesByMonth([f27, d26, j27b, j27a], -5 * 3600, refMs);
    a.eq(groups.length, 3);
    a.eq(groups[0].label, "Dec"); a.eq(groups[0].days.map(d => d.day).join(","), "31");
    a.eq(groups[1].label, "Jan '27"); a.eq(groups[1].days.map(d => d.day).join(","), "8,15");
    a.eq(groups[2].label, "Feb '27"); a.eq(groups[2].days.map(d => d.day).join(","), "19");

    // buildDateAxis emits weekdays only (no Sat/Sun), includes monthLabel & dayLabel
    const axis = M.buildDateAxis(Math.floor(refMs / 1000), j27b, -5 * 3600, 18);
    a.eq(axis[0].label, "Now");
    a.eq(axis[axis.length - 1].isExp, true);
    for(const col of axis.slice(1)){
      const dow = new Date((col.ts - 5 * 3600) * 1000).getUTCDay();
      a.ok(dow >= 1 && dow <= 5, `trading day only (got dow=${dow} for ${col.dayLabel})`);
      a.ok(typeof col.monthLabel === "string" && col.monthLabel.length > 0);
      a.ok(typeof col.dayLabel === "string" && col.dayLabel.length > 0);
    }

    // fmtLegsEnglish
    a.eq(M.fmtLegsEnglish([{ kind: "call", side: 1, qty: 1, strike: 75, enabled: true }]), "Buy 75C");
    a.eq(M.fmtLegsEnglish([{ kind: "stock", side: 1, qty: 100, enabled: true }, { kind: "call", side: -1, qty: 1, strike: 100, enabled: true }]), "Own 100 shares, Sell 100C");
    a.eq(M.fmtLegsEnglish([{ kind: "put", side: -1, qty: 1, strike: 75, enabled: true }], { templateId: "cash-secured-put" }), "Sell 75P, Have cash to buy shares if assigned");
    a.eq(M.fmtLegsEnglish([{ kind: "put", side: 1, qty: 1, strike: 75, enabled: true }, { kind: "put", side: -1, qty: 2, strike: 105, enabled: true }, { kind: "put", side: 1, qty: 1, strike: 115, enabled: true }]), "Buy 75P, Sell two 105P, Buy 115P");

    // formatBreakevenText
    const ch = M.syntheticChain("SNDK", 87.5, { nowMs: refMs, iv: 0.40 });
    const e1 = ch.expiries[2];
    const c1 = M.syntheticChain("SNDK", 87.5, { nowMs: refMs, iv: 0.40, expiry: e1, expiries: ch.expiries });
    const map = new Map([[e1, c1]]);
    const lc = M.buildTemplate("long-call", map, { primaryExpiry: e1, spot: 87.5 });
    const lcSum = M.strategySummary(lc, { spot: 87.5, nowTs: Math.floor(refMs / 1000) });
    a.ok(M.formatBreakevenText(lc, lcSum, 87.5, 2).startsWith("Above "), "long call BE says Above");
    const lp = M.buildTemplate("long-put", map, { primaryExpiry: e1, spot: 87.5 });
    const lpSum = M.strategySummary(lp, { spot: 87.5, nowTs: Math.floor(refMs / 1000) });
    a.ok(M.formatBreakevenText(lp, lpSum, 87.5, 2).startsWith("Below "), "long put BE says Below");
    const ic = M.buildTemplate("iron-condor", map, { primaryExpiry: e1, spot: 87.5 });
    const icSum = M.strategySummary(ic, { spot: 87.5, nowTs: Math.floor(refMs / 1000) });
    a.ok(M.formatBreakevenText(ic, icSum, 87.5, 2).startsWith("Between "), "iron condor BE says Between");
    const ls = M.buildTemplate("long-straddle", map, { primaryExpiry: e1, spot: 87.5 });
    const lsSum = M.strategySummary(ls, { spot: 87.5, nowTs: Math.floor(refMs / 1000) });
    a.ok(M.formatBreakevenText(ls, lsSum, 87.5, 2).startsWith("Outside "), "long straddle BE says Outside");

    // contractLiquidityNote
    a.eq(M.contractLiquidityNote({ src: "model", vol: 0, bid: 1, ask: 2, mid: 1.5 }), null, "synthetic ignores liquidity note");
    a.eq(M.contractLiquidityNote({ src: "mid", vol: 50, bid: 10.0, ask: 10.2, mid: 10.1 }), null, "liquid contract has no note");
    const note = M.contractLiquidityNote({ src: "mid", vol: 0, bid: 14.7, ask: 16.3, mid: 15.5 });
    a.ok(note && note.includes("No volume today") && note.includes("10%"), `got note: ${note}`);
  });

  t.test("optlab recommendStrategies: 1 card per archetype across all sentiments, unlocked Chance, balance & budget", a => {
    const ch = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.55 });
    const e1 = ch.expiries[2], e2 = ch.expiries[4];
    const c1 = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.55, expiry: e1, expiries: ch.expiries });
    const c2 = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.55, expiry: e2, expiries: ch.expiries });
    const map = new Map([[e1, c1], [e2, c2]]);

    for(const s of O.SENTIMENTS){
      const cards = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: s.id, nowTs: NOW_S, balance: 0.5 });
      a.ok(cards.length >= 3, `${s.id} returns multiple archetype cards (got ${cards.length})`);
      const keys = new Set(cards.map(c => c.key));
      a.eq(keys.size, cards.length, `${s.id} returns 1 card per archetype`);
      for(const c of cards){
        a.ok(c.chance >= 0 && c.chance <= 1, `${s.id}/${c.key} unlocked chance in [0,1]`);
        a.ok(c.pnlAtTarget > 0, `${s.id}/${c.key} profitable at target`);
        a.ok(c.curve.length >= 40, `${s.id}/${c.key} includes smooth payoff curve`);
      }
    }

    // Balance slider shifts Long Call pick from higher return (balance=0) toward higher chance (balance=1)
    const maxRet = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "bullish", targetPrice: 106, nowTs: NOW_S, balance: 0 });
    const maxCh = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "bullish", targetPrice: 106, nowTs: NOW_S, balance: 1 });
    const lcRet = maxRet.find(c => c.key === "long-call");
    const lcCh = maxCh.find(c => c.key === "long-call");
    a.ok(lcRet && lcCh, "both include long-call");
    a.ok(lcRet.returnPct >= lcCh.returnPct, `balance=0 return (${lcRet.returnPct.toFixed(1)}%) >= balance=1 (${lcCh.returnPct.toFixed(1)}%)`);
    a.ok(lcCh.chance >= lcRet.chance, `balance=1 chance (${lcCh.chance.toFixed(3)}) >= balance=0 (${lcRet.chance.toFixed(3)})`);

    // Budget cap strictly excludes expensive strategies (like Covered Call)
    const capped = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "bullish", targetPrice: 106, nowTs: NOW_S, budget: 1500 });
    a.ok(capped.length > 0 && capped.every(c => c.riskAmount <= 1500), "respects budget cap");
    a.ok(!capped.some(c => c.key === "covered-call"), "excludes covered-call above budget");
  });
};
