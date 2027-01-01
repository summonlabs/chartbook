/* Local: Options Lab flow (js/optlab-flow.js): quote side and sentiment, tags, volume prints, GEX, walls, gamma flip,
   max pain, filters and the watchlist scan's symbols. */
import * as F from "../js/optlab-flow.js";
import { syntheticChain } from "../js/optlab-model.js";

const DAY = 86400, OFF = -5 * 3600;
const D0 = Date.UTC(2026, 11, 28) / 1000;             // a Monday, as an expiration (midnight UTC)
const NOW = D0 + 15 * 3600;                           // 10:00 in New York that day
const con = (o = {}) => ({ bid: 1, ask: 2, last: 1.5, price: 1.5, iv: 0.3, gamma: 0.02, delta: 0.4, oi: 100, vol: 0, tradedToday: true, ...o });
const chain = (rows, o = {}) => ({ symbol: "TEST", spot: 100, off: OFF, expiry: D0, rows: rows.map(([strike, call, put]) => ({ strike, call: call ? con(call) : null, put: put ? con(put) : null })), ...o });
const find = (a, kind, strike) => a.rows.find(r => r.kind === kind && r.strike === strike);

export default t => {
  t.test("optlab flow: the last trade's side of the quote and its sentiment", a => {
    const side = (last, o = {}) => F.quoteSide({ bid: 1, ask: 2, last, ...o });
    a.eq([side(2), side(1.86), side(1.84), side(1.5), side(1.16), side(1.14), side(1)].join(), "ask,ask,mid,mid,mid,bid,bid");
    a.eq([side(2, { bid: null }), side(2, { ask: null }), side(null), side(2.5), side(0.5)].join(), "mid,mid,mid,ask,bid");
    a.eq([["call", "ask"], ["put", "bid"], ["put", "ask"], ["call", "bid"], ["call", "mid"], ["put", "mid"]].map(x => F.sideSentiment(...x)).join(),
      "bullish,bullish,bearish,bearish,neutral,neutral");
    const r = F.analyzeChainFlow([chain([[105, { vol: 10, last: 2 }, { vol: 20, last: 2 }], [95, { vol: 30, last: 1 }, { vol: 40, last: 1 }], [100, { vol: 5 }, null]])], { nowTs: NOW });
    a.near(r.bullPremium, (10 + 40) * 150); a.near(r.bearPremium, (20 + 30) * 150);
    a.near(r.callPremium, 45 * 150); a.near(r.putPremium, 60 * 150);
    a.eq([r.callVol, r.putVol, r.callOi, r.putOi].join(), "45,60,300,200");
    a.near(r.pcVolRatio, 60 / 45); a.near(r.pcOiRatio, 2 / 3);
  });

  t.test("optlab flow: row figures, Vol/OI and the tags at their limits; only traded contracts are listed", a => {
    const at = (expiry, call) => find(F.analyzeChainFlow([chain([[110, call, null]], { expiry })], { nowTs: NOW }), "call", 110);
    a.eq(at(D0, { vol: 0 }), undefined); a.eq(at(D0, { vol: null }), undefined);
    const r = at(D0, { vol: 150 });
    a.near(r.volOi, 1.5); a.near(r.premium, 22500); a.near(r.moneynessPct, 10); a.eq(r.otm, true);
    a.eq(r.tags.join(), "UNUSUAL,OTM,0DTE");
    a.eq(at(D0, { vol: 149 }).tags.join(), "OTM,0DTE", "Vol/OI under 1.5");
    a.eq(at(D0, { vol: 49, oi: 1 }).tags.join(), "OTM,0DTE", "volume under 50");
    a.eq(at(D0, { vol: 60, oi: 0 }).volOi, 60, "no open interest: the volume itself");
    a.eq(at(D0 + DAY, { vol: 10 }).dte, 1, "tomorrow is not 0DTE");
    a.ok(at(D0 + 7 * DAY, { vol: 10 }).tags.includes("WEEKLY") && !at(D0 + 8 * DAY, { vol: 10 }).tags.includes("WEEKLY"));
    a.ok(at(D0, { vol: 100, oi: 5000, price: 10 }).tags.includes("WHALE") && !at(D0, { vol: 99, oi: 5000, price: 10 }).tags.includes("WHALE"));
    const eve = F.analyzeChainFlow([chain([[110, { vol: 10 }, null]], { expiry: D0 + DAY })], { nowTs: D0 + DAY + 2 * 3600 });
    a.eq(eve.rows[0].dte, 1, "21:00 in New York: the days are the exchange's, not UTC's");
    const p = F.analyzeChainFlow([chain([[90, null, { vol: 5 }], [100, { vol: 5 }, { vol: 5 }], [110, null, { vol: 5 }]])], { nowTs: NOW });
    a.eq(p.rows.map(x => `${x.kind}${x.strike}${x.otm ? "o" : ""}`).join(), "put90o,call100,put100,put110");
    a.ok(at(D0, { vol: 5000 }).unusualScore > at(D0, { vol: 50 }).unusualScore);
    a.eq(at(D0, { vol: 150 }).unusualScore, r.unusualScore, "the same input, the same score");
  });

  t.test("optlab flow: todayOnly leaves out volume of an earlier session, its open interest still counts", a => {
    const ch = chain([[105, { vol: 500, tradedToday: false }, null], [110, { vol: 5 }, null]]);
    a.eq(F.analyzeChainFlow([ch], { nowTs: NOW }).rows.length, 2);
    const r = F.analyzeChainFlow([ch], { nowTs: NOW, todayOnly: true });
    a.eq(r.rows.map(x => x.strike).join(), "110"); a.eq(r.callOi, 200); a.eq(r.callVol, 5);
  });

  t.test("optlab flow: volume increments between scans; a first scan and a new expiration only set the baseline", a => {
    const scan = (vols, prevVols, more = []) => F.analyzeChainFlow([chain([[105, { vol: vols[0] }, { vol: vols[1] }]]), ...more], { nowTs: NOW, prevVols });
    const one = scan([100, 0], null);
    a.eq(one.prints.length, 0); a.eq(one.nextVols.get(`TEST|${D0}|call|105`), 100);
    const two = scan([130, 7], one.nextVols, [chain([[105, { vol: 900 }, null]], { expiry: D0 + 4 * DAY })]);
    a.eq(two.prints.map(p => `${p.kind}${p.deltaVol}`).join(), "call30,put7", "the largest premium first; a first trade counts");
    a.near(two.prints[0].deltaPremium, 30 * 150); a.eq(two.prints[0].at, NOW); a.eq(two.prints[0].key, `TEST|${D0}|call|105`);
    a.eq(two.nextVols.get(`TEST|${D0 + 4 * DAY}|call|105`), 900);
    const three = scan([130, 7], two.nextVols);
    a.eq(three.prints.length, 0); a.eq(three.nextVols.get(`TEST|${D0 + 4 * DAY}|call|105`), 900, "an expiration not scanned keeps its baseline");
    a.eq(one.nextVols.get(`TEST|${D0}|call|105`), 100, "the input map is not changed");
    const four = scan([20, 0], three.nextVols);
    a.eq(four.prints.length, 0, "a new session's lower volume is no print"); a.eq(four.nextVols.get(`TEST|${D0}|call|105`), 20);
  });

  t.test("optlab flow: GEX by strike and the walls", a => {
    const ch = chain([[110, { oi: 300 }, { oi: 0 }], [90, { oi: 0 }, { oi: 200 }], [100, { oi: 100 }, { oi: 50 }]]);
    const g = F.analyzeChainFlow(new Map([[D0, ch]]), { spot: 100, nowTs: NOW });
    const unit = 0.02 * 100 * 100 * 100 * 0.01;       // gamma * 100 shares * spot^2 * 1%
    a.eq(g.gexByStrike.map(x => x.strike).join(), "90,100,110");
    a.near(g.gexByStrike[0].netGex, -200 * unit); a.near(g.gexByStrike[1].callGex, 100 * unit); a.near(g.gexByStrike[1].putGex, -50 * unit);
    a.near(g.netGexTotal, 150 * unit); a.eq(g.callWall, 110); a.eq(g.putWall, 90);
    const two = F.analyzeChainFlow([ch, { ...ch, expiry: D0 + DAY }], { spot: 100, nowTs: NOW });
    a.near(two.netGexTotal, 300 * unit, 1e-6, "expirations add up");
    const calls = F.analyzeChainFlow([chain([[90, { oi: 10 }, null], [110, { oi: 10 }, null]])], { nowTs: NOW });
    a.eq(calls.gammaFlip, null); a.eq(calls.putWall, null);
  });

  t.test("optlab flow: the gamma flip is the price where all contracts' gamma, worked out again at that price, comes to nothing", a => {
    const Y = 365 * DAY, K = [70, 80, 90, 95, 100, 105, 110, 120, 130], exps = [D0 + 11 * DAY, D0 + 39 * DAY];
    const coi = { 100: 300, 105: 900, 110: 1500, 120: 1200, 130: 900 }, poi = { 70: 900, 80: 1400, 90: 1500, 95: 800, 100: 400 };
    const chs = exps.map(expiry => chain(K.map(k => [k, { oi: coi[k] || 0, iv: 0.4 }, { oi: poi[k] || 0, iv: 0.45 }]), { expiry, refTs: NOW }));
    const g = F.analyzeChainFlow(chs, { spot: 100, nowTs: NOW });
    // this file's own sum: normal density of d1 over S sigma sqrt(T), times open interest and S squared; puts against
    const total = S => chs.reduce((t, ch) => { const T = (ch.expiry + 21 * 3600 - NOW) / Y; return t + ch.rows.reduce((u, r) => u + [[r.call, 1], [r.put, -1]].reduce((v, [c, w]) => {
      const s = c.iv * Math.sqrt(T), d = Math.log(S / r.strike) / s + s / 2; return v + w * c.oi * Math.exp(-d * d / 2) / (S * s) * S * S; }, 0), 0); }, 0);
    const size = Math.abs(total(90)) + Math.abs(total(110));
    a.ok(total(90) < 0 && total(110) > 0, "fixture: it changes sign in between");
    a.ok(Math.abs(total(g.gammaFlip)) < 0.02 * size, `at ${g.gammaFlip}: ${(total(g.gammaFlip) / size).toFixed(3)} of it is left`);
    const calls = F.analyzeChainFlow([chain([[100, { oi: 500 }, null], [110, { oi: 500 }, null]], { refTs: NOW })], { spot: 100, nowTs: NOW });
    a.eq(calls.gammaFlip, null, "only calls: no such price");
  });

  t.test("optlab flow: max pain is the strike with the least payout, of the first expiration with open interest", a => {
    const ch = chain([[90, { oi: 10 }, { oi: 100 }], [95, { oi: 20 }, { oi: 60 }], [100, { oi: 50 }, { oi: 50 }], [105, { oi: 80 }, { oi: 10 }], [110, { oi: 100 }, { oi: 5 }]]);
    // at 100: calls 10*10 + 20*5, puts 10*5 + 5*10 = 300; at 95: 50 + 250 + 100 + 75 = 475; at 105: 150 + 200 + 250 + 25 = 625
    const p = F.maxPainOf(ch);
    a.eq(p.strike, 100); a.near(p.payout, 30000);
    const none = chain([[80, { oi: 0 }, { oi: null }]], { expiry: D0 - DAY });
    const r = F.analyzeChainFlow([ch, none], { nowTs: NOW });
    a.eq(r.maxPain, 100); a.eq(r.maxPainExpiry, D0); a.eq(F.maxPainOf(none), null);
  });

  t.test("optlab flow: chains of several symbols keep their own spot and give no strike-based figures; empty and simulated input", a => {
    const r = F.analyzeChainFlow([chain([[105, { vol: 5 }, null]]), chain([[105, { vol: 5 }, null]], { symbol: "OTHER", spot: 200 })], { spot: 100, nowTs: NOW });
    a.eq(r.rows.map(x => x.otm).join(), "true,false");
    a.eq([r.gexByStrike.length, r.callWall, r.putWall, r.gammaFlip, r.maxPain].join(), "0,,,,");
    for(const x of [undefined, new Map(), [null], [syntheticChain("BTCUSDC.P", 100, { nowMs: NOW * 1000 })]]){
      const e = F.analyzeChainFlow(x, { nowTs: NOW });
      a.eq([e.rows.length, e.pcVolRatio, e.pcOiRatio, e.callWall, e.gammaFlip, e.maxPain].join(), "0,,,,,");
    }
  });

  t.test("optlab flow: filters and sort orders", a => {
    const row = (key, o) => ({ key, premium: 20000, volOi: 1, volume: 100, kind: "call", sentiment: "bullish", otm: true, dte: 3, unusualScore: 10, at: null, ...o });
    const rows = [row("a", { premium: 5000, volOi: 6, unusualScore: 30 }), row("b", { premium: 300000, kind: "put", sentiment: "bearish", dte: 20, unusualScore: 20, at: 50 }),
      row("c", { volume: 900, otm: false, sentiment: "neutral", at: 90 }), row("d", { volOi: 2 })];
    const ids = f => F.filterFlowRows(rows, f).map(r => r.key).join("");
    a.eq(ids(), "abcd"); a.eq(ids({ sort: "premium" }), "bcda"); a.eq(ids({ sort: "volOi" }), "adbc"); a.eq(ids({ sort: "volume" }), "cabd"); a.eq(ids({ sort: "recent" }), "cbad");
    a.eq(ids({ minPremium: 10000 }), "bcd"); a.eq(ids({ minVolOi: 2 }), "ad"); a.eq(ids({ kind: "put" }), "b"); a.eq(ids({ kind: "call" }), "acd");
    a.eq(ids({ sentiment: "bullish" }), "ad"); a.eq(ids({ sentiment: "bearish" }), "b"); a.eq(ids({ otmOnly: true }), "abd"); a.eq(ids({ maxDte: 7 }), "acd");
    a.eq(rows.map(r => r.key).join(""), "abcd", "the input keeps its order");
  });

  t.test("optlab flow: the watchlist scan's symbols", a => {
    a.eq(F.radarSymbols(["spy", "FRED:DGS10", "SNDKUSDC.P", "SNDK", "BTC-USD", "ES=F", "EURUSD=X", "SPY/QQQ", "^VIX"]).join(), "SPY,SNDK,^VIX");
    a.eq(F.radarSymbols("ABCDEFGHIJ".split("")).length, 10, "the whole list"); a.eq(F.radarSymbols(null).length, 0);
  });
};
