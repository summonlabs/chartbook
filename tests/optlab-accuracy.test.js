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
};
