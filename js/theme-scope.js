/* ---------------- the theme where a theme of its own begins ----------------
   - rememberTheme: what this page shows now, kept in this browser for js/early-title.js, which puts it on the next
     page before its first paint.
   - initPopupThemes: with per-view themes on, a menu, dialog, tooltip or toast opened from a view shows that view's
     theme. They stand outside the view (at the end of <body>), so they showed the chart's: a dark menu on a light
     watchlist. What was pressed last says where a popup comes from; a view that has the page's theme carries none of
     its own (theme.js applyViewThemeAttrs), and its popups carry none either. */
import { themeIconHref } from "./theme.js";

const LAST_THEME = "cd.lastTheme";
let kept = null;
/** The record early-title.js reads: the page's theme and scheme, the sidebar's own theme, the icon, the title bar's colour. */
export function themeRecord(html, side, bar = ""){
  const theme = html?.dataset?.theme || "";
  return { theme, scheme: html?.dataset?.scheme || "", side: side?.dataset?.theme || theme, icon: themeIconHref(theme), bar };
}
/** Keep the theme shown now for the next start, and every change of it (main.js boot, once the saved theme is on the page). */
export function rememberTheme(doc = globalThis.document){
  const html = doc?.documentElement, side = doc?.getElementById?.("sidePanel") || null;
  if(!html?.dataset) return;
  const save = () => {
    let bar = "";
    try{ bar = getComputedStyle(html).getPropertyValue("--surface-1").trim(); }catch{}
    const s = JSON.stringify(themeRecord(html, side, bar));
    if(s === kept || !html.dataset.theme) return;
    kept = s;
    try{ localStorage.setItem(LAST_THEME, s); }catch{}
  };
  save();
  if(typeof MutationObserver !== "function") return;
  const seen = new MutationObserver(save);
  for(const el of [html, side]) if(el) seen.observe(el, { attributes: true, attributeFilter: ["data-theme", "data-scheme"] });
}

/** The theme and scheme of the view `el` stands in, or null for the page's own. (A theme's swatch, drawn in the theme it
    offers, is aria-hidden: no view.) */
export function scopeOf(el){
  let box = el?.closest?.("[data-theme]");
  while(box && box.getAttribute?.("aria-hidden") === "true") box = box.parentElement?.closest("[data-theme]");
  return box && box !== box.ownerDocument?.documentElement && box.dataset.theme ? { theme: box.dataset.theme, scheme: box.dataset.scheme || "" } : null;
}
/** Show `el` in a scope's theme (null: the page's). */
export function wearTheme(el, scope){
  if(!el?.dataset) return;
  if(!scope){ if(el.dataset.theme){ delete el.dataset.theme; delete el.dataset.scheme; } return; }
  if(el.dataset.theme !== scope.theme) el.dataset.theme = scope.theme;
  if(el.dataset.scheme !== scope.scheme) el.dataset.scheme = scope.scheme;
}

/** What the page shows over itself that has no view: the page, the views that set their own theme (toolbar.js
    syncPageThemes), the welcome, the phone's link. */
const NOT_POPUPS = "#app, #setWrap, #optlabFs, #welWrap, #lanPairWrap, #feedAnnounce, #tip, #toasts, .lan-knock, .olab-leg-pop, .olab-drag-tip, .skip-link, script";
/** A toast this long after the press that led to it still belongs to it; a later one (an alert) is the page's. */
export const TOAST_MS = 1500;
const shown = el => !el.hidden && (!el.matches(".menu, #modalWrap") || el.classList.contains("open"));

let from = null, at = 0;
export function initPopupThemes(doc = globalThis.document, now = () => Date.now()){
  if(!doc?.body || typeof MutationObserver !== "function") return;
  const press = e => { from = scopeOf(e.type === "keydown" && doc.activeElement ? doc.activeElement : e.target); at = now(); };
  doc.addEventListener("pointerdown", press, true);
  doc.addEventListener("keydown", press, true);
  const open = new WeakSet();
  const look = el => {
    const on = shown(el);
    if(on && !open.has(el)) wearTheme(el, from);
    if(on) open.add(el); else open.delete(el);
  };
  const seen = new MutationObserver(list => { for(const el of new Set(list.map(m => m.target))) look(el); });
  const watch = el => {
    if(el.nodeType !== 1 || el.matches(NOT_POPUPS)) return;
    look(el);
    seen.observe(el, { attributes: true, attributeFilter: ["hidden", "class"] });
  };
  for(const el of doc.body.children) watch(el);
  new MutationObserver(list => { for(const m of list) for(const el of m.addedNodes) watch(el); }).observe(doc.body, { childList: true });
  const toasts = doc.getElementById("toasts");
  if(toasts) new MutationObserver(list => { for(const m of list) for(const el of m.addedNodes) if(el.nodeType === 1) wearTheme(el, now() - at < TOAST_MS ? from : null); })
    .observe(toasts, { childList: true });
}
