/* ---------------- local: the last window's charts and prices, kept by the server ----------------
   IndexedDB (bar-store.js) is one browser's: a view last seen in the desktop app is not in Firefox's, and the prices
   were kept nowhere, so a page opened on grey bars and dashes until the network answered. The server therefore keeps
   what the last window showed (server/lastview.py, /api/lastview):
     {at, charts: {diskKey: record}, rows: {SYM: row data}, extras: {SYM: row data}, ask: "SYM,SYM"}
   main.js boot reads it with the saved data and hands it out before the first paint: the bars to bar-cache.js
   seedRecord (the chart paints them as its own disk copy, then asks only the newest bars), the prices to watchlist.js
   seedWatch. They are only figures on screen: no quote is stored, so no alert ever reads one.
   Written soon after a chart's bars were loaded, then at most every SAVE_EVERY_MS, and when the page is hidden. */
import { storeHeaders, accessReady } from "./access.js";
import { seedRecord, seedOf, onHistoryCleared } from "./bar-cache.js";
import { seedWatch, watchSnapshot } from "./watchlist.js";
import { forEachChart } from "./chart-instance.js";
import { shownEntry } from "./loader.js";

const ROUTE = "/api/lastview";
export const READ_WAIT_MS = 500, SAVE_SOON_MS = 1500, SAVE_EVERY_MS = 120000, MAX_AGE_MS = 7 * 86400000;
const MAX_BODY = 7.5 * 1024 * 1024;

let off = false, timer = null, soon = false, savedAt = 0, savedKeys = "";      // soon: the waiting write is a fresh view's

async function call(method, body){
  await accessReady;
  return fetch(ROUTE, { method, cache: "no-store", body,
    headers: { ...storeHeaders, ...(body ? { "Content-Type": "application/json" } : {}) } });
}
/** Read the last window's document (null: none, too old, or not within READ_WAIT_MS). Never rejects. */
export async function readLastView(wait = READ_WAIT_MS){
  const got = (async () => {
    const r = await call("GET");
    if(r.status === 404 || r.status === 503) off = true;              // a server without the route, or without a data folder
    return r.ok ? r.json() : null;
  })().catch(() => null);
  const d = await Promise.race([got, new Promise(res => setTimeout(() => res(null), wait))]);
  return d && Number.isFinite(d.at) && Date.now() - d.at < MAX_AGE_MS ? d : null;
}
/** Hand `d` (readLastView) to the chart's disk copies and the rows, before they are first painted. */
export function applyLastView(d){
  if(!d) return;
  for(const [key, rec] of Object.entries(d.charts || {})) seedRecord(key, rec);
  seedWatch(d.rows || {}, d.extras || {});
}
/** What this window shows now, or null while no chart has its bars. */
export function lastViewDoc(){
  const charts = {};
  forEachChart(inst => { const s = seedOf(shownEntry(inst)); if(s) charts[s.key] = s.rec; });
  return Object.keys(charts).length ? { at: Date.now(), charts, ...watchSnapshot() } : null;
}
/** Write it now. */
export function saveLastView(){
  if(timer){ clearTimeout(timer); timer = null; }
  if(off) return Promise.resolve(false);
  const doc = lastViewDoc();
  if(!doc) return Promise.resolve(false);
  const body = JSON.stringify(doc);
  if(body.length > MAX_BODY) return Promise.resolve(false);
  savedAt = Date.now(); savedKeys = Object.keys(doc.charts).join();
  return call("PUT", body).then(r => { if(r.status === 404 || r.status === 405 || r.status === 503) off = true; return r.ok; }, () => false);
}
/** A chart's bars changed (loader.js persistShown, through the disk tier): written soon when this window shows another
    view than the one written (a write waiting for its two minutes comes forward), else once SAVE_EVERY_MS have passed. */
export function lastViewChanged(entry){
  if(off || !entry || (timer && soon)) return;
  const s = seedOf(entry);
  const fresh = !!s && !savedKeys.split(",").includes(s.key);
  if(timer){
    if(!fresh) return;
    clearTimeout(timer);
  }
  soon = fresh;
  timer = setTimeout(() => { timer = null; if(!document.hidden) saveLastView(); }, Math.max(SAVE_SOON_MS, fresh ? 0 : savedAt + SAVE_EVERY_MS - Date.now()));
}
/** The listeners (main.js boot). */
export function initLastView(){
  document.addEventListener("visibilitychange", () => { if(document.hidden) saveLastView(); });
  onHistoryCleared(() => { savedKeys = ""; savedAt = 0; if(!off) call("DELETE").catch(() => {}); });
}
/** Tests. */
export function resetLastViewForTests(){ if(timer) clearTimeout(timer); timer = null; off = false; savedAt = 0; savedKeys = ""; }
