/* ---------------- local: the perps' live candles from Hyperliquid's public feed ----------------
   One WebSocket to wss://api.hyperliquid.xyz/ws (no key, no account) while a chart on the page shows a Hyperliquid perp
   (its meta names the coin: hlCoin, server/hyperliquid.py; in a background tab the active chart only), Settings > Data > "Real-time crypto" is on
   and polling is not manual. It subscribes to the `candle` channel of that coin at the chart's own interval: every trade
   brings the forming bar whole (open, high, low, close AND volume), so nothing is estimated. D, W and M take the 1m
   candle's close as a trade (their bars are UTC days and Monday weeks made by the server).
   Checked live on 2026-12-15: a candle comes on every change, at most about twice a second; {"method":"ping"} is
   answered with a pong, and a connection that sends nothing for 60 s is closed; an unknown coin closes the whole socket,
   so only a coin the server resolved is ever asked for.
   The socket stays open from one perp to the next (a quick pass through the watchlist only changes subscriptions, and
   only once the symbol rested SETTLE_MS) and closes IDLE_MS after the last perp left the charts. Any error: polled as
   before at once, and a new socket after stream-model.js reconnectDelay.
   js/stream.js calls hlFollow with its own streamFollow and asks hlLive / hlTick / hlView for a perp. */
import { state } from "./state.js";
import { normPrefs } from "./prefs.js";
import { TICK_MIN_MS, SUBMIN_TICK_MS, CONNECT_MS, HEALTHY_MS, SETTLE_MS, reconnectDelay } from "./stream-model.js";
import { fmtAge, clockAt } from "./staleness.js";

export const HL_WS = "wss://api.hyperliquid.xyz/ws";
export const HL_NAME = "Hyperliquid stream";
const PING_MS = 20000, SILENT_MS = 50000, IDLE_MS = 15000, MAX_SEEN_TIDS = 2000;
const HL_IV = { "1m": "1m", "3m": "3m", "5m": "5m", "15m": "15m", "30m": "30m", "60m": "1h", "2h": "2h", "4h": "4h", "12h": "12h" };
const K = s => String(s ?? "").trim().toUpperCase();

/** The candle channel interval for a chart interval; D / W / M: the 1m candle (its close only). */
export const hlInterval = iv => HL_IV[iv] || "1m";
/** A candle message -> {key: "coin|interval", row: {ts (s), open, high, low, close, volume}}, or null. */
export function parseCandle(data){
  let m;
  try{ m = JSON.parse(data); }catch(e){ return null; }
  const d = m && m.channel === "candle" ? m.data : null;
  if(!d || typeof d.s !== "string") return null;
  const row = { ts: Math.floor(Number(d.t) / 1000), open: Number(d.o), high: Number(d.h), low: Number(d.l), close: Number(d.c), volume: Number(d.v) || 0 };
  return [row.ts, row.open, row.high, row.low, row.close].every(v => Number.isFinite(v) && v > 0) ? { key: d.s + "|" + d.i, row } : null;
}

/** A trades message -> {key: "coin|trades", trades: [{price, size, ts (float s), tid}]}, or null. */
export function parseTrades(data){
  let m;
  try{ m = JSON.parse(data); }catch(e){ return null; }
  if(!m || m.channel !== "trades" || !Array.isArray(m.data) || !m.data.length) return null;
  const coin = typeof m.data[0]?.coin === "string" ? m.data[0].coin : null;
  if(!coin) return null;
  const trades = [];
  for(const d of m.data){
    const price = Number(d?.px), sz = Number(d?.sz), tsMs = Number(d?.time);
    if(!(price > 0) || !Number.isFinite(price) || !Number.isFinite(tsMs) || !(tsMs > 0)) continue;
    trades.push({ price, size: Number.isFinite(sz) && sz > 0 ? sz : 0, ts: tsMs / 1000, tid: d.tid ?? null });
  }
  return trades.length ? { key: coin + "|trades", trades } : null;
}

const defaultSocket = url => {
  const WS = typeof window !== "undefined" && window ? window.WebSocket : undefined;
  return typeof WS === "function" ? new WS(url) : null;
};
let makeSocket = defaultSocket;
/** Tests: the socket constructor (null: the page's). */
export function setHlSocketFactory(fn){ makeSocket = typeof fn === "function" ? fn : defaultSocket; st.unsupported = false; }

const st = { sock: null, ready: false, subs: new Map(), failures: 0, why: "", retryAt: null, openedAt: 0, lastMsgAt: 0, pingAt: 0, unsupported: false,
             settle: null, retry: null, ping: null, connect: null, idle: null, sink: null, changed: () => {} };
const clear = k => { if(st[k] != null){ clearTimeout(st[k]); st[k] = null; } };
const send = msg => { if(st.sock && st.ready){ try{ st.sock.send(JSON.stringify(msg)); }catch(e){ /* its own error ends it */ } } };
const subMsg = (method, s) => s.kind === "trades"
  ? ({ method, subscription: { type: "trades", coin: s.coin } })
  : ({ method, subscription: { type: "candle", coin: s.coin, interval: s.iv } });

/** What the charts want now: "coin|interval" or "coin|trades" -> {kind, coin, iv, views}. */
function want(){
  const out = new Map(), p = normPrefs(state.prefs);
  if(!st.sink || typeof st.sink.all !== "function" || typeof st.sink.bars !== "function") return out;
  if(p.cryptoStream === false || p.polling === "manual") return out;
  const hidden = typeof document !== "undefined" && document.hidden;       // a background tab: the active chart only (the tab's title)
  for(const c of st.sink.all() || []){
    if(hidden && !c.active) continue;
    const coin = c.meta && K(c.meta.symbol) === K(c.symbol) ? c.meta.hlCoin : null;
    if(!coin || !c.hasBars) continue;
    const isSub = c.interval === "1s" || c.interval === "tick";
    const key = isSub ? coin + "|trades" : coin + "|" + hlInterval(c.interval);
    const e = out.get(key) || { kind: isSub ? "trades" : "candle", coin, iv: isSub ? "trades" : hlInterval(c.interval), views: new Map() };
    e.views.set(K(c.symbol) + "|" + c.interval, { symbol: c.symbol, interval: c.interval });
    out.set(key, e);
  }
  return out;
}
/** Bring the subscriptions in line with the charts (js/stream.js streamFollow: on every view change and heartbeat). */
export function hlFollow(sink, changed){
  st.sink = sink; if(changed) st.changed = changed;
  const w = want();
  let gone = false;
  for(const [key, s] of [...st.subs]){
    const n = w.get(key);
    if(n){ for(const k of s.views.keys()) if(!n.views.has(k)) s.live.delete(k); s.views = n.views; continue; }
    clearTimeout(s.timer); st.subs.delete(key); send(subMsg("unsubscribe", s)); gone = true;
  }
  if(gone) st.changed();
  if(!w.size){
    clear("settle"); clear("retry"); st.retryAt = null; st.failures = 0; st.why = "";
    if(st.sock && st.idle == null) st.idle = setTimeout(() => { st.idle = null; if(!st.subs.size) shut(); }, typeof document !== "undefined" && document.hidden ? 0 : IDLE_MS);
    return;
  }
  clear("idle");
  if(st.ready && Date.now() - st.pingAt > PING_MS + 2000) ping();                  // a background tab's own timers come late (js/beat-worker.js)
  if(st.unsupported || st.settle != null || ![...w.keys()].some(k => !st.subs.has(k))) { if(!st.sock && st.subs.size && st.retry == null && !st.unsupported) open(); return; }
  st.settle = setTimeout(() => { st.settle = null; subscribe(); }, SETTLE_MS);
}
function subscribe(){
  for(const [key, n] of want()){
    if(st.subs.has(key)) continue;
    const s = { ...n, pending: new Map(), pendingTrades: [], seenTids: new Set(), timer: null, flushedAt: -Infinity, live: new Set(), tick: null };
    st.subs.set(key, s);
    send(subMsg("subscribe", s));
  }
  if(st.subs.size && !st.sock && st.retry == null) open();
}
function open(){
  let ws;
  try{ ws = makeSocket(HL_WS); }catch(e){ fail("the browser refused the connection"); return; }
  if(!ws){ st.unsupported = true; return; }
  st.sock = ws; st.ready = false; st.openedAt = st.lastMsgAt = Date.now();
  ws.onopen = () => { if(st.sock !== ws) return; st.ready = true; clear("connect"); st.lastMsgAt = Date.now(); for(const s of st.subs.values()) send(subMsg("subscribe", s)); beat(); };
  ws.onmessage = e => { if(st.sock === ws) onMessage(e?.data); };
  ws.onerror = () => { if(st.sock === ws) fail("connection error"); };
  ws.onclose = e => { if(st.sock === ws) fail(`connection closed${e && e.code ? ` (${e.code})` : ""}`); };
  st.connect = setTimeout(() => { st.connect = null; if(st.sock === ws && !st.ready) fail("no answer from Hyperliquid"); }, CONNECT_MS);
}
/* a ping every PING_MS keeps the connection; nothing at all for SILENT_MS (not even its pong): taken for dead */
function beat(){
  clear("ping");
  st.pingAt = Date.now();
  st.ping = setTimeout(() => { st.ping = null; ping(); }, PING_MS);
}
function ping(){
  if(!st.sock) return;
  if(Date.now() - st.lastMsgAt > SILENT_MS){ fail("no data"); return; }
  send({ method: "ping" }); beat();
}
function drop(){
  for(const k of ["ping", "connect", "idle"]) clear(k);
  for(const s of st.subs.values()){ clearTimeout(s.timer); s.timer = null; s.pending.clear(); s.pendingTrades = []; s.live.clear(); s.tick = null; }
  const ws = st.sock;
  st.sock = null; st.ready = false;
  if(!ws) return;
  ws.onmessage = ws.onerror = ws.onclose = null;
  if(ws.readyState === 0){ ws.onopen = () => { try{ ws.close(1000); }catch(e){ /* closing */ } }; return; }   // (Chrome warns about a close under the handshake)
  ws.onopen = null;
  try{ ws.close(1000); }catch(e){ /* already closing */ }
}
function shut(){ drop(); st.changed(); }
function fail(why){
  drop();
  st.failures++; st.why = why;
  const ms = reconnectDelay(st.failures);
  st.retryAt = Date.now() + ms;
  clear("retry");
  st.retry = setTimeout(() => { st.retry = null; st.retryAt = null; if(st.subs.size && !st.sock) open(); }, ms);
  st.changed();
}
function onMessage(data){
  st.lastMsgAt = Date.now();
  const tr = parseTrades(data);
  if(tr){
    const s = st.subs.get(tr.key);
    if(!s) return;
    for(const t of tr.trades){
      if(t.tid != null){
        if(s.seenTids.has(t.tid)) continue;
        s.seenTids.add(t.tid);
        if(s.seenTids.size > MAX_SEEN_TIDS){
          const first = s.seenTids.values().next().value;
          s.seenTids.delete(first);
        }
      }
      s.pendingTrades.push(t);
    }
    if(!s.pendingTrades.length) return;
    const wait = Math.min(SUBMIN_TICK_MS, Math.max(0, s.flushedAt + SUBMIN_TICK_MS - Date.now()));
    if(wait <= 0){ clearTimeout(s.timer); s.timer = null; flushTrades(s); }
    else if(s.timer == null) s.timer = setTimeout(() => { s.timer = null; flushTrades(s); }, wait);
    return;
  }
  const c = parseCandle(data), s = c && st.subs.get(c.key);
  if(!s) return;
  s.pending.set(c.row.ts, c.row);
  const wait = Math.min(TICK_MIN_MS, Math.max(0, s.flushedAt + TICK_MIN_MS - Date.now()));
  if(wait <= 0){ clearTimeout(s.timer); s.timer = null; flush(s); }          // (a timer a background tab holds back waits for nothing)
  else if(s.timer == null) s.timer = setTimeout(() => { s.timer = null; flush(s); }, wait);
}
function flushTrades(s){
  const now = Date.now(), list = s.pendingTrades.splice(0);
  s.flushedAt = now;
  if(!list.length || typeof st.sink?.trades !== "function") return;
  list.sort((a, b) => a.ts - b.ts);
  const lastT = list[list.length - 1];
  const tick = { price: lastT.price, ts: lastT.ts, at: now }, before = s.live.size;
  for(const [k, v] of s.views){
    let ok = false;
    try{ ok = st.sink.trades(v.symbol, v.interval, list, () => { s.tick = tick; s.live.add(k); }) === true; }catch(e){ ok = false; }
    if(!ok) s.live.delete(k);
  }
  if(s.live.size !== before) st.changed();
  if(st.failures && now - st.openedAt >= HEALTHY_MS) st.failures = 0;
}
function flush(s){
  const now = Date.now(), rows = [...s.pending.values()].sort((a, b) => a.ts - b.ts);
  s.pending.clear(); s.flushedAt = now;
  if(!rows.length) return;
  const tick = { price: rows[rows.length - 1].close, ts: now / 1000, at: now }, before = s.live.size;
  for(const [k, v] of s.views){
    let ok = false;
    try{ ok = st.sink.bars(v.symbol, v.interval, rows, tick, () => { s.tick = tick; s.live.add(k); }) === true; }catch(e){ ok = false; }
    if(!ok) s.live.delete(k);                        // a load in flight, a hole before this bar: the poll brings the bars
  }
  if(s.live.size !== before) st.changed();
  if(st.failures && now - st.openedAt >= HEALTHY_MS) st.failures = 0;
}
const subOf = sym => { const k = K(sym) + "|"; for(const s of st.subs.values()) for(const v of s.live) if(v.startsWith(k)) return s; return null; };
/** Do `sym`'s bars move with the feed now? */
export const hlLive = sym => !!st.sock && !!subOf(sym);
/** The last trade put on the bars of `sym` ({price, ts (s), at (ms)}), or null. */
export const hlTick = sym => { const t = st.sock ? subOf(sym)?.tick : null; return t ? { ...t } : null; };
/** The pill's part for the chart symbol `sym`, or null when it is no perp the feed follows. */
export function hlView(sym, now = Date.now()){
  const k = K(sym) + "|";
  const s = [...st.subs.values()].find(x => [...x.views.keys()].some(v => v.startsWith(k)));
  if(!s) return null;
  const live = hlLive(sym), t = s.tick;
  const line = live && t ? `${HL_NAME}: ${s.coin} candles, last ${clockAt(t.at, now)} (${fmtAge(now - t.at)} ago) · prices and volume`
    : st.retryAt != null ? `${HL_NAME}: ${st.why || "lost"}; polled, reconnecting in ${fmtAge(Math.max(0, st.retryAt - now))}`
    : `${HL_NAME}: connecting to ${s.coin}…`;
  return { live, line, name: HL_NAME };
}
/** Tests. */
export const hlInfo = () => ({ open: !!st.sock, ready: st.ready, subs: [...st.subs.keys()], failures: st.failures });
export function resetHlForTests(){
  for(const k of ["settle", "retry"]) clear(k);
  drop(); st.subs.clear();
  Object.assign(st, { failures: 0, why: "", retryAt: null, unsupported: false, sink: null, changed: () => {} });
  makeSocket = defaultSocket;
}
