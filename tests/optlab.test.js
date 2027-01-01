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

import { strikeSlot } from "../js/optlab-rail.js";
export default t => {
  t.test("optlab: the Builder's price marker stands where the price is among the strikes, not on the nearest one", a => {
    const k = [80, 85, 90, 100];
    a.ok(Math.abs(strikeSlot(k, 87.7) - 1.54) < 1e-9, "87.70 is 54% of the way from 85 to 90"); a.eq(strikeSlot(k, 90), 2); a.eq(strikeSlot(k, 95), 2.5, "a wider step");
    a.eq(strikeSlot(k, 70), 0); a.eq(strikeSlot(k, 80), 0); a.eq(strikeSlot(k, 140), 3); a.eq(strikeSlot([85], 90), 0); a.eq(strikeSlot(k, NaN), 0);
  });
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
    // Reference sanity for q=0, S=100, K=100, T=1, r=0.05, sigma=0.20:
    //   European BSM: C ≈ 10.4506, P ≈ 5.5735
    //   American Bjerksund-Stensland (2002): C = 10.4506 (q=0 -> never early exercise), P ≈ 6.0450 (> European)
    a.near(M.bsPrice(100, 100, 1, 0.05, 0, 0.20, "call"), 10.4506, 0.005, "ATM 1y American call (q=0) reference");
    a.near(M.bsPrice(100, 100, 1, 0.05, 0, 0.20, "put", eu), 5.5735, 0.005, "ATM 1y European put reference");
    const amPut = M.bsPrice(100, 100, 1, 0.05, 0, 0.20, "put");
    a.near(amPut, 6.0450, 0.01, "ATM 1y American put (BS2002) reference");
    a.ok(amPut > 5.5735 + 0.4, "American put includes substantial early-exercise premium");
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

  t.test("optlab impliedVol: accurate round-trips for American BS2002 and European BSM, null outside bounds", a => {
    const S = 200, T = 0.25, r = 0.04, q = 0.01;
    for(const american of [true, false]){
      for(const kind of ["call", "put"]){
        for(const K of [170, 200, 230]){
          for(const sig of [0.15, 0.35, 0.85]){
            const px = M.bsPrice(S, K, T, r, q, sig, kind, { american });
            const intr = M.intrinsicValue(S, K, kind);
            const solved = M.impliedVol(px, S, K, T, r, q, kind, { american });
            if(american && px <= intr + 1e-7){
              // Optimal immediate exercise: price sits flat at intrinsic, so IV is not uniquely invertible
              a.eq(solved, null, `AM ${kind} K=${K} sig=${sig} at intrinsic returns null`);
              continue;
            }
            a.ok(solved != null, `solved ${american ? "AM" : "EU"} ${kind} K=${K} sig=${sig}`);
            a.near(solved, sig, 1e-4, `round-trip ${american ? "AM" : "EU"} ${kind} K=${K} sig=${sig}`);
          }
        }
      }
    }
    a.eq(M.impliedVol(0, S, 200, T, r, q, "call"), null);
    a.eq(M.impliedVol(1, S, 150, T, r, q, "call"), null, "below intrinsic");
    a.eq(M.impliedVol(5, S, 200, 0, r, q, "call"), null, "zero time");
  });

  t.test("optlab Bjerksund-Stensland (2002): bivariateNcdf identities & American pricing vs 500-step CRR tree", a => {
    // bivariateNcdf symmetry & boundary checks
    a.near(M.bivariateNcdf(0, 0, 0), 0.25, 1e-6, "rho=0 quadrant");
    a.near(M.bivariateNcdf(0, 0, 0.5), 1 / 3, 1e-5, "rho=0.5 exact 1/3");
    a.near(M.bivariateNcdf(0, 0, -0.5), 1 / 6, 1e-5, "rho=-0.5 exact 1/6");
    a.near(M.bivariateNcdf(0.4, -0.3, 0.786), M.bivariateNcdf(-0.3, 0.4, 0.786), 1e-7, "symmetry");
    a.near(M.bivariateNcdf(0.5, 0.2, 0.98), M.bivariateNcdf(0.2, 0.5, 0.98), 1e-5, "high-rho symmetry");
    a.near(M.bivariateNcdf(0.5, 0.2, 1), M.ncdf(0.2), 1e-7, "rho=+1 limit");
    a.near(M.bivariateNcdf(0.5, 0.2, -1), Math.max(0, M.ncdf(0.5) + M.ncdf(0.2) - 1), 1e-7, "rho=-1 limit");
    a.ok(M.bivariateNcdf(0.3, 0.3, 0.98) < M.bivariateNcdf(0.3, 0.3, 1) && M.bivariateNcdf(0.3, 0.3, 0.98) > M.bivariateNcdf(0.3, 0.3, 0.9), "high-rho monotone");

    const crrAm = (S, K, T, r, q, sig, kind, N = 500) => {
      const dt = T / N, u = Math.exp(sig * Math.sqrt(dt)), d = 1 / u;
      const p = (Math.exp((r - q) * dt) - d) / (u - d), df = Math.exp(-r * dt);
      const vals = new Float64Array(N + 1);
      for(let i = 0; i <= N; i++){
        const st = S * Math.pow(u, N - i) * Math.pow(d, i);
        vals[i] = kind === "put" ? Math.max(0, K - st) : Math.max(0, st - K);
      }
      for(let step = N - 1; step >= 0; step--){
        for(let i = 0; i <= step; i++){
          const st = S * Math.pow(u, step - i) * Math.pow(d, i);
          const ex = kind === "put" ? Math.max(0, K - st) : Math.max(0, st - K);
          vals[i] = Math.max(ex, df * (p * vals[i] + (1 - p) * vals[i + 1]));
        }
      }
      return vals[0];
    };

    const cases = [
      ["ATM Put q=0 1y", 100, 100, 1.0, 0.05, 0.0, 0.20, "put", 0.05],
      ["OTM Put q=0 30d high IV", 87.46, 75, 30 / 365, 0.045, 0.0, 0.82, "put", 0.015],
      ["ATM Put q=0.03 6m", 100, 100, 0.5, 0.05, 0.03, 0.30, "put", 0.02],
      ["Short 7d ITM Put", 95, 100, 7 / 365, 0.05, 0.0, 0.40, "put", 0.015],
      ["ITM Put high r 1y", 90, 100, 1.0, 0.10, 0.02, 0.20, "put", 0.03],
      ["ATM Call q=0.05 1y", 100, 100, 1.0, 0.04, 0.05, 0.25, "call", 0.025],
      ["ITM Call q=0.08 1y", 120, 100, 1.0, 0.04, 0.08, 0.25, "call", 0.04],
      ["BS02 Paper Call q=0.12 T=0.25", 100, 100, 0.25, 0.08, 0.12, 0.20, "call", 0.02],
    ];
    for(const [label, S, K, T, r, q, sig, kind, tol] of cases){
      const b2 = M.bs2002Price(S, K, T, r, q, sig, kind);
      const eu = M.bsPrice(S, K, T, r, q, sig, kind, { americanFloor: false });
      const intr = M.intrinsicValue(S, K, kind);
      const tree = crrAm(S, K, T, r, q, sig, kind, 500);
      a.ok(b2 >= eu - 1e-9 && b2 >= intr - 1e-9, `${label}: BS2002 >= European & intrinsic`);
      a.near(b2, tree, tol, `${label}: BS2002 (${b2.toFixed(4)}) vs CRR500 (${tree.toFixed(4)})`);
    }

    // Edge cases: zero rate/div, 5y negative carry, high IV, immediate early exercise
    const edges = [
      M.bs2002Price(100, 100, 1.0, 0, 0, 0.25, "put"),
      M.bs2002Price(100, 100, 5.0, 0.02, 0.08, 0.30, "call"),
      M.bs2002Price(100, 100, 0.5, 0.05, 0.0, 1.50, "put"),
      M.bs2002Price(50, 100, 0.5, 0.08, 0.0, 0.25, "put"),
      M.bs2002Price(150, 100, 0.5, 0.04, 0.06, 0.30, "call"),
    ];
    a.ok(edges.every(v => Number.isFinite(v) && v >= 0), "edge cases produce finite non-negative prices");
    a.eq(edges[3], 50, "deep-ITM American put exercises immediately at intrinsic");
    a.eq(edges[4], 50, "deep-ITM high-div American call exercises immediately at intrinsic");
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
    // no quote: from the chain's curve, in order with its neighbours, never the old trade itself
    const px = k => byK.get(k).call.price;
    for(const k of [200, 205, 210]) a.eq(byK.get(k).call.src, "est");
    a.ok(px(195) > px(200) && px(200) > px(205) && px(205) > px(210) && px(210) > 0, [195, 200, 205, 210].map(px).join());
    a.ok(px(195) - px(200) < 5 && px(200) - px(205) < 5);
    // too few contracts for a curve: this session's own trade, and nothing from another day; neither is recommended on
    const few = structuredClone(raw), fo = few.optionChain.result[0].options[0]; fo.calls = fo.calls.slice(1, 3); fo.puts = [];
    const fk = new Map(M.parseLabChain(few, { r: 0.045, nowMs: NOW_MS }).rows.map(r => [r.strike, r.call]));
    a.eq(fk.get(200).src, "last"); a.eq(fk.get(200).price, 5.0); a.eq(fk.get(205).src, "model"); a.ok(fk.get(205).price !== 2.2);
    a.ok(!fk.get(200).ok && !fk.get(205).ok);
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

  t.test("optlab impliedMoveForChain & defaultSentimentTarget match OptionStrat ±1σ / ±2σ formula", a => {
    const off = -5 * 3600;
    const exp33 = NOW_S + 33 * 86400;
    const exp26 = NOW_S + 26 * 86400;
    const hiIv = { spot: 87.46, atmIv: 0.82, expiry: exp33, off };
    const hiNow = M.expiryClose(exp33, off) - 33 * 86400;
    const hiBull = O.defaultSentimentTarget("bullish", 87.46, hiIv, { expiry: exp33, nowTs: hiNow });
    const hiVBull = O.defaultSentimentTarget("very-bullish", 87.46, hiIv, { expiry: exp33, nowTs: hiNow });
    const hiVBear = O.defaultSentimentTarget("very-bearish", 87.46, hiIv, { expiry: exp33, nowTs: hiNow });
    const hiNeut = O.defaultSentimentTarget("neutral", 87.46, hiIv, { expiry: exp33, nowTs: hiNow });
    const hiDir = O.defaultSentimentTarget("directional", 87.46, hiIv, { expiry: exp33, nowTs: hiNow });
    a.near(hiBull.pct, 0.2465, 0.005, "SNDK 33d 82% IV Bullish ≈ +25%");
    a.near(hiVBull.pct, 0.493, 0.005, "SNDK 33d 82% IV Very Bullish ≈ +49%");
    a.near(hiVBear.pct, -0.493, 0.005, "SNDK 33d 82% IV Very Bearish ≈ -49%");
    a.eq(hiNeut.targetPrice, 87.46); a.eq(hiNeut.pct, 0);
    a.near(hiDir.expectedMove, hiBull.move, 0.05);
    a.eq(O.formatOptMovePct(0.031), "+3.1%");
    a.eq(O.formatOptMovePct(-0.062), "-6.2%");
    a.eq(O.formatOptMovePct(0.2465), "+25%");
    a.eq(O.formatOptMovePct(0.2465, { plusMinus: true }), "±25%");

    const loIv = { spot: 740.21, atmIv: 0.116, expiry: exp26, off };
    const loNow = M.expiryClose(exp26, off) - 26 * 86400;
    const loBull = O.defaultSentimentTarget("bullish", 740.21, loIv, { expiry: exp26, nowTs: loNow });
    const loVBull = O.defaultSentimentTarget("very-bullish", 740.21, loIv, { expiry: exp26, nowTs: loNow });
    a.near(loBull.pct, 0.031, 0.002, "SPY 26d 11.6% IV Bullish ≈ +3.1%");
    a.near(loVBull.pct, 0.062, 0.002, "SPY 26d 11.6% IV Very Bullish ≈ +6.2%");

    // Verify exact OptionStrat sentiment archetypes (ratio backspreads & inverse condor/fly)
    const ch = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.82 });
    const e1 = ch.expiries[3];
    const c1 = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.82, expiry: e1, expiries: ch.expiries });
    const map = new Map([[e1, c1]]);
    const vbCards = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "very-bullish", nowTs: NOW_S });
    a.ok(vbCards.some(c => c.key === "call-ratio-backspread"), "very-bullish includes Call Ratio Backspread");
    const vbeCards = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "very-bearish", nowTs: NOW_S });
    a.ok(vbeCards.some(c => c.key === "put-ratio-backspread"), "very-bearish includes Put Ratio Backspread");
    const dirCards = O.recommendStrategies(map, { primaryExpiry: e1, spot: 87.5, sentiment: "directional", nowTs: NOW_S });
    a.ok(dirCards.some(c => c.strategy.name === "Inverse Iron Butterfly" || c.strategy.name === "Inverse Iron Condor"), "directional includes Inverse Iron Butterfly / Condor");
  });

  t.test("optlab American pricing: never under European or intrinsic, continuous and monotonic across the exercise boundary, IV round-trips", a => {
    const K = 100, step = 0.5;
    for(const [T, sig, r, q] of [[0.25, 0.20, 0.05, 0], [1, 0.30, 0.05, 0.03], [30 / 365, 0.40, 0.045, 0.08], [2, 0.15, 0.06, 0.01], [1, 0.05, 0.10, 0]]){
      for(const kind of ["call", "put"]){
        let prev = null;
        for(let S = 60; S <= 180; S += step){
          const at = `${kind} S=${S} T=${T} sig=${sig} r=${r} q=${q}`;
          const p = M.bsPrice(S, K, T, r, q, sig, kind);
          a.ok(p >= M.bsPrice(S, K, T, r, q, sig, kind, { american: false }) - 1e-9, `${at}: at least the European price`);
          a.ok(p >= M.intrinsicValue(S, K, kind) - 1e-9, `${at}: at least intrinsic`);
          const move = prev == null ? 0 : kind === "put" ? prev - p : p - prev;
          a.ok(move >= -1e-6 && move <= step * 1.02, `${at}: no step the wrong way or larger than the underlying's (${move})`);
          prev = p;
          const d = M.bsGreeks(S, K, T, r, q, sig, kind).delta;
          a.ok(kind === "put" ? d >= -1 && d <= 0 : d >= 0 && d <= 1, `${at}: delta ${d}`);
          const iv = M.impliedVol(p, S, K, T, r, q, kind);
          if(p > M.intrinsicValue(S, K, kind) + 1e-5 && iv != null) a.near(M.bsPrice(S, K, T, r, q, iv, kind), p, 1e-5, `${at}: IV reprices`);
        }
      }
    }
    // Here the exercise trigger sits at the strike itself: the price just past it used to drop to intrinsic (0)
    a.ok(M.bsPrice(100, 100, 1, 0.10, 0, 0.05, "put") > 0.01, "low-volatility at-the-money put keeps its European value");
  });

  t.test("optlab theta: a one-day American put decays at the instantaneous rate, like the analytical call", a => {
    const args = [100, 100, 1 / 365, 1e-4, 0, 0.30];
    const am = M.bsGreeks(...args, "put").theta, eu = M.bsGreeks(...args, "put", { american: false }).theta;
    a.near(am / eu, 1, 0.01, "put theta");
    a.near(am / M.bsGreeks(...args, "call").theta, 1, 0.02, "put and call alike without rates to speak of");
  });

  t.test("optlab templates: strikes keep each template's order on any chain, or the template is refused", a => {
    // Leg indexes from the lowest strike to the highest
    const order = { "bull-call-spread": [0, 1], "bull-put-spread": [1, 0], "bear-put-spread": [1, 0], "bear-call-spread": [0, 1],
      "iron-condor": [0, 1, 2, 3], "reverse-iron-condor": [0, 1, 2, 3], "jade-lizard": [0, 1, 2], "short-strangle": [0, 1], "long-strangle": [0, 1],
      "risk-reversal": [0, 1], collar: [1, 2], pmcc: [0, 1], pmcp: [1, 0], "bull-call-ladder": [0, 1, 2], "call-ratio-backspread": [0, 1],
      "put-ratio-backspread": [1, 0], "long-call-butterfly": [0, 1, 2], "long-put-butterfly": [0, 1, 2], "broken-wing-put-fly": [0, 1, 2] };
    for(const iv of [0.06, 0.20, 0.90]){
      const base = M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv }), [e1, , , e2] = base.expiries;
      const map = new Map([e1, e2].map(expiry => [expiry, M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv, expiry, expiries: base.expiries })]));
      for(const [id, idx] of Object.entries(order)){
        const st = M.buildTemplate(id, map, { primaryExpiry: e1, farExpiry: e2, spot: 500 });
        a.ok(st, `${id} built at IV ${iv}`);
        const ks = idx.map(i => st.legs[i].strike);
        a.ok(ks.every((k, i) => i === 0 || k > ks[i - 1]), `${id} at IV ${iv}: ${ks.join(" < ")}`);
      }
      // Without a later expiration a calendar would be a vertical or nothing
      for(const tpl of M.STRATEGIES.filter(s => s.multiExpiry)){
        a.eq(M.buildTemplate(tpl.id, map, { primaryExpiry: e2, farExpiry: e2, spot: 500 }), null, `${tpl.id} on the last expiration`);
        const st = M.buildTemplate(tpl.id, map, { primaryExpiry: e1, spot: 500 });
        a.ok(st.legs.some(l => l.expiry === e1) && st.legs.some(l => l.expiry === e2), `${tpl.id} spans both`);
      }
      const near = map.get(e1), thin = n => new Map([[e1, { ...near, rows: near.rows.slice(17, 17 + n) }]]);
      a.eq(M.buildTemplate("iron-condor", thin(3), { primaryExpiry: e1, spot: 500 }), null, "three strikes make no condor");
      a.eq(M.buildTemplate("bull-call-spread", thin(1), { primaryExpiry: e1, spot: 500 }), null, "one strike makes no vertical");
      const [lo, hi] = M.buildTemplate("bull-call-spread", thin(2), { primaryExpiry: e1, spot: 500 }).legs;
      a.ok(lo.side > 0 && hi.side < 0 && lo.strike < hi.strike, "two strikes make one the right way round");
      a.eq(M.buildTemplate("long-straddle", thin(1), { primaryExpiry: e1, spot: 500 }).legs.length, 2);
      a.eq(M.buildTemplate("long-call", thin(0), { primaryExpiry: e1, spot: 500 }), null, "no strikes");
    }
  });

  t.test("optlab date axis: Now and Exp are always separate columns; days to expiry are the exchange's calendar days", a => {
    const off = -5 * 3600, MON = Date.UTC(2026, 11, 28) / 1000;    // NOW_S is the Saturday before
    const mon = M.buildDateAxis(NOW_S, MON, off);
    a.eq(mon.map(c => c.sub).join(), "2d,Exp"); a.eq(mon[0].label, "Now"); a.eq(mon[0].isExp, false);
    a.eq(mon[1].isExp, true); a.eq(mon[1].ts, M.expiryClose(MON, off));
    a.eq(M.buildDateAxis(NOW_S, MON + 86400, off).map(c => c.sub).join(), "3d,1d,Exp");
    const long = M.buildDateAxis(NOW_S, MON + 116 * 86400, off, 18);
    a.eq(long.length, 18); a.ok(long.every((c, i) => i === 0 || c.ts > long[i - 1].ts), "in order, none twice");
    // Monday 20:00 in New York: Tuesday's expiry is a day away, not 0DTE
    const eve = (MON + 86400 + 3600) * 1000;
    a.eq(M.dteLabel(MON + 86400, off, eve), "1d"); a.eq(M.dteLabel(MON, off, eve), "0d"); a.eq(M.dteLabel(MON - 86400, off, eve), "0d");
    a.eq(M.groupExpiriesByMonth([MON, MON + 86400], off, eve)[0].days.map(d => d.dte).join(), "0,1");
  });

  t.test("optlab dates: no market holiday is a column of the table or an expiration of a simulated chain", a => {
    const off = -5 * 3600, day = (y, m, d) => Date.UTC(y, m - 1, d) / 1000, iso = e => new Date(e * 1000).toISOString().slice(0, 10), at = day(2026, 12, 31) + 21 * 3600;
    const cols = M.buildDateAxis(at, day(2027, 1, 29), off, 30).map(c => iso(c.ts + off));
    a.ok(!cols.includes("2027-01-01") && !cols.includes("2027-01-18") && cols.includes("2027-01-19"), cols.join());
    const exps = M.upcomingFridays((day(2026, 12, 30) + 18 * 3600) * 1000, 8, off).map(iso);
    a.ok(!exps.includes("2027-01-01") && exps.includes("2026-12-31"), "the day before New Year's: " + exps.join());
    const spring = M.upcomingFridays((day(2027, 3, 15) + 18 * 3600) * 1000, 8, off).map(iso);
    a.ok(!spring.includes("2027-03-26") && spring.includes("2027-03-25"), "Good Friday's are the Thursday's: " + spring.join());
  });

  t.test("optlab expired legs: one is counted at its exercise value of its own day, whatever the stock does later; the trade's horizon is the next live expiration", a => {
    const now = NOW_S, near = Math.floor(now / 86400) * 86400 - 8 * 86400, far = near + 43 * 86400, leg = (side, expiry, price, o = {}) => ({ id: "l" + expiry, kind: "call", side, qty: 1, strike: 85, expiry, price, iv: 0.9, ivOffset: 0, enabled: true, ...o });
    const st = { symbol: "SNDK", legs: [leg(-1, near, 3, { settled: 88.2 }), leg(1, far, 8)], rate: 0, divYield: 0, commission: 0, showOnChart: true };
    const s = M.strategySummary(st, { spot: 84, chanceIv: 0.9, nowTs: now });
    a.eq(s.horizonExpiry, far); a.near(s.maxLoss, -820, 1, "paid 8 - 3 = $500, and 88.20 - 85 = $320 on the short one"); a.eq(s.breakevens.length, 1); a.near(s.breakevens[0], 93.2, 0.01);
    const T = (M.expiryClose(far, -18000) - now) / (365 * 86400), sd = 0.9 * Math.sqrt(T), z = (Math.log(93.2 / 84) + sd * sd / 2) / sd;
    a.near(s.pop, 1 - M.ncdf(z), 1e-3, "the chance of that (was: 100%)");
    a.ok(!M.strategyChartLevels(st, s).some(l => /−1/.test(l.title)), "the expired one draws no line");
  });

  t.test("optlab expired legs: shares called away, sold or bought back at a strike stay at that day's price; the others go on with the stock", a => {
    const day = Math.floor(NOW_S / 86400) * 86400 - 8 * 86400, sh = (qty, side = 1) => ({ kind: "stock", side, qty, strike: null, expiry: null, price: 100 });
    const op = (kind, side, strike, price, settled, qty = 1, expiry = day) => ({ kind, side, qty, strike, expiry, price, settled, iv: 0.3, ivOffset: 0 });
    const sum = legs => M.strategySummary({ symbol: "X", legs, rate: 0, divYield: 0, commission: 0 }, { spot: 150, nowTs: NOW_S }), at = (legs, S = 150) => M.evalStrategy({ legs, rate: 0, divYield: 0 }, S, NOW_S).pnl;
    const cc = [sh(100), op("call", -1, 100, 5, 120)];
    for(const S of [60, 150]) a.near(at(cc, S), 500, 1e-6, `covered call called away at 100, the stock now ${S} (was: +3,500 at 150)`);
    a.near(sum(cc).maxProfit, 500, 1e-6); a.near(sum(cc).maxLoss, 500, 1e-6); a.eq(sum(cc).now.delta, 0);
    a.near(at([sh(200), op("call", -1, 100, 5, 120)]), 5500, 1e-6, "one call takes 100 of 200 shares"); a.eq(sum([sh(200), op("call", -1, 100, 5, 120)]).now.delta, 100);
    a.near(at([sh(100), op("call", -1, 100, 5, 95)]), 5500, 1e-6, "one that ended worthless takes none");
    a.near(at([sh(100, -1), op("put", -1, 100, 5, 80)]), 500, 1e-6, "covered put: the short is closed at 100");
    a.near(at([sh(100), op("put", 1, 95, 2, 80)]), -700, 1e-6, "protective put: sold at 95");
    a.near(at([sh(100, -1), op("call", 1, 105, 2, 120)]), -700, 1e-6, "a short closed by its call at 105");
    a.near(at([op("put", -1, 100, 5, 80)]), -1500, 1e-6, "cash-secured put: 20 under the strike, 5 received");
    a.near(at([sh(100), op("call", -1, 100, 5, 120), op("call", 1, 110, 2, 120)]), 4300, 1e-6, "the long call brings the shares the short one takes");
    a.near(at([sh(100), op("call", -1, 100, 5, 120), op("call", -1, 130, 1, 140, 1, day + 7 * 86400)]), 500 + 100 - 1000, 1e-6, "gone with the first call: the second has none to take");
  });

  t.test("optlab breakevens: a stretch at zero P&L gives its edges, no active legs give none", a => {
    const expiry = M.upcomingFridays(NOW_MS, 3)[2];
    const leg = (kind, side, strike, price, o = {}) => ({ id: kind + strike, kind, side, qty: 1, strike, expiry, price, iv: 0.3, ivOffset: 0, enabled: true, ...o });
    const sum = legs => M.strategySummary({ legs, rate: 0.04, divYield: 0, commission: 0 }, { spot: 100, nowTs: NOW_S });
    const rr = [leg("put", -1, 95, 2), leg("call", 1, 105, 2)], rrSum = sum(rr);
    a.eq(rrSum.breakevens.join(), "95,105", "zero-cost risk reversal");
    a.eq(M.formatBreakevenText({ legs: rr }, rrSum, 100), "Above 105.00 (+5.0%)");
    a.near(rrSum.pop, 1 - M.logNormalCdf(105, 100, rrSum.T, 0.04, 0, 0.3), 1e-6, "zero is not a profit");
    a.eq(sum([leg("call", 1, 100, 0)]).breakevens.join(), "100", "flat from zero up to the strike: one edge");
    a.eq(sum([leg("call", 1, 100, 2), leg("call", -1, 100, 2)]).breakevens.length, 0, "nothing is ever made or lost");
    a.eq(sum([]).breakevens.length, 0); a.eq(sum([leg("call", 1, 100, 2, { enabled: false })]).breakevens.length, 0);
    const plain = sum([leg("call", 1, 100, 2.5)]).breakevens;
    a.eq(plain.length, 1); a.near(plain[0], 102.5, 1e-3, "an ordinary crossing");
  });

  t.test("optlab optimizer: neutral widths follow volatility and time; an expiration that is not loaded gives nothing", a => {
    const exps = M.syntheticChain("SPY", 500, { nowMs: NOW_MS }).expiries;
    const width = (iv, expiry) => {
      const map = new Map([[expiry, M.syntheticChain("SPY", 500, { nowMs: NOW_MS, iv, expiry, expiries: exps })]]);
      const card = O.recommendStrategies(map, { primaryExpiry: expiry, spot: 500, sentiment: "neutral", nowTs: NOW_S, balance: 1 }).find(c => c.key === "short-strangle");
      return card.strategy.legs[1].strike - card.strategy.legs[0].strike;
    };
    a.ok(width(0.80, exps[1]) > 1.5 * width(0.20, exps[1]), "wider at four times the volatility");
    a.ok(width(0.30, exps[7]) > 1.5 * width(0.30, exps[1]), "wider with months to go");
    const ch = M.syntheticChain("SPY", 500, { nowMs: NOW_MS, expiry: exps[1], expiries: exps }), map = new Map([[exps[1], ch]]);
    const neutral = O.defaultSentimentTarget("neutral", 500, ch, { nowTs: NOW_S });
    a.eq(neutral.expectedMove, 0); a.eq(neutral.targetPrice, 500); a.near(neutral.move, O.impliedMoveForChain(ch, { nowTs: NOW_S }).move, 1e-9);
    a.eq(O.recommendStrategies(map, { primaryExpiry: exps[2], spot: 500, nowTs: NOW_S }).length, 0, "recommendations");
    a.eq(O.optimizeStrategies(map, { primaryExpiry: exps[2], spot: 500, targetPrice: 520, nowTs: NOW_S }).length, 0, "scan");
    a.ok(O.recommendStrategies(map, { spot: 500, nowTs: NOW_S }).every(c => c.strategy.legs.every(l => l.kind === "stock" || l.expiry === exps[1])), "none asked for: the nearest");
  });

  t.test("optlab simulated chains: usable at any price level", a => {
    for(const spot of [0.00001234, 0.14, 1.2, 3, 87.5]){
      const ch = M.syntheticChain("COIN", spot, { nowMs: NOW_MS, iv: 0.8 }), ks = ch.rows.map(r => r.strike), map = new Map([[ch.expiry, ch]]);
      a.ok(ks.filter(k => k < spot).length >= 4 && ks.filter(k => k > spot).length >= 4, `${spot}: strikes on both sides (${ks.join()})`);
      a.eq(new Set(ks).size, ks.length, `${spot}: strikes distinct`);
      a.ok(ch.rows.every(r => M.contractAt(ch, r.strike, "call") === r.call), `${spot}: a strike finds its own contract`);
      a.ok(ch.rows.every(r => r.call.ask > r.call.bid && r.call.bid > 0), `${spot}: quotes`);
      const st = M.buildTemplate("long-call", map, { spot }), sum = M.strategySummary(st, { spot, nowTs: NOW_S });
      a.ok(st.legs[0].price > 0, `${spot}: entry price`);
      a.eq(sum.breakevens.length, 1, `${spot}: one breakeven`);
      a.near(sum.breakevens[0], st.legs[0].strike + st.legs[0].price, spot * 1e-3, `${spot}: breakeven`);
      const mat = M.buildMatrix(st, { spot, nowTs: NOW_S, rangePct: 0.03, rowCount: 41, colCount: 3, summary: sum });
      a.eq(new Set(mat.prices).size, 41, `${spot}: heatmap price rows distinct`);
      const curves = M.buildCurves(st, { spot, nowTs: NOW_S, samples: 20, summary: sum });
      a.ok(curves.lo > 0 && curves.lo < spot && curves.hi > spot, `${spot}: curve range`);
      a.ok(O.recommendStrategies(map, { spot, sentiment: "bullish", nowTs: NOW_S }).length > 0, `${spot}: recommendations`);
      a.near(M.impliedVol(M.bsPrice(spot, spot * 1.05, 0.1, 0.04, 0, 0.5, "put"), spot, spot * 1.05, 0.1, 0.04, 0, "put"), 0.5, 1e-3, `${spot}: IV`);
    }
  });

  t.test("optlab strikes in words keep their quarters; one quantity limit", a => {
    const leg = (kind, side, strike) => ({ kind, side, qty: 1, strike, enabled: true });
    a.eq([17.25, 17.75, 352.5, 75].map(k => M.fmtLegShort(leg("call", 1, k))).join(), "+1 17.25C,+1 17.75C,+1 352.5C,+1 75C");
    a.eq(M.fmtLegsEnglish([leg("put", 1, 17.75), leg("put", -1, 22.25)]), "Buy 17.75P, Sell 22.25P");
    a.eq(M.fmtLegsEnglish([leg("put", -1, 12.25)], { templateId: "cash-secured-put" }), "Sell 12.25P, Have cash to buy shares if assigned");
    a.eq([0.055, 0.0000125, 0.5].map(M.strikeLabel).join(), "0.055,0.0000125,0.5");
    a.eq(M.MAX_LEG_QTY, 10000);
    a.eq(M.cleanLeg({ kind: "stock", side: 1, qty: 99999, price: 1 }).qty, M.MAX_LEG_QTY);
  });

  t.test("optlab collateral: the greater side plus the other's premium, longs offset shorts, Builder and Optimizer agree", a => {
    const E = NOW_S + 30 * 86400, leg = (kind, side, strike, price, o = {}) => ({ kind, side, qty: 1, strike, expiry: E, price, enabled: true, ...o });
    const sc = leg("call", -1, 100, 4), sp = leg("put", -1, 100, 3);
    a.near(M.regTMargin([sc], 100), 2400, 1e-6, "short call: 20% of the price and its premium");
    a.near(M.regTMargin([sc, sp], 100), 2700, 1e-6, "straddle: the call's 2400 and the put's premium");
    a.near(M.regTMargin([leg("call", -1, 110, 1), leg("put", -1, 100, 6)], 100), 2700, 1e-6, "the put side is the greater");
    a.near(M.regTMargin([sc, leg("call", 1, 105, 2)], 100), 500, 1e-6, "a spread needs its width");
    a.near(M.regTMargin([sc, leg("call", 1, 105, 2, { expiry: E - 7 * 86400 })], 100), 2400, 1e-6, "a long that expires first is no cover");
    a.near(M.regTMargin([sc, { kind: "stock", side: 1, qty: 100, price: 100 }], 100), 5000, 1e-6, "covered by shares");
    a.near(M.regTMargin([sc, { ...sp, enabled: false }], 100), 2400, 1e-6, "an excluded leg does not count");

    const ch = M.syntheticChain("SNDK", 87.5, { nowMs: NOW_MS, iv: 0.55 }), map = new Map([[ch.expiry, ch]]);
    for(const s of O.SENTIMENTS){
      const cards = O.recommendStrategies(map, { spot: 87.5, sentiment: s.id, nowTs: NOW_S });
      for(const c of cards){
        const built = M.strategySummary(M.cleanStrategy(c.strategy), { spot: 87.5, nowTs: NOW_S, evalTs: NOW_S });
        a.near(built.collateral, c.riskAmount, 1e-6, `${s.id}/${c.key}: opened in the Builder`);
      }
      const short = cards.find(c => c.key === "short-put"), secured = cards.find(c => c.key === "cash-secured-put");
      if(s.id === "bullish") a.ok(short && secured && secured.strategy.margin === undefined && short.strategy.margin === true, "a short put is held on margin, a secured one is not");
    }
  });

  t.test("optlab parseLabChain: IV solved at a given reference time keeps a closed market's entries at ~$0 at Now", a => {
    const expiry = M.upcomingFridays(NOW_MS, 3)[1], quoteAt = NOW_S - 18 * 3600, now = NOW_S + 86400;
    const raw = { optionChain: { result: [{ underlyingSymbol: "AAPL", expirationDates: [expiry],
      quote: { symbol: "AAPL", regularMarketPrice: 200, regularMarketTime: quoteAt, marketState: "CLOSED", gmtOffSetMilliseconds: -5 * 3600000 },
      options: [{ expirationDate: expiry, calls: [{ strike: 200, bid: 9.8, ask: 10.2, lastPrice: 10, lastTradeDate: quoteAt, impliedVolatility: 0.42, contractSize: "REGULAR" }], puts: [] }] }] } };
    const pnlAtNow = (o, at) => {
      const ch = M.parseLabChain(raw, { r: 0.045, nowMs: now * 1000, ...o });
      return M.evalStrategy(M.buildTemplate("long-call", new Map([[expiry, ch]]), { primaryExpiry: expiry, spot: 200, rate: 0.045 }), 200, at ?? ch.refTs, { r: 0.045, q: 0 }).pnl;
    };
    a.eq(M.parseLabChain(raw, { nowMs: now * 1000 }).refTs, quoteAt, "by default the quote's own time");
    a.eq(M.parseLabChain(raw, { nowMs: now * 1000, refTime: now }).refTs, now);
    a.ok(pnlAtNow({}, now) < -1, "solved at the quote and valued now: the days between show as a loss");
    a.near(pnlAtNow({}), 0, 0.05, "valued at the chain's refTs");
    a.near(pnlAtNow({ refTime: now }, now), 0, 0.05, "solved at now, valued at now");
  });
};
