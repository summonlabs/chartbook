/* Local: Milestone 2 tests — 1s/tick streaming helpers. */
import { parseCandles, mergeLive } from "../js/candles.js";
import { foldTrades1s, foldTradesTick, seedTids, parseMessage, subminExcess, rangeAfterTrim, MAX_SUBMIN_BARS, SUBMIN_TRIM } from "../js/stream-model.js";
import { parseTrades } from "../js/hl-stream.js";
import { barTimeText, formatTickAxis } from "../js/timezone.js";
import { IV_MAIN, INTERVALS, normIvBar, editIvBar } from "../js/state.js";
import { mergeLiveBars, keepShown, barMoments } from "../js/history-model.js";
import { mergeRecord, joinCollected, collectedNow, fromOther } from "../js/bar-store-model.js";
import { tradedSince } from "../js/stream-model.js";
import { track, updateLast } from "../js/indicators.js";
import { kindOf, newInstance, calcOf, calcParamsOf, kindIds } from "../js/indicator-model.js";
import "../js/custom-indicators.js";
import { normPrefs, changedPrefs, PREF_DEFAULTS } from "../js/prefs.js";
import { chartCadence } from "../js/market.js";

export default t => {
  t.test("sub-minute intervals keep IV_MAIN intact while exposing 1s and tick", a => {
    a.eq(IV_MAIN.join(), "1m,5m,15m,30m,60m,1d,1wk,1mo");
    const ids = INTERVALS.map(x => x[1]);
    a.ok(ids.includes("1s") && ids.includes("tick"), "INTERVALS contains 1s and tick");
  });

  t.test("foldTrades1s aggregates trades into 1-second OHLCV bars", a => {
    const base = { time: 1700000000, ts: 1700000000, open: 100, high: 100, low: 100, close: 100, volume: 1 };
    const r = foldTrades1s(base, [
      { price: 101, size: 2, ts: 1700000000.2 },
      { price: 99, size: 3, ts: 1700000000.8 },
      { price: 102, size: 5, ts: 1700000001.1 },
      { price: 103, size: 4, ts: 1700000001.9 },
    ], null, () => 0);
    a.eq(r.bars.length, 2);
    a.eq(r.bars[0].high, 101); a.eq(r.bars[0].low, 99); a.eq(r.bars[0].close, 99); a.eq(r.bars[0].volume, 6);
    a.eq(r.bars[1].ts, 1700000001); a.eq(r.bars[1].open, 102); a.eq(r.bars[1].close, 103); a.eq(r.bars[1].volume, 9);
    a.eq(r.last.price, 103);
  });

  t.test("foldTradesTick & parseCandles(tick) keep monotonic indices with ms timestamps", a => {
    const parsed = parseCandles({
      meta: { symbol: "SNDKUSDC.P", gmtoffset: 0, tickTimes: [1700000000.123, 1700000000.456] },
      timestamp: [1, 2],
      indicators: { quote: [{ open: [87.1, 87.2], high: [87.1, 87.2], low: [87.1, 87.2], close: [87.1, 87.2], volume: [1, 2] }] },
    }, "tick");
    a.eq(parsed.length, 2);
    a.eq(parsed[0].time, 1); a.near(parsed[0].ts, 1700000000.123, 1e-6);
    a.eq(parsed[1].time, 2); a.near(parsed[1].ts, 1700000000.456, 1e-6);

    const folded = foldTradesTick(parsed[1], [
      { price: 87.3, size: 1.5, ts: 1700000000.456 },
      { price: 87.4, size: 2.0, ts: 1700000000.789 },
    ]);
    a.eq(folded.bars.length, 2);
    a.eq(folded.bars[0].time, 3);
    a.eq(folded.bars[1].time, 4);
    a.ok(barTimeText(folded.bars[1], "utc", () => 0, "tick").endsWith(".789"), "legend formats ms");
    a.ok(barTimeText(folded.bars[1], "exchange", () => 0, "tick", () => -18000).includes("17:13:20"), "the exchange's own time");
    a.ok(formatTickAxis(1700000000.789, "utc", () => 0, { ms: true }).endsWith(".789"), "axis formats ms");
    a.ok(barTimeText({ time: 1700000000, ts: 1700000000 }, "utc", () => 0, "1s").endsWith(":20"), "1s formats seconds");
  });

  t.test("a 1s bar keeps the volume its trades add up to, batch after batch", a => {
    const T = 1700000000, cs = [{ time: T, ts: T, open: 100, high: 100, low: 100, close: 100, volume: 1 }];
    const put = trades => mergeLive(cs, foldTrades1s(cs[cs.length - 1], trades, null, () => 0).bars);
    put([{ price: 101, size: 2, ts: T + 0.2 }]);
    a.eq(cs[0].volume, 3);
    put([{ price: 99, size: 4, ts: T + 0.6 }, { price: 98, size: 5, ts: T + 1.1 }]);
    a.eq(cs.map(b => b.volume).join(), "7,5"); a.eq(cs[0].low, 99); a.eq(cs[0].open, 100);
    put([{ price: 97, size: 1, ts: T + 1.9 }]);
    a.eq(cs[1].volume, 6);
  });

  t.test("the trades an answer was made of are not added again when the feed sends them on subscribing", a => {
    const T = 1700000000, meta = { symbol: "BTCUSDC.P", gmtoffset: 0, tickTimes: [T + 0.1, T + 0.5, T + 0.5], tickTids: [1, 2, 3] };
    const cs = parseCandles({ meta, timestamp: [1, 2, 3],
      indicators: { quote: [{ open: [9, 10, 10], high: [9, 10, 10], low: [9, 10, 10], close: [9, 10, 10], volume: [1, 1, 1] }] } }, "tick");
    a.eq(cs.map(b => b.tid).join(), "1,2,3");
    const feed = [{ price: 9, size: 1, ts: T + 0.1, tid: 1 }, { price: 10, size: 1, ts: T + 0.5, tid: 2 }, { price: 10, size: 1, ts: T + 0.5, tid: 3 },
                  { price: 10, size: 1, ts: T + 0.5, tid: 4 }];
    const seen = seedTids(cs, meta);
    const r = foldTradesTick(cs[2], feed, seen);
    a.eq(r.bars.map(b => `${b.time}:${b.tid}`).join(), "4:4", "the one trade that is new, of the same moment and price");
    a.eq(foldTradesTick(r.bars[0], feed, seen).bars.length, 0, "nor is that one, the next time");
    // 1s: the second the answer ended in
    const last = { time: T, ts: T, open: 9, high: 10, low: 9, close: 10, volume: 3 };
    const s = foldTrades1s(last, feed, meta, () => 0, seedTids([last], meta));
    a.eq(s.bars.length, 1); a.eq(s.bars[0].volume, 4);
    a.eq(foldTrades1s(last, [{ price: 9, size: 1, ts: T + 0.9 }], meta, () => 0, seedTids([last], meta)).bars[0].volume, 4, "a trade without an id is taken");
  });

  t.test("the limit of 1s and tick bars: nothing goes up to it, then a batch at once, the same bars in view", a => {
    a.eq(subminExcess(MAX_SUBMIN_BARS), 0);
    const drop = subminExcess(MAX_SUBMIN_BARS + 1);
    a.eq(MAX_SUBMIN_BARS + 1 - drop, MAX_SUBMIN_BARS - SUBMIN_TRIM);
    a.eq(JSON.stringify(rangeAfterTrim({ from: 2900, to: 3004 }, 301)), JSON.stringify({ from: 2599, to: 2703 }));
    a.eq(JSON.stringify(rangeAfterTrim({ from: 100, to: 200 }, 301)), JSON.stringify({ from: 0, to: 100 }), "bars that are gone: the oldest left, as wide");
    a.eq(rangeAfterTrim(null, 301), null);
  });

  t.test("parseTrades (Hyperliquid) and Coinbase parseMessage include trade size & tid", a => {
    const hl = parseTrades(JSON.stringify({
      channel: "trades",
      data: [{ coin: "BTC", px: "95100.5", sz: "0.25", time: 1700000000500, tid: 42 }],
    }));
    a.ok(hl && hl.key === "BTC|trades");
    a.eq(hl.trades[0].price, 95100.5); a.eq(hl.trades[0].size, 0.25); a.eq(hl.trades[0].tid, 42);
    a.near(hl.trades[0].ts, 1700000000.5, 1e-6);

    const cb = parseMessage(JSON.stringify({
      type: "ticker", product_id: "BTC-USD", price: "95000.00", last_size: "0.12", sequence: 7, trade_id: 99,
      time: "2026-12-27T12:00:00.250000Z",
    }));
    a.eq(cb.kind, "tick"); a.eq(cb.size, 0.12); a.eq(cb.tid, 99);
  });

  const T0 = 1700000000, sec = (n, v = 1, c = 100 + n) => ({ time: T0 + n, ts: T0 + n, open: c, high: c, low: c, close: c, volume: v });
  t.test("a 1s chart keeps the bars it collected under an answer that has only the newest", a => {
    const held = [sec(0), sec(1), sec(2)];
    a.ok(mergeLiveBars(held, [sec(1, 0)], "1s") === held, "a quote of a second held changes nothing");
    a.eq(mergeLiveBars(held, [sec(9, 0)], "1s").map(b => b.time - T0).join(), "0,1,2,9", "after a gap");
    a.eq(mergeLiveBars(held, [sec(1, 5), sec(3, 2)], "1s").map(b => `${b.time - T0}:${b.volume}`).join(), "0:1,1:5,2:1,3:2");
    const k = keepShown(held, {}, null, [sec(9, 0)], null, { meta: {}, timestamp: [T0 + 9], indicators: { quote: [{}] } }, "1s");
    a.eq(k.cs.length, 4, "through the chart's own merge");
  });

  t.test("collected bars on disk: joined with what another visit kept, a day old at most, ticks numbered on", a => {
    const tick = (n, ts, tid) => ({ time: n, ts, open: 1, high: 1, low: 1, close: 1 + n / 100, volume: 1, ...(tid ? { tid } : {}) });
    const rec = bars => ({ bars, meta: { regularMarketTime: bars[bars.length - 1].ts }, events: null, dataAt: 1, fetchedAt: 1 });
    const old = rec([tick(1, T0 + 1, 11), tick(2, T0 + 2, 12)]), now = rec([tick(1, T0 + 50, 13), tick(2, T0 + 50.5)]);
    const m = mergeRecord(old, now, "tick", T0 + 60);
    a.eq(m.bars.map(b => b.time).join(), "1,2,3,4"); a.eq(m.bars.map(b => b.ts - T0).join(), "1,2,50,50.5");
    a.eq(mergeRecord(m, rec(m.bars.slice()), "tick", T0 + 60).bars.length, 4, "written again: nothing twice");
    a.eq(mergeRecord(old, now, "tick", T0 + 86400 + 10).bars.length, 2, "yesterday's go");
    a.eq(mergeRecord(rec([sec(0), sec(1)]), rec([sec(5), sec(6)]), "1s", T0 + 60).bars.length, 4, "1s: two runs that do not meet");
    a.eq(mergeRecord(rec([sec(5), sec(6)]), rec([sec(0), sec(1)]), "1s", T0 + 60).meta.regularMarketTime, T0 + 6, "an older window's copy: the newer quote stays");
    a.eq(joinCollected([sec(0)], [sec(0, 9)], "1s")[0].volume, 9);
    a.ok(collectedNow(Array.from({ length: 5000 }, (_, i) => sec(i)), T0 + 5000).length < MAX_SUBMIN_BARS);
  });

  t.test("a stock's volume on 1s and tick charts: what traded between two answers, never over a gap or another view", a => {
    let s = tradedSince(null, "A", 1000, T0); a.eq(s.owed, 0, "the first answer only starts the count");
    s = tradedSince(s, "A", 1300, T0 + 5); a.eq(s.owed, 300);
    s = tradedSince(s, "A", 1350, T0 + 10); a.eq(s.owed, 350, "kept until a bar takes it");
    a.eq(tradedSince(s, "A", 9000, T0 + 500).owed, 0, "a gap"); a.eq(tradedSince(s, "B", 9000, T0 + 12).owed, 0, "another view");
    a.eq(tradedSince(s, "A", 10, T0 + 12).owed, 350, "the day's volume starts again");
    a.eq(chartCadence({ state: "regular" }, { intraday: true, subMinute: true }), 5000);
  });

  t.test("every indicator on a tick chart equals the same trades with their own times, live ticks too", a => {
    const DAY = 86400, start = 20000 * DAY - 40, n = 700;                       // the trades run over midnight
    const px = i => 100 + Math.sin(i / 9) * 3 + Math.cos(i / 31) * 2;
    const real = Array.from({ length: n }, (_, i) => ({ time: start + i, ts: start + i, open: px(i), high: px(i), low: px(i), close: px(i), volume: 1 + i % 7 }));
    const ticks = real.map((b, i) => ({ ...b, time: i + 1 })), when = b => b.ts;
    const flat = tr => JSON.stringify(tr.keys ? tr.keys.map(k => tr.vals[k]) : tr.vals);
    let seen = 0;
    for(const kind of kindIds()){
      const x = newInstance(kind, []), calc = calcOf(x); if(!calc || kindOf(kind).canvas) continue;
      const p = calcParamsOf(x, { interval: "1s", project: () => real[100].time }), q = calcParamsOf(x, { interval: "tick", project: () => ticks[100].time });
      const ref = track(calc, real, p), full = track(calc, ticks, { ...q, when });
      a.eq(flat(full), flat(ref), kind);
      const live = track(calc, ticks.slice(0, 600), { ...q, when }); let ok = true;
      for(const b of ticks.slice(600)) if(!updateLast(live, b) && live.vals) ok = false;
      if(ok) a.eq(flat(live), flat(ref), kind + ", tick by tick");
      seen++;
    }
    a.ok(seen >= 20, `${seen} kinds`);
  });

  t.test("the filled history stands wherever nobody listened, and gives way to live bars", a => {
    const est = n => ({ ...sec(n), est: true }), show = l => l.map(b => `${b.ts - T0}${b.est ? "e" : ""}`).join();
    const held = [est(0), est(20), est(40), sec(60), sec(65)];
    const back = mergeLiveBars(held, [est(20), est(40), est(60), est(80), est(100), est(120), sec(130, 0)], "1s");
    a.eq(show(back), "0e,20e,40e,60,65,80e,100e,130", "the break is filled");
    a.ok(mergeLiveBars(back, back.slice(1), "1s") === back, "the same answer again");
    const tk = held.map((b, i) => ({ ...b, time: i + 1 })), t2 = mergeLiveBars(tk, [est(80), est(100), sec(130, 0)].map((b, i) => ({ ...b, time: i + 1 })), "tick");
    a.eq(show(t2), "0e,20e,40e,60,65,80e,100e,130"); a.eq(t2.map(b => b.time).join(), "1,2,3,4,5,6,7,8", "ticks numbered on");
    a.eq(show(joinCollected([est(0), sec(60)], [est(20), est(90), sec(61)], "1s")), "20e,60,61,90e", "a record: every live bar, the newer fill");
  });

  t.test("an answer merged past the limit is cut before it is drawn, and a tick window is found again by its trades' moments", a => {
    const est = n => ({ ...sec(n), est: true }), num = l => l.map((b, i) => ({ ...b, time: i + 1 }));
    const live = num(Array.from({ length: 2500 }, (_, i) => sec(100000 + i))), fill = Array.from({ length: 2400 }, (_, i) => est(i * 20));
    const all = mergeLiveBars(live, num(fill.concat(live.slice(-3))), "tick");
    a.eq(all.length, MAX_SUBMIN_BARS - SUBMIN_TRIM); a.eq(all[all.length - 1].ts, live[2499].ts, "the newest stay"); a.eq(all[0].prevClose, fill[2199].close);
    a.ok(mergeLiveBars(all, num(fill.concat(live.slice(-3))), "tick") === all, "the same answer again: nothing to draw");
    a.eq(mergeLiveBars([], num(fill.concat(live)), "tick").length, MAX_SUBMIN_BARS - SUBMIN_TRIM);
    const at = live[1000], i = all.findIndex(b => b.ts === at.ts);
    a.ok(all[i].time !== at.time, "its number is another");
    a.eq(barMoments(all, "tick")[i], barMoments(live, "tick")[1000], "its moment is not");
    const one = barMoments([sec(5), sec(5), sec(5), sec(6)], "tick");
    a.ok(one.every((x, k) => !k || x > one[k - 1]), "trades of one moment, in order");
  });

  t.test("1s and tick charts share what either heard", a => {
    const stock = { instrumentType: "EQUITY", gmtoffset: 0, exchangeTimezoneName: "UTC" }, coin = { ...stock, instrumentType: "CRYPTOCURRENCY" };
    const ticks = [sec(1, 5), sec(6, 7), sec(11, 9), sec(300, 1)].map((b, i) => ({ ...b, time: i + 1 }));
    const s1 = fromOther([{ ...sec(0), est: true }, ...ticks], "1s", stock);
    a.eq(s1.map(b => `${b.ts - T0}:${b.open - 100}>${b.close - 100}:${b.volume}`).join(), "1:1>1:5,6:1>6:7,11:6>11:9,300:300>300:1", "a second opens where the one before it closed, not over a gap");
    a.eq(fromOther(s1, "tick", stock).map(b => `${b.time}:${b.ts - T0}:${b.close - 100}`).join(), "1:1:1,2:6:6,3:11:11,4:300:300");
    a.eq(fromOther(s1, "tick", coin).length, 0, "a coin's second is many trades");
    a.eq(foldTrades1s(sec(0), [{ price: 90, size: 1, ts: T0 + 5, from: 100 }], null, () => 0).bars.map(b => [b.open, b.high, b.low, b.close].join()).join("|"), "100,100,90,90");
  });

  t.test("the timeframe bar: the user's intervals in the user's order; the default as before", a => {
    a.eq(normPrefs({}).ivBar.join(), IV_MAIN.join()); a.eq(PREF_DEFAULTS.ivBar.join(), IV_MAIN.join());
    a.eq(normIvBar(["1d", "tick", "1d", "7m", 3]).join(), "1d,tick"); a.eq(normIvBar([]).join(), "", "none: only the menu"); a.eq(normIvBar("1m").join(), IV_MAIN.join());
    a.eq(editIvBar(IV_MAIN, { toggle: "1s" }).join(), ["1s", ...IV_MAIN].join()); a.eq(editIvBar(IV_MAIN, { toggle: "4h" }).join(), "1m,5m,15m,30m,60m,4h,1d,1wk,1mo");
    a.eq(editIvBar(IV_MAIN, { toggle: "5m" }).join(), "1m,15m,30m,60m,1d,1wk,1mo");
    a.eq(editIvBar(["1m", "1d"], { move: "1d", by: -1 }).join(), "1d,1m"); a.eq(editIvBar(["1m", "1d"], { move: "1m", by: -1 }).join(), "1m,1d");
    a.eq(changedPrefs({}, { ivBar: ["1d"] }).join(), "ivBar"); a.eq(changedPrefs({ ivBar: ["1d"] }, { ivBar: ["1d"] }).length, 0);
  });
};
