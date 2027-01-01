/* Local: the Options Lab's prices on a real closed market (tests/optlab-fixture.js): SNDK, Sunday, Dec 27, 2026. The figures
   here are worked out by this file's own arithmetic, never by the app's. */
import * as M from "../js/optlab-model.js";
import * as O from "../js/optlab-optimizer.js";
import * as F from "./optlab-fixture.js";

const history = (await import("../js/optlab-prices.js").catch(() => ({}))).priceHistory?.(F.bars()) ?? null;
const chainOf = (o = {}) => M.parseLabChain(F.answer(), { r: 0.0433, nowMs: F.NOW_MS, history, ...o });
const cardsOf = (ch, o = {}) => O.recommendStrategies(new Map([[F.EXPIRY, ch]]), { primaryExpiry: F.EXPIRY, nowTs: ch.refTs, r: 0.0433, sentiment: "bullish", balance: 0.5, ...o });
/** What a trade makes at expiration with the stock at S, in dollars. */
const payoff = (legs, S) => legs.reduce((sum, l) => sum + l.side * l.qty * (l.kind === "stock" ? S - l.price
  : 100 * (Math.max(0, l.kind === "call" ? S - l.strike : l.strike - S) - l.price)), 0);
/** Its best and worst over every strike, zero and far out. */
const ends = legs => { const v = [0, ...legs.filter(l => l.strike).map(l => l.strike), 1e6].map(S => payoff(legs, S)); return { best: Math.max(...v), worst: Math.min(...v) }; };
const phi = x => { let s = 0; const n = 4000, a = -9, h = (x - a) / n; for(let i = 0; i <= n; i++) s += (i === 0 || i === n ? 0.5 : 1) * Math.exp(-((a + i * h) ** 2) / 2); return s * h / Math.sqrt(2 * Math.PI); };
const everyCase = ch => O.SENTIMENTS.flatMap(s => [0, 0.5, 1].flatMap(balance => [F.SPOT, F.PERP].map(spot => ({ s: s.id, balance, spot, cards: cardsOf(ch, { sentiment: s.id, balance, spot }) }))));

export default t => {
  t.test("optlab accuracy, the case that failed: no card is a trade that cannot lose, and no spread costs or pays its width or more", a => {
    const wrong = [];
    for(const { s, balance, spot, cards } of everyCase(chainOf())) for(const c of cards){
      const legs = c.strategy.legs, { best, worst } = ends(legs), net = legs.reduce((x, l) => x + l.side * l.price, 0);
      const at = `${s} ${balance} ${spot} ${c.strategy.name} ${legs.map(l => `${l.side > 0 ? "+" : "-"}${l.strike ?? "sh"}`).join(" ")}`;
      if(!(worst < -1)) wrong.push(`${at}: cannot lose`);
      if(!(best > 1)) wrong.push(`${at}: cannot win`);
      if(legs.length === 2 && legs.every(l => l.kind === legs[0].kind && l.qty === 1)){
        const w = Math.abs(legs[0].strike - legs[1].strike);
        if(!(Math.abs(net) > 0 && Math.abs(net) < w)) wrong.push(`${at}: ${net.toFixed(2)} on ${w} wide`);
      }
      if(c.chance >= 0.9999) wrong.push(`${at}: 100% chance`);
    }
    a.eq(wrong.slice(0, 4).join(" | "), "");
    a.ok(cardsOf(chainOf()).length >= 6, "and there are cards");
  });

  t.test("optlab accuracy: the chances on every card come from one distribution of the stock: a lower price is never less likely to be exceeded", a => {
    const wrong = [];
    for(const { s, balance, spot, cards } of everyCase(chainOf())){
      const over = cards.filter(c => c.summary.breakevens.length === 1).map(c => {
        const be = c.summary.breakevens[0], up = payoff(c.strategy.legs, be * 1.0001) > payoff(c.strategy.legs, be * 0.9999);
        return { name: c.strategy.name, be, p: up ? c.chance : 1 - c.chance };
      }).sort((x, y) => x.be - y.be);
      for(let i = 1; i < over.length; i++) if(over[i].be > over[i - 1].be && over[i].p > over[i - 1].p + 1e-9)
        wrong.push(`${s} ${balance} ${spot}: over ${over[i - 1].be} ${(over[i - 1].p * 100).toFixed(1)}% (${over[i - 1].name}), over ${over[i].be} ${(over[i].p * 100).toFixed(1)}% (${over[i].name})`);
    }
    a.eq(wrong.slice(0, 3).join(" | "), "");
  });

  t.test("optlab accuracy: no contract is priced below its exercise value or out of order with its neighbours, on a closed chain", a => {
    const ch = chainOf(), wrong = [];
    for(const kind of ["call", "put"]){
      const list = ch.rows.map(r => r[kind]).filter(Boolean).map(c => [c.strike, c.price]), sgn = kind === "put" ? 1 : -1;
      list.forEach(([k, p], i) => {
        if(p < Math.max(0, sgn * (k - F.SPOT)) - 1e-6) wrong.push(`${k}${kind}: ${p} is under its exercise value`);
        const n = list[i + 1], m = list[i + 2];
        if(n && !(sgn * (n[1] - p) >= -1e-6 && sgn * (n[1] - p) <= n[0] - k + 1e-6)) wrong.push(`${k}/${n[0]} ${kind}: ${p} and ${n[1]}`);
        if(m && n[1] > (p * (m[0] - n[0]) + m[1] * (n[0] - k)) / (m[0] - k) + 1e-6) wrong.push(`${n[0]} ${kind}: over the line between its neighbours`);
      });
    }
    a.eq(wrong.slice(0, 4).join(" | "), "");
  });

  t.test("optlab accuracy: a spread costs what the chain's own volatility says it is worth (65/70 calls: about $4.4, not $0.90)", a => {
    const ch = chainOf(), at = k => ch.rows.find(r => r.strike === k).call.price, T = (M.expiryClose(F.EXPIRY, ch.off) - ch.refTs) / (365 * 86400), v = 0.77 * Math.sqrt(T);
    const over = k => phi((Math.log(F.SPOT / k) + 0.0433 * T) / v - v / 2);
    const worth = 5 * (over(65) + over(70)) / 2, cost = at(65) - at(70);
    a.near(cost, worth, 0.35, `65/70 call spread: ${cost.toFixed(2)}, worth about ${worth.toFixed(2)}`);
  });

  t.test("optlab accuracy: a closed chain's prices meet the trades made in its last minutes, and a card on them says they are estimates", a => {
    const ch = chainOf(), late = ch.rows.flatMap(r => [r.call, r.put]).filter(c => c?.last >= 0.5 && F.SPOT_AT - c.lastAt < 600);
    a.ok(late.length >= 8, `${late.length} late trades`);
    const off = late.map(c => Math.abs(c.price - c.last) / c.last).sort((x, y) => x - y);
    a.ok(off[off.length >> 1] < 0.04, `median ${(off[off.length >> 1] * 100).toFixed(1)}% off`);
    a.eq(ch.quoted, false); a.ok(ch.rows.every(r => !r.call || (r.call.src === "est" && r.call.bid == null && r.call.ask == null)));
    a.ok(cardsOf(ch).every(c => c.basis === "est"));
  });

  t.test("optlab accuracy: a closed market's left-over quotes are not believed; a live one's that cannot be are replaced, the others stay as they are", a => {
    const raw = F.answer(), opt = raw.optionChain.result[0].options[0];
    Object.assign(opt.calls.find(c => c.strike === 110), { bid: 40, ask: 44 });                 // left over from another day
    a.ok(M.parseLabChain(raw, { r: 0.0433, history }).rows.find(r => r.strike === 110).call.price < 3, "closed: not a price");
    const fair = chainOf(), live = F.answer(), res = live.optionChain.result[0]; res.quote.marketState = "REGULAR";
    for(const [side, kind] of [["calls", "call"], ["puts", "put"]]) for(const c of res.options[0][side]){
      const p = fair.rows.find(r => r.strike === c.strike)[kind].price, bad = kind === "put" && c.strike === 130 ? 1.4 : 1;
      c.bid = +(p * bad * 0.98).toFixed(2); c.ask = +(p * bad * 1.02 + 0.01).toFixed(2);
    }
    const ch = M.parseLabChain(live, { r: 0.0433 }), at = (k, kind) => ch.rows.find(r => r.strike === k)[kind];
    a.eq(at(130, "put").src, "est", "the 130 put quoted 40% too dear"); a.near(at(130, "put").price, fair.rows.find(r => r.strike === 130).put.price, 0.6);
    a.eq(at(90, "call").src, "mid"); a.eq(at(90, "call").price, (at(90, "call").bid + at(90, "call").ask) / 2, "a good quote's middle");
    a.ok(ch.rows.flatMap(r => [r.call, r.put]).filter(c => c?.src === "mid").length >= 33, "nearly all of them");
  });

  t.test("optlab overnight preview: every option again at the perp's price for the next open, in order, nothing of the last close left in a price; the close beside it", a => {
    const ch = chainOf(), open = M.nextUsOpen(F.NOW_MS / 1000, ch.off), ov = M.overnightChain(ch, F.PERP, open);
    a.eq(new Date(open * 1000).toISOString(), "2026-12-28T14:30:00.000Z", "Monday, 9:30 in New York");
    a.eq(M.nextUsOpen(Date.UTC(2026, 11, 28, 16) / 1000), Date.UTC(2026, 11, 28, 16) / 1000, "in a session: now");
    a.eq(new Date(M.nextUsOpen(Date.UTC(2026, 11, 31, 22) / 1000) * 1000).toISOString(), "2027-01-04T14:30:00.000Z", "over New Year's Day and the weekend");
    a.eq(ov.spot, F.PERP); a.eq(ov.close.spot, F.SPOT); a.ok(ov.overnight && ov.refTs === open);
    for(const r of ov.rows) for(const c of [r.call, r.put]) if(c){
      a.ok(c.src === "est" && c.bid == null && c.ask == null && c.mid == null, "an estimate, no quote");
      a.eq(c.was, ch.rows.find(x => x.strike === c.strike)[c.kind].price, "its price at the close beside it");
      a.ok(c.kind === "call" ? c.price < c.was : c.strike < 60 || c.price > c.was - 0.4, `${c.strike}${c.kind}: the stock is lower: ${c.was} -> ${c.price}`);
    }
    const calls = ov.rows.map(r => r.call).filter(Boolean);
    a.ok(calls.every((c, i) => !i || (c.price < calls[i - 1].price && calls[i - 1].price - c.price < c.strike - calls[i - 1].strike)), "in order");
    const cards = cardsOf(ov, { spot: ov.spot });
    a.ok(cards.length >= 6 && cards.every(c => c.basis === "overnight"), "every card says so");
    a.eq(cards.find(c => c.key === "covered-call").strategy.legs[0].price, 84.58, "its shares at the perp's price too");
  });

  t.test("optlab live market: a trade of several options is priced at what it can be opened for (bought at the ask, sold at the bid), and one with a leg nobody quotes is not shown", a => {
    const raw = F.liveAnswer(), o = raw.optionChain.result[0].options[0], quoteOf = l => o[l.kind === "call" ? "calls" : "puts"].find(c => c.strike === l.strike);
    const ch = M.parseLabChain(raw, { r: 0.0433, nowMs: F.LIVE_AT * 1000 }), wrong = []; let several = 0, one = 0;
    for(const s of O.SENTIMENTS) for(const balance of [0, 0.5, 1]) for(const c of cardsOf(ch, { sentiment: s.id, balance })){
      const legs = c.strategy.legs, opts = legs.filter(l => l.kind !== "stock"), at = `${s.id} ${balance} ${c.strategy.name} ${opts.map(l => l.side * l.qty + "x" + l.strike).join(" ")}`;
      if(opts.length > 1){
        several++;
        for(const l of opts){ const k = quoteOf(l), want = l.side > 0 ? k.ask : k.bid; if(!(want > 0) || Math.abs(l.price - want) > 1e-9) wrong.push(`${at}: ${l.strike} at ${l.price}, quoted ${k.bid}/${k.ask}`); }
        if(c.strategy.fillMode !== "natural") wrong.push(`${at}: the Builder would price it otherwise`);
      } else { one++; if(!(opts[0].price > quoteOf(opts[0]).bid && opts[0].price < quoteOf(opts[0]).ask)) wrong.push(`${at}: outside its quote`); }
      if(s.id !== "directional" && !(payoff(legs, O.defaultSentimentTarget(s.id, ch.spot, ch, { expiry: ch.expiry, nowTs: ch.refTs }).targetPrice) > 0)) wrong.push(`${at}: nothing to gain at the target`);
    }
    a.eq(wrong.slice(0, 4).join(" | "), ""); a.ok(several >= 30 && one >= 20, `${several} of several options, ${one} of one`);
    a.ok(cardsOf(chainOf()).some(c => c.strategy.legs.length > 1), "a closed market has no quotes: its estimates stay");
  });

  t.test("optlab live market: option quotes are 15 minutes older than the stock's price: after a move good quotes stay, at the money and away from it, up and down", a => {
    const then = 740, year = 31536000;
    for(const now of [then * 0.993, then * 1.006]){
      const raw = F.liveAnswer(), res = raw.optionChain.result[0]; Object.assign(res.quote, { symbol: "SPY", regularMarketPrice: now }); res.underlyingSymbol = "SPY";
      const years = (M.expiryClose(F.EXPIRY, -18000) - F.LIVE_AT) / year, side = kind => Array.from({ length: 61 }, (_, i) => 680 + 2 * i).map(strike => {
        const p = M.bsPrice(then, strike, years, 0.0433, 0, 0.13 + 0.5 * Math.max(0, Math.log(then / strike)), kind), h = Math.max(0.01, p * 0.004);
        return { strike, bid: +Math.max(0.01, p - h).toFixed(2), ask: +(p + h).toFixed(2), lastPrice: +p.toFixed(2), lastTradeDate: F.LIVE_AT - 900, volume: 50, openInterest: 500, impliedVolatility: 0.13, contractSize: "REGULAR" };
      });
      res.options[0].calls = side("call"); res.options[0].puts = side("put");
      const ch = M.parseLabChain(raw, { r: 0.0433, nowMs: F.LIVE_AT * 1000 }), all = ch.rows.flatMap(r => [r.call, r.put]);
      a.eq(all.filter(c => c.src !== "mid").length, 0, `the stock at ${now.toFixed(2)}: quotes thrown out, of ${all.length}`);
      a.near(ch.atmIv, 0.13, 0.006, "the volatility at the money");
      for(const s of O.SENTIMENTS) a.ok(O.recommendStrategies(new Map([[F.EXPIRY, ch]]), { primaryExpiry: F.EXPIRY, nowTs: ch.refTs, r: 0.0433, sentiment: s.id, balance: 0.5 }).length > 0, `${now.toFixed(2)} ${s.id}: cards`);
      const under = all.filter(c => c.ok && c.price < Math.max(0, c.kind === "call" ? now - c.strike : c.strike - now) - 1e-6);
      a.eq(under.length, 0, "none the Optimizer may use is under what exercising pays now");
    }
  });

  /** The live answer with every option in the money bid a little under what exercising it pays, as at a close (SPY 761P: bid 37.02, worth 37.59). */
  const lowBids = () => { const raw = F.liveAnswer(), o = raw.optionChain.result[0].options[0];
    for(const [side, up] of [["calls", -1], ["puts", 1]]) for(const c of o[side]){ const own = up * (c.strike - F.LIVE_SPOT); if(own > 1) Object.assign(c, { bid: +(own - 0.3).toFixed(2), ask: +(own + Math.max(0.9, (c.ask - c.bid))).toFixed(2) }); }
    return raw; };
  t.test("optlab accuracy: no card buys or sells an option under what exercising it pays, at the price the card uses", a => {
    const wrong = []; let n = 0;
    for(const raw of [lowBids(), F.liveAnswer()]){
      const ch = M.parseLabChain(raw, { r: 0.0433, nowMs: F.LIVE_AT * 1000 });
      for(const s of O.SENTIMENTS) for(const balance of [0, 0.5, 1]) for(const c of cardsOf(ch, { sentiment: s.id, balance })) for(const l of c.strategy.legs) if(l.strike){
        const own = Math.max(0, l.kind === "call" ? F.LIVE_SPOT - l.strike : l.strike - F.LIVE_SPOT); n++;
        if(l.price < own - 1e-9) wrong.push(`${s.id} ${balance} ${c.strategy.name}: ${l.strike}${l.kind} at ${l.price}, worth ${own.toFixed(2)}`);
      }
    }
    a.ok(n > 60, "fixture"); a.eq(wrong.slice(0, 4).join(" | "), "");
  });

  t.test("optlab accuracy: a Directional card wins at both targets, and its return is the smaller one's", a => {
    const wrong = []; let n = 0;
    for(const ch of [M.parseLabChain(F.liveAnswer(), { r: 0.0433, nowMs: F.LIVE_AT * 1000 }), chainOf()]) for(const move of [6, 12, 20]) for(const balance of [0, 0.5, 1]){
      for(const c of cardsOf(ch, { sentiment: "directional", balance, expectedMove: move })){
        const ends = [ch.spot - move, ch.spot + move].map(S => payoff(c.strategy.legs, S)), at = `±${move} ${balance} ${c.strategy.name} ${c.strategy.legs.map(l => l.side * l.qty + "x" + l.strike).join(" ")}`; n++;
        if(!(Math.min(...ends) > 0)) wrong.push(`${at}: ${ends.map(x => x.toFixed(0)).join(" down, ")} up`);
        if(Math.abs(c.pnlAtTarget - Math.min(...ends)) > 1) wrong.push(`${at}: shows ${c.pnlAtTarget.toFixed(0)}, makes ${Math.min(...ends).toFixed(0)} at worst`);
      }
    }
    a.ok(n >= 12, "fixture: " + n); a.eq(wrong.slice(0, 4).join(" | "), "");
  });

  t.test("optlab accuracy: an expected move under 1 % is the one worked with", a => {
    const spot = 720, at = Date.UTC(2027, 1, 1, 16) / 1000, ch = M.syntheticChain("SPY", spot, { nowMs: at * 1000, iv: 0.02 });
    for(const move of [3, 5]) for(const c of O.recommendStrategies(new Map([[ch.expiry, ch]]), { primaryExpiry: ch.expiry, nowTs: at, sentiment: "directional", expectedMove: move, balance: 0.5, liquidOnly: false }))
      a.near(c.pnlAtTarget, Math.min(payoff(c.strategy.legs, spot - move), payoff(c.strategy.legs, spot + move)), 0.6, `±${move} ${c.strategy.name}`);
    const at7 = O.recommendStrategies(new Map([[ch.expiry, ch]]), { primaryExpiry: ch.expiry, nowTs: at, sentiment: "directional", expectedMove: 0.5, balance: 0.5, liquidOnly: false });
    a.eq(at7.length, 0, "nothing wins on half a dollar (was: the cards of a 1 % move)");
  });

  t.test("optlab accuracy: a card's chart is as wide as its trade and target need, not half the stock's price each way", a => {
    const ch = chainOf(); let n = 0;
    for(const s of O.SENTIMENTS) for(const c of cardsOf(ch, { sentiment: s.id })){
      const d = O.defaultSentimentTarget(s.id, ch.spot, ch, { expiry: ch.expiry, nowTs: ch.refTs }), tg = s.id === "directional" ? [ch.spot - d.expectedMove, ch.spot + d.expectedMove] : [d.targetPrice];
      const need = [ch.spot, ...tg, ...c.strategy.legs.filter(l => l.strike).map(l => l.strike), ...c.summary.breakevens], lo = Math.min(...need), hi = Math.max(...need), x = c.curve.map(p => p.price); n++;
      a.ok(x[0] < lo && x.at(-1) > hi, `${s.id} ${c.strategy.name}: all of it is in`);
      a.ok(x.at(-1) - x[0] <= 2.2 * Math.max(hi - lo, ch.spot * 0.05), `${s.id} ${c.strategy.name}: ${x[0].toFixed(0)}-${x.at(-1).toFixed(0)} for ${lo.toFixed(0)}-${hi.toFixed(0)}`);
    }
    a.ok(n > 20);
  });
};
