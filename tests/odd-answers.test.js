/* Yahoo's odd answers of New Year's Eve 2026 (odd-answers-fixture.js) and the bars made of them. */
import { ODD } from "./odd-answers-fixture.js";
import { parseCandles, daysLacking, wholeDay, withDays } from "../js/candles.js";
import { classifySession } from "../js/market.js";

const bars = (k, iv) => parseCandles(JSON.parse(JSON.stringify(ODD[k])), iv), last = l => l[l.length - 1];
const show = b => [b.time, b.open, b.high, b.low, b.close].join(" ");

export default function(t){
  t.test("a daily row with a close and zeros for the rest is no candle down to 0", a => {
    const b = last(bars("es1d", "1d"));
    a.eq(show(b), "2026-12-31 7306 7306 7306 7306"); a.ok(b.thin, "its range is asked for");
    a.eq(bars("es1d", "1d").filter(x => x.thin).length, 1);
    // a price really under zero stays (crude oil, 2020-04-20)
    const oil = { meta: { ...ODD.es1d.meta, regularMarketTime: 1587400000 }, timestamp: [1587355200], indicators: { quote: [{ open: [17.73], high: [17.85], low: [-40.32], close: [-37.63], volume: [1] }] } };
    const o = parseCandles(oil, "1d")[0]; a.eq([o.open, o.high, o.low, o.close].join(), "17.73,17.85,-40.32,-37.63");
  });

  t.test("weeks that Yahoo counts from a Saturday or Sunday are the trading week after it, and today's row joins its own", a => {
    for(const k of ["spyW10", "spyW5"]){
      const w = bars(k, "1wk"), [p, l] = w.slice(-2);
      a.eq(p.time, "2026-12-21", k + ": Dec 21-24 (was: Dec 14)"); a.eq(p.open.toFixed(2), "731.34");
      a.eq(l.time, "2026-12-28"); a.eq(l.open.toFixed(2), "736.55"); a.eq(l.close.toFixed(2), "723.41", "one bar with today in it (was: two)"); a.eq(l.low.toFixed(2), "718.71");
      a.eq(new Set(w.map(b => b.time)).size, w.length, "no week twice");
      a.near((l.close / p.close - 1) * 100, -2.27, 0.01);
    }
    a.eq(bars("btcW", "1wk").slice(-2).map(b => b.time).join(), "2026-12-21,2026-12-28", "a coin's too");
    a.eq(bars("esW", "1wk").slice(-2).map(b => b.time).join(), "2026-12-21,2026-12-28", "weeks from a Monday stay");
  });

  t.test("a coin's day that Yahoo leaves empty is made from its hours, and a future's day that came as zeros too", a => {
    const d = bars("btc1d", "1d"), meta = ODD.btc1d.meta;
    a.eq(d.slice(-2).map(b => b.time).join(), "2026-12-30,2027-01-01", "fixture: no Dec 31");
    a.eq(daysLacking(d, meta).join(), "2026-12-31");
    const h = ODD.btc1h, q = h.indicators.quote[0], in31 = h.timestamp.map((x, i) => i).filter(i => new Date(h.timestamp[i] * 1000).toISOString().startsWith("2026-12-31") && q.close[i] != null);
    const b = wholeDay(bars("btc1h", "60m"), "2026-12-31", meta);
    a.eq(b.time, "2026-12-31"); a.eq(b.open, q.open[in31[0]]); a.eq(b.close, q.close[last(in31)]);
    a.eq(b.high, Math.max(...in31.map(i => q.high[i]))); a.eq(b.low, Math.min(...in31.map(i => q.low[i]))); a.ok(in31.length >= 23);
    a.eq(b.made, "part", "Yahoo's 23:00 row is still empty: asked for again"); a.eq(daysLacking(withDays(d, [b]), meta).join(), "2026-12-31");
    const late = [...bars("btc1h", "60m").filter(x => x.time < Date.parse("2027-01-01") / 1000), { time: Date.parse("2026-12-31T23:00:00Z") / 1000, ts: 1798758000, open: 49496, high: 49500, low: 49300, close: 49322, volume: 1 }];
    const whole = wholeDay(late, "2026-12-31", meta); a.eq(whole.made, "day"); a.eq(last(withDays(withDays(d, [b]), [whole]).slice(0, -1)).close, 49322, "and put in its place");
    const out = withDays(d, [whole]);
    a.eq(out.slice(-3).map(x => x.time).join(), "2026-12-30,2026-12-31,2027-01-01"); a.eq(daysLacking(out, meta).length, 0);
    a.eq(daysLacking(bars("spyW5", "1d"), ODD.spyW5.meta).length, 0, "a stock's weekend is no gap");
    // the future: 18:00 New York to 17:00
    const es = ODD.es1d.meta, loc = (day, hh) => Date.parse(`${day}T${hh}:00:00Z`) / 1000, hb = (time, o, hi, lo, c) => ({ time, ts: time + 18000, open: o, high: hi, low: lo, close: c, volume: 1 });
    const e = wholeDay([hb(loc("2026-12-30", "16"), 1, 9999, 1, 1), hb(loc("2026-12-30", "18"), 7390, 7400, 7380, 7395), hb(loc("2026-12-31", "16"), 7300, 7310, 7290, 7306)], "2026-12-31", es);
    a.eq(show(e), "2026-12-31 7390 7400 7290 7306");
    a.eq(e.made, "day"); a.eq(daysLacking(bars("es1d", "1d"), es).join(), "2026-12-31"); a.eq(show(last(withDays(bars("es1d", "1d"), [e]))), "2026-12-31 7390 7400 7290 7306");
    // a thin day whose price goes on: no high or low is taken back
    const thin = c => [{ time: "2026-12-30", open: 1, high: 1, low: 1, close: 1 }, { time: "2026-12-31", open: c, high: c, low: c, close: c, thin: true }], held = { time: "2026-12-31", open: 100, high: 105, low: 99, close: 101, made: "part" };
    a.eq(show(last(withDays(thin(110), [held]))), "2026-12-31 100 110 99 110"); a.eq(show(last(withDays(thin(103), [held]))), "2026-12-31 100 110 99 103");
  });

  t.test("a currency's last day ends at the price the header shows", a => {
    const b = last(bars("eur1d", "1d"));
    a.eq(b.time, "2026-12-31"); a.eq(b.close, 1.054, "(was: 1.0597)"); a.ok(b.low <= 1.0537 + 1e-9 && b.high >= 1.0608 - 1e-4, show(b));
  });

  t.test("futures and currencies are closed on New Year's Day, Christmas and (futures) Good Friday, and open again at their hour", a => {
    const at = (sym, type, iso) => classifySession({ type }, Date.parse(iso), sym), fut = iso => at("ES=F", "FUTURE", iso), fx = iso => at("EURUSD=X", "CURRENCY", iso);
    a.eq(fut("2026-12-31T21:30:00Z").state, "regular", "16:30 New York on the last day");
    const c = fut("2027-01-01T01:13:00Z"); a.eq(c.state, "closed", "20:13 New York (was: Open)");
    a.eq(new Date(c.since).toISOString(), "2026-12-31T22:00:00.000Z"); a.eq(new Date(c.until).toISOString(), "2027-01-03T23:00:00.000Z", "Sunday 18:00: the holiday is a Friday");
    a.eq(fx("2027-01-01T01:13:00Z").state, "closed"); a.eq(new Date(fx("2027-01-01T01:13:00Z").until).toISOString(), "2027-01-03T22:00:00.000Z");
    a.eq(fut("2024-01-01T17:00:00Z").state, "closed", "a Monday"); a.eq(fut("2024-01-01T23:30:00Z").state, "regular", "open again at 18:00"); a.eq(fut("2023-12-31T23:30:00Z").state, "closed", "no Sunday evening before it");
    a.eq(fut("2024-12-25T15:00:00Z").state, "closed"); a.eq(fut("2024-12-24T15:00:00Z").state, "regular"); a.eq(fut("2024-12-26T15:00:00Z").state, "regular");
    a.eq(fut("2026-04-03T15:00:00Z").state, "closed", "Good Friday"); a.eq(fx("2026-04-03T15:00:00Z").state, "regular");
    a.eq(fx("2023-01-02T15:00:00Z").state, "regular", "currencies trade on the Monday after a Sunday New Year"); a.eq(fx("2027-12-24T15:00:00Z").state, "regular"); a.eq(fut("2023-01-02T15:00:00Z").state, "closed");
    a.eq(fut("2026-11-26T15:00:00Z").state, "regular", "Thanksgiving: a short session"); a.eq(fut("2026-12-30T15:00:00Z").state, "regular");
    a.eq(new Date(fut("2026-12-30T15:00:00Z").until).toISOString(), "2026-12-31T22:00:00.000Z", "this week ends before the holiday");
  });
}
