/* ---------------- local: one layout per monitor ----------------
   Every monitor the window has been on keeps its own sub-pane sizes (each chart's, as shares of its column: js/panes.js)
   and sidebar width. The window moved to another one: once it rests there SETTLE_MS, that monitor's layout is shown.
   A monitor not seen before takes the layout of the last one used with the same shape (landscape or portrait), else the
   proportions on screen (layout-model.js deriveLayout: the price chart at least 40% of the column, the sidebar no wider
   than 28% of the window). Dragging a separator or the sidebar's edge changes the monitor the window is on, only.
   A monitor is known by its size and place (layout-model.js screenKey). Folds are the chart's, the same everywhere.
   Kept in this browser (localStorage MONITORS_KEY): monitors are this computer's, not the data folder's. The page is told
   nothing when its window changes monitor, so the screen is looked at four times a second (a few comparisons). */
import { state } from "./state.js";
import { forEachChart, chartById } from "./chart-instance.js";
import { setProportional, onPanesKept, paneSizes, applyPaneSizes, defaultPaneSizes } from "./panes.js";
import { setSidebarWidth, onSidebarWidth } from "./sidebar.js";
import { screenKey, cleanMonitors, likeMonitor, deriveLayout, SIDEBAR, sidebarFor } from "./layout-model.js";

export const MONITORS_KEY = "cd.monitorLayouts";
const LOOK_MS = 250, SETTLE_MS = 400;
let now = null, pending = null, timer = null, applying = false;

const storage = () => { try{ return window.localStorage; }catch{ return null; } };
/** Read anew each time: another Chartbook window keeps its own monitor's there too. */
function read(){ try{ return cleanMonitors(JSON.parse(storage()?.getItem(MONITORS_KEY) || "null")); }catch{ return {}; } }
const hereKey = () => screenKey(typeof window !== "undefined" ? window.screen : null);

/** The layout on screen: {w, h (the monitor's), side, cols: {chart id: {room, heights}}, at}. */
function current(){
  const cols = {};
  forEachChart(c => { const s = paneSizes(c); if(s) cols[c.id] = s; });
  return { w: window.screen.width, h: window.screen.height, side: state.sidebarWidth, cols, at: Date.now() };
}
function save(){
  if(!now || applying) return;
  const all = read(), was = all[now];
  const cur = current();
  // a chart not on the page now (another number of charts) keeps what it had here
  // (w, h: this monitor's own; the window may have left it already)
  all[now] = { ...cur, w: was?.w ?? cur.w, h: was?.h ?? cur.h, cols: { ...(was?.cols || {}), ...cur.cols } };
  try{ storage()?.setItem(MONITORS_KEY, JSON.stringify(cleanMonitors(all))); }catch{ /* full or blocked: this window only */ }
}
function show(layout){
  applying = true;
  try{
    setSidebarWidth(layout.side);
    for(const [id, s] of Object.entries(layout.cols)){ const c = chartById(id); if(c) applyPaneSizes(c, s); }
  }finally{ applying = false; }
}
/** The window is on monitor `key` now: its layout, or one made for it. */
function enter(key){
  save();                                              // the one being left, as it is (an indicator added since)
  const all = read(), known = all[key] || likeMonitor(all, window.screen);
  // (at boot the charts are not laid out yet: the proportions are the monitor's the window was on last)
  const last = Object.values(all).sort((a, b) => b.at - a.at)[0], next = known || (last ? deriveLayout(now ? current() : last, window.innerWidth) : null);
  now = key; pending = null;
  if(next) show(next);
  save();
}
/** One look at the screen (the timer's; tests call it with their own clock). */
export function lookAtMonitor(t = Date.now()){
  if(!now || document.hidden) return false;
  const key = hereKey();
  if(!key || key === now){ pending = null; return false; }
  const at = [key, window.screenX, window.screenY, window.outerWidth, window.outerHeight].join("|");
  if(!pending || pending.at !== at){ pending = { at, since: t }; return false; }     // still being moved
  if(t - pending.since < SETTLE_MS) return false;
  enter(key);
  return true;
}
/** The layout came from elsewhere (Import, Reset: main.js applyRemote): it is this monitor's now. */
export function monitorLayoutReplaced(){ save(); }
/** The command: the usual sizes again on this monitor. */
export function resetMonitorLayout(){
  applying = true;
  try{
    setSidebarWidth(sidebarFor(SIDEBAR.def, window.innerWidth));
    forEachChart(c => applyPaneSizes(c, defaultPaneSizes(c)));
  }finally{ applying = false; }
  save();
}
/** main.js boot, after the sidebar and the panes are wired. */
export function initMonitors(){
  if(timer != null || typeof window === "undefined") return;
  const key = hereKey();
  if(!key) return;
  setProportional(true);
  onPanesKept(save); onSidebarWidth(save);
  enter(key);
  timer = setInterval(() => lookAtMonitor(), LOOK_MS);
}
/** Tests. */
export function resetMonitorsForTests(){ clearInterval(timer); timer = null; now = pending = null; applying = false; setProportional(false); onPanesKept(null); onSidebarWidth(null); }
