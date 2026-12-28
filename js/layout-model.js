/* ---------------- sidebar, pane and drawer sizes (item 44), pure: no DOM ----------------
   The numbers and decisions behind js/sidebar.js (tabbed, resizable sidebar), js/panes.js (the
   splitters between the main chart and its sub-panes) and js/drawer.js (the bottom drawer), so
   tests/layout.test.js can check them without a page:
   - the sidebar's width (220-520 px, 272 by default; double-click on its edge resets it);
   - the sub-panes' heights in a column of a given height (main pane at least 160 px, a sub-pane at
     least 60 px, a folded sub-pane 24 px: its label only), and what dragging a splitter does;
   - the keyboard steps of a separator (role="separator", either orientation);
   - the drawer's height;
   - the tab order of the rail, and which tab to show for a saved choice;
   - the drop position of a watchlist row dragged by its handle. */

export const SIDEBAR = Object.freeze({ min: 220, max: 520, def: 272 });
/** Item 46 fix round 1: `foldedTouch` is a folded pane's height under a finger (pointer: coarse),
    where its label's buttons are 40 px tall (app.css): 24 px would clip them to 24 px of target. */
export const PANE = Object.freeze({ mainMin: 160, paneMin: 60, paneMinPhone: 84, def: 118, folded: 24, foldedTouch: 40, split: 4 });
export const DRAWER = Object.freeze({ min: 120, top: 48, defFrac: 0.45 });
/** Keyboard steps of a separator (px): an arrow key, Shift + an arrow key. */
export const KEY_STEP = 8, KEY_STEP_BIG = 40;

const finite = v => typeof v === "number" && Number.isFinite(v);

/** A sidebar width the app accepts: a number between SIDEBAR.min and SIDEBAR.max (rounded), the
    default for anything else (a saved value from another version, a typo in an imported file). */
export function clampSidebarWidth(w){
  if(!finite(w)) return SIDEBAR.def;
  return Math.round(Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, w)));
}
/** The width while the sidebar's left edge is dragged from x0 to x (a drag to the left widens it). */
export const sidebarDragWidth = (w0, x0, x) => clampSidebarWidth(w0 + (x0 - x));

/** How far an arrow key moves a separator along its axis (px; negative = left / up), or null for
    any other key. `orientation` is the separator's: "vertical" (a left/right edge: ArrowLeft and
    ArrowRight move it) or "horizontal" (a top/bottom edge: ArrowUp and ArrowDown). */
export function separatorStep(key, shift, orientation){
  const step = shift ? KEY_STEP_BIG : KEY_STEP;
  if(orientation === "vertical"){ if(key === "ArrowLeft") return -step; if(key === "ArrowRight") return step; }
  else { if(key === "ArrowUp") return -step; if(key === "ArrowDown") return step; }
  return null;
}
/** The sidebar width after a key on its edge (a vertical separator whose value is the width), or
    null when the key does nothing: arrows move the edge (left = wider), Home / End give the
    narrowest / widest, Enter the default (as a double-click). */
export function sidebarKeyWidth(w, key, shift){
  if(key === "Home") return SIDEBAR.min;
  if(key === "End") return SIDEBAR.max;
  if(key === "Enter") return SIDEBAR.def;
  const d = separatorStep(key, shift, "vertical");
  return d == null ? null : clampSidebarWidth(w - d);
}

/** A sub-pane height the app keeps as a choice: at least PANE.paneMin (rounded), the default for
    anything that is not a number. */
export const cleanPaneHeight = h => finite(h) ? Math.max(PANE.paneMin, Math.round(h)) : PANE.def;

/* ---- local: one layout per monitor (js/monitors.js) ---- */
const MAX_MONITORS = 12, MAIN_SHARE = 0.4, SIDE_SHARE = 0.28, DEF_SHARE = 0.11;
/** What names a monitor: its size and place on the desktop ("1440x2560@2560,0"), or null when it cannot be told. */
export function screenKey(s){
  if(!s || !(s.width > 0) || !(s.height > 0)) return null;
  return `${Math.round(s.width)}x${Math.round(s.height)}@${Math.round(s.availLeft || 0)},${Math.round(s.availTop || 0)}`;
}
/** A pane nobody has sized, in a column `room` px tall: 118 px, or 11% of a tall one. */
export const defaultPaneHeight = room => Math.max(PANE.def, Math.round((finite(room) ? room : 0) * DEF_SHARE));
/** The sidebar for a window `width` px wide: as asked, but no more than 28% of it. */
export const sidebarFor = (w, width) => clampSidebarWidth(finite(width) && width > 0 ? Math.min(clampSidebarWidth(w), width * SIDE_SHARE) : w);
/** The saved layouts from anything: {key: {w, h, side, cols: {chart id: {room, heights: {pane key: px of room}}}, at}}; the
    MAX_MONITORS used last. */
export function cleanMonitors(x){
  const out = [], obj = o => !!o && typeof o === "object" && !Array.isArray(o);
  for(const [key, r] of Object.entries(obj(x) ? x : {})){
    if(!obj(r) || !(r.w > 0) || !(r.h > 0)) continue;
    const cols = {};
    for(const [id, c] of Object.entries(obj(r.cols) ? r.cols : {})){
      if(!obj(c) || !finite(c.room) || !(c.room > 0) || !obj(c.heights)) continue;
      cols[id] = { room: c.room, heights: Object.fromEntries(Object.entries(c.heights).filter(e => finite(e[1]) && e[1] > 0)),
                   open: (Array.isArray(c.open) ? c.open : []).filter(k => typeof k === "string") };
    }
    out.push([key, { w: r.w, h: r.h, side: clampSidebarWidth(r.side), cols, at: finite(r.at) ? r.at : 0 }]);
  }
  return Object.fromEntries(out.sort((a, b) => b[1].at - a[1].at).slice(0, MAX_MONITORS));
}
/** The layout used last on a monitor of the same shape as `scr` (portrait or landscape), or null. */
export function likeMonitor(all, scr){
  const tall = r => r.h > r.w, want = scr.height > scr.width;
  return Object.values(all).filter(r => tall(r) === want).sort((a, b) => b.at - a.at)[0] || null;
}
/** Layout `cur` for a monitor of a shape not seen before, in a window `width` px wide: the same shares, the sub-panes
    together at most 60% of the column (the price chart keeps 40%), the sidebar at most 28% of the window. */
export function deriveLayout(cur, width){
  const cols = {};
  for(const [id, c] of Object.entries(cur.cols)){
    const keys = c.open?.length ? c.open : Object.keys(c.heights), sum = keys.reduce((s, k) => s + (c.heights[k] || 0), 0), most = c.room * (1 - MAIN_SHARE);
    const f = sum > most ? most / sum : 1;
    cols[id] = { room: c.room, heights: Object.fromEntries(Object.entries(c.heights).map(([k, h]) => [k, h * f])) };
  }
  return { ...cur, side: sidebarFor(cur.side, width), cols };
}

/** Heights for the sub-panes of a column whose main pane and open sub-panes share `avail` px (the
    column's height without the stale banner and the splitters). `panes` = [{key, want, folded}]
    in stacking order. Folded panes get PANE.folded (their label). The others get their wanted
    height (at least the pane minimum); when that would leave the main pane less than its minimum
    they give back the difference in proportion to what each has above its own minimum, and if
    even the minimums do not fit, each keeps its minimum and the main pane gets what is left.
    Returns {main, heights: {key: px}}. The wanted heights are never changed by a fit (a window
    made smaller and then larger again shows the panes at their chosen heights). */
export function fitPaneHeights(avail, panes, { mainMin = PANE.mainMin, paneMin = PANE.paneMin, folded = PANE.folded } = {}){
  const heights = {}, open = [];
  let used = 0;
  for(const p of panes){
    if(p.folded){ heights[p.key] = folded; used += folded; continue; }
    const h = Math.max(paneMin, finite(p.want) ? Math.round(p.want) : PANE.def);
    heights[p.key] = h; used += h; open.push(p.key);
  }
  const room = Math.max(0, Math.round(avail) - mainMin);
  let over = used - room;
  if(over > 0 && open.length){
    const spare = open.map(k => heights[k] - paneMin);
    const total = spare.reduce((s, x) => s + x, 0);
    let take = Math.min(over, total);
    // whole pixels in proportion; the rounding remainder goes one pixel at a time to panes with spare left
    const cut = spare.map(s => total ? Math.floor(take * s / total) : 0);
    let rest = take - cut.reduce((s, x) => s + x, 0);
    for(let i = 0; rest > 0 && i < open.length * 2; i++){ const k = i % open.length; if(cut[k] < spare[k]){ cut[k]++; rest--; } }
    open.forEach((k, i) => { heights[k] -= cut[i]; used -= cut[i]; });
  }
  return { main: Math.max(0, Math.round(avail) - used), heights };
}

/** What dragging the splitter above sub-pane `idx` by `dy` px (down = positive) does to the
    heights at the start of the drag, `start` = {main, panes: [{key, h, folded}]} (stacking order).
    The splitter trades height between that pane and the nearest unfolded element above it (a
    sub-pane, or the main pane, which simply takes what is left), each kept at its minimum.
    Returns {key: height} for the sub-panes that change; {} for a folded pane (its splitter is
    fixed until it is unfolded). */
export function dragSplit(start, idx, dy, { mainMin = PANE.mainMin, paneMin = PANE.paneMin } = {}){
  const below = start.panes[idx];
  if(!below || below.folded) return {};
  let j = idx - 1;
  while(j >= 0 && start.panes[j].folded) j--;
  const aboveH = j < 0 ? start.main : start.panes[j].h, aboveMin = j < 0 ? mainMin : paneMin;
  const lo = -Math.max(0, aboveH - aboveMin), hi = Math.max(0, below.h - paneMin);
  const d = Math.round(Math.min(hi, Math.max(lo, finite(dy) ? dy : 0)));
  const out = { [below.key]: below.h - d };
  if(j >= 0) out[start.panes[j].key] = aboveH + d;
  return out;
}

/** Leave room below wrapped filters for actual rows on a narrow chart.
    A height chosen by dragging always takes precedence over the suggested height. */
export function clampDrawerHeight(h, avail, id = "", width = 0){
  const a = finite(avail) && avail > 0 ? avail : 0;
  const max = Math.max(DRAWER.min, a - DRAWER.top);
  const rows = id === "wltable" || id === "explorer";
  const suggested = id === "optlab" ? Math.max(460, Math.round(a * 0.72)) : rows ? (width > 0 && width <= 840 ? 460 : 350) : 0;
  const want = finite(h) && h > 0 ? h : Math.max(suggested, a * DRAWER.defFrac);
  return Math.round(Math.min(max, Math.max(DRAWER.min, want)));
}

const TAB_ID_RE = /^[a-z][a-z0-9-]*$/;
const TAB_ORDER_MAX = 32;
/** Clean a saved rail tab order: lowercase tab ids, deduplicated, capped at 32. */
export function cleanTabOrder(list){
  const out = [];
  for(const id of Array.isArray(list) ? list : []){
    if(typeof id !== "string" || !TAB_ID_RE.test(id) || out.includes(id)) continue;
    out.push(id);
    if(out.length >= TAB_ORDER_MAX) break;
  }
  return out;
}
/** All tabs sorted by `savedOrder` first, then `(order, seq)` for tabs not named in it. */
export function orderTabs(tabs, savedOrder = null){
  const ord = cleanTabOrder(savedOrder);
  if(!ord.length) return [...tabs].sort((a, b) => (a.order - b.order) || (a.seq - b.seq));
  const rank = new Map(ord.map((id, i) => [id, i]));
  return [...tabs].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Infinity;
    const rb = rank.has(b.id) ? rank.get(b.id) : Infinity;
    if(ra !== rb) return ra - rb;
    return (a.order - b.order) || (a.seq - b.seq);
  });
}
/** The rail's tabs in display order: by `savedOrder`, then `order` / `seq`. Tabs marked
    `hidden` (a tab that does not apply to the symbol on screen) are left out. */
export function railTabs(tabs, savedOrder = null){
  return orderTabs(tabs, savedOrder).filter(t => !t.hidden);
}
/** Reorder `fromId` inside `allIds` so it lands at insertion index `toVisibleIdx` (0..visibleIds.length,
    as dropIndex() returns) relative to `visibleIds`, while preserving hidden tabs' positions. */
export function reorderTabs(allIds, visibleIds, fromId, toVisibleIdx){
  const all = Array.isArray(allIds) ? allIds.slice() : [];
  const vis = Array.isArray(visibleIds) ? visibleIds.slice() : [];
  const fromVis = vis.indexOf(fromId);
  if(fromVis < 0 || !all.includes(fromId) || !Number.isInteger(toVisibleIdx)) return all;
  const clamped = Math.max(0, Math.min(vis.length, toVisibleIdx));
  // Dropping right before or right after itself is a no-op
  if(clamped === fromVis || clamped === fromVis + 1) return all;
  const target = clamped < vis.length ? vis[clamped] : null;
  const next = all.filter(id => id !== fromId);
  if(target == null){
    const lastVis = [...vis].reverse().find(id => id !== fromId);
    const at = lastVis != null ? next.indexOf(lastVis) + 1 : next.length;
    next.splice(at, 0, fromId);
  } else {
    const at = next.indexOf(target);
    next.splice(at < 0 ? next.length : at, 0, fromId);
  }
  return next;
}
/** The tab to show: the saved choice when it is on the rail, else the first tab (null: none). */
export const pickTab = (wanted, ids) => ids.includes(wanted) ? wanted : (ids[0] ?? null);

/** Where a row dragged by its handle would land: the insertion index (0..n) for a pointer at `y`,
    given the vertical midpoints of the rows in order. */
export function dropIndex(mids, y){
  let i = 0;
  while(i < mids.length && y > mids[i]) i++;
  return i;
}
/** `list` with the item at `from` moved to insertion index `to` (0..n, an index of the list as it
    was: dropping a row just above or just below itself leaves the order as it was). */
export function moveTo(list, from, to){
  const out = list.slice();
  if(!(from >= 0 && from < list.length) || !(to >= 0 && to <= list.length)) return out;
  const [x] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, x);
  return out;
}
