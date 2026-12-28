/* Local: Milestone 2 tests — 1s/tick streaming helpers. */
import { parseCandles, mergeLive } from "../js/candles.js";
import { foldTrades1s, foldTradesTick, seedTids, parseMessage, subminExcess, rangeAfterTrim, MAX_SUBMIN_BARS, SUBMIN_TRIM } from "../js/stream-model.js";
import { parseTrades } from "../js/hl-stream.js";
import { barTimeText, formatTickAxis } from "../js/timezone.js";
import { IV_MAIN, INTERVALS } from "../js/state.js";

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
};
