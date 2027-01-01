// What a user sees and could not use in 2.3.2: a phone on its side, the first paint in another theme, menus over a view
// with its own theme, tiny prices, long symbols, the Options Lab under a finger, and words left from other versions.
import { MEDIA, layoutMode, tabBarBudgetTall } from "../js/responsive.js";
import { precFor, fmtPrice, fmtChg } from "../js/format.js";
import { themeRecord, scopeOf, wearTheme, initPopupThemes, TOAST_MS } from "../js/theme-scope.js";
import { emptyStateModel } from "../js/empty-state.js";
import { THEMES, themeIconHref } from "../js/theme.js";
import { APP_CSS, INDEX_HTML } from "./css-tokens.js";
import { cssRules } from "./a11y.test.js";

const node = !!globalThis.process?.versions?.node;
const read = async rel => node ? (await import("node:fs")).readFileSync(new URL(rel, import.meta.url), "utf8") : (await fetch(new URL(rel, import.meta.url))).text();
const EARLY = await read("../js/early-title.js");

/** js/early-title.js on a page with this storage: <html>'s dataset and what it set on the parts that were there. */
function early(store, { light = false } = {}){
  const el = (o = {}) => ({ attrs: {}, setAttribute(k, v){ this.attrs[k] = v; }, ...o });
  const html = el({ dataset: { theme: "ember-gold" } }), side = el(), meta = el(), icon = el(), logo = el();
  let ready = null;
  const document = { title: "ChartBook", documentElement: html, getElementById: id => id === "sidePanel" ? side : null,
    querySelector: s => s.startsWith("meta") ? meta : icon, querySelectorAll: () => [logo], addEventListener: (n, fn) => { ready = fn; } };
  class MO{ observe(){} disconnect(){} }
  new Function("localStorage", "document", "MutationObserver", "matchMedia", EARLY)({ getItem: k => store[k] ?? null }, document, MO, () => ({ matches: light }));
  ready?.();
  return { html: html.dataset, side: side.attrs, bar: meta.attrs.content, icon: icon.attrs.href, logo: logo.attrs.src };
}
/** An element as theme-scope.js uses one. */
function fake(name, { theme = "", parent = null, menu = false, hidden = false } = {}){
  const cls = new Set();
  const e = { name, nodeType: 1, hidden, parent, dataset: theme ? { theme, scheme: "mono" } : {}, ownerDocument: { documentElement: null },
    classList: { contains: c => cls.has(c), add: c => cls.add(c), remove: c => cls.delete(c) },
    matches: s => menu ? s.includes(".menu") : s.split(", ").includes("#" + name),
    closest(){ for(let x = this; x; x = x.parent) if(x.dataset.theme) return x; return null; } };
  return e;
}

export default function(t){
  t.test("a phone on its side keeps the phone's layout: the tablet's bars left 226 of its 390 px to the chart", a => {
    const m = layoutMode(844, true, 390);
    a.eq(m.name, "phone"); a.ok(m.short && m.tabBar && m.compact && m.rangeMenu, "its tab bar, compact top bar and range menu"); a.eq(m.sidebar, "view");
    a.eq(layoutMode(932, true, 430).name, "phone", "a large one");
    a.eq(layoutMode(844, false, 390).name, "tablet", "a low window with a mouse is no phone"); a.eq(layoutMode(1024, true, 768).name, "tablet"); a.eq(layoutMode(844, true).name, "tablet", "no height known");
    const up = layoutMode(390, true, 844); a.eq(up.name, "phone"); a.eq(up.short, false, "upright: as it was");
    a.eq(tabBarBudgetTall(390), 6); a.eq(tabBarBudgetTall(360), 6); a.eq(tabBarBudgetTall(320), 5);
    const short = cssRules(APP_CSS).filter(r => r.media.join() === MEDIA.short);
    a.ok(short.some(r => r.sel === "#strips" && /display:none/.test(r.decl)), "the strips are folded");
    a.ok(short.some(r => r.sel === "#app" && /"chart tabs"/.test(r.decl)), "the tab bar stands beside the chart");
    a.ok(!APP_CSS.includes("@media (max-width: 699.98px){"), "every phone rule holds on its side too");
  });
  t.test("the profit table on a phone: the page scrolls and the table keeps 300 px; on its side it stands beside what makes it (was 130 px, and 0)", a => {
    const rules = cssRules(APP_CSS), of = (media, sel) => rules.filter(r => r.media.join() === media && r.sel === sel).map(r => r.decl).join(";");
    a.ok(/height:300px/.test(of(MEDIA.phone, ".olab-root.is-fs .olab-vis")));
    a.ok(/overflow:hidden auto/.test(of(MEDIA.phone, ".olab-root.is-fs .olab-main:has(> .olab-vis)")));
    a.ok(/flex:1 1 100%; max-width:none/.test(of(MEDIA.phone, ".olab-ctrl-bar .olab-tpl-sel")), "the strategy's name whole");
    a.ok(/grid-column:2/.test(of(MEDIA.short, ".olab-root.is-fs .olab-main > .olab-vis")));
  });
  t.test("under a finger the Options Lab's buttons, pages and dates and Research's Open drawer are 40 px", a => {
    const rules = cssRules(APP_CSS).filter(r => /pointer: ?coarse/.test(r.media.join()));
    for(const sel of [".olab-tab", ".olab-mday", ".olab-btn", ".olab-mini-btn", ".olab-seg-b", ".olab-preset-b", ".olab-fs-sym", ".olab-flow-open", ".rs-side-toggle"])
      a.ok(rules.some(r => r.sel.split(",").some(s => s.trim() === sel) && /min-height:40px/.test(r.decl)), sel);
    a.ok(rules.some(r => r.sel === ".olab-mbar .olab-mday" && /min-width:40px/.test(r.decl)), "a date is 40 px wide too");
    a.ok(!rules.some(r => /\.olab-/.test(r.sel) && /min-height:36px/.test(r.decl)), "none at 36 px");
  });
  t.test("a coin under 0.0001 shows three figures of its price and a change that is not zero", a => {
    a.eq(fmtPrice(3.72e-6), "0.00000372"); a.eq(fmtChg(-2.9e-7, -7.23, precFor(3.72e-6)), "-0.00000029 (-7.23%)");
    a.eq(precFor(0.000045), 7); a.eq(precFor(1.234e-9), 11); a.eq(precFor(1e-30), 12, "12 at most");
    a.eq(precFor(0.0001), 6); a.eq(precFor(0.003717), 6); a.eq(precFor(0), 6); a.eq(precFor(0.5), 4); a.eq(precFor(754), 2);
  });
  t.test("the last theme is on the page before its first paint: every theme, the sidebar's own, the icon and the title bar", a => {
    for(const th of THEMES){
      const rec = themeRecord({ dataset: { theme: th.id, scheme: "mono" } }, { dataset: { theme: "light" } }, "#123456");
      const e = early({ "cd.lastTheme": JSON.stringify(rec) });
      a.eq(e.html.theme, th.id); a.eq(e.html.scheme, "mono"); a.eq(e.icon, themeIconHref(th.id)); a.eq(e.logo, themeIconHref(th.id)); a.eq(e.bar, "#123456");
      a.eq(e.side["data-theme"], th.id === "light" ? undefined : "light");
    }
    a.eq(early({}).html.theme, "ember-gold", "never opened: the default"); a.eq(early({}, { light: true }).html.theme, "light", "or the system's light");
    a.eq(early({ "cd.userdata": "{}" }, { light: true }).html.theme, "ember-gold", "data but no record yet");
    for(const bad of ["{", "7", '{"theme":"<x>"}', '{"theme":5}']) a.eq(early({ "cd.lastTheme": bad }).html.theme, "ember-gold", bad);
    a.ok(INDEX_HTML.indexOf("js/early-title.js") < INDEX_HTML.indexOf("css/tokens.css"), "before the stylesheets");
  });
  t.test("a menu, dialog or toast opened from a view with its own theme wears it; the next one, from the page, does not", a => {
    const seen = [], MO = globalThis.MutationObserver; let time = 1000;
    globalThis.MutationObserver = class{ constructor(fn){ this.fn = fn; this.els = []; seen.push(this); } observe(el){ this.els.push(el); } };
    try{
      const tab = fake("tab", { theme: "light" }), row = fake("row", { parent: tab }), chart = fake("chart"), menu = fake("menu", { menu: true }), dlg = fake("dlg", { hidden: true }), toasts = fake("toasts");
      const on = {}, body = { children: [menu, dlg] };
      initPopupThemes({ body, activeElement: null, addEventListener: (n, fn) => { on[n] = fn; }, getElementById: () => toasts }, () => time);
      const tell = el => seen.find(o => o.els.includes(el)).fn([{ target: el }]);
      on.pointerdown({ type: "pointerdown", target: row }); menu.classList.add("open"); tell(menu);
      a.eq(menu.dataset.theme, "light"); a.eq(menu.dataset.scheme, "mono");
      menu.classList.remove("open"); tell(menu); on.pointerdown({ type: "pointerdown", target: menu }); dlg.hidden = false; tell(dlg);
      a.eq(dlg.dataset.theme, "light", "a dialog its menu opens, too");
      const add = el => seen.find(o => o.els.includes(toasts)).fn([{ addedNodes: [el] }]), t1 = fake("t1"), t2 = fake("t2");
      add(t1); a.eq(t1.dataset.theme, "light"); time += TOAST_MS + 1; add(t2); a.eq(t2.dataset.theme, undefined, "a later toast (an alert) is the page's");
      on.pointerdown({ type: "pointerdown", target: chart }); menu.classList.add("open"); tell(menu); a.eq(menu.dataset.theme, undefined);
    } finally{ globalThis.MutationObserver = MO; }
    a.eq(scopeOf(null), null); const e = fake("e", { theme: "light" }); wearTheme(e, null); a.eq(e.dataset.scheme, undefined);
  });
  t.test("a long symbol's change goes under its price, whole; a narrow window's market strip puts the name over the price under a mouse too", a => {
    const css = cssRules(APP_CSS);
    a.ok(css.some(r => r.sel === "#quoteBox .q-main" && r.media.length && /flex-wrap:wrap/.test(r.decl)));
    a.ok(css.some(r => r.media.join() === MEDIA.phone && r.sel === ".ms-chip" && /flex-direction:column/.test(r.decl)));
    a.ok(css.some(r => r.media.join() === MEDIA.phone && r.sel === "#mktStrip" && /height:41px/.test(r.decl)));
  });
  t.test("a comfortable watchlist row: the name has the second line to itself, the after-hours move stands beside the symbol", a => {
    const d = s => cssRules(APP_CSS).filter(r => r.sel === `#watch[data-density="comfortable"] ${s}`).map(r => r.decl).join(";");
    a.ok(/order:1/.test(d(".wext"))); a.ok(/order:2; flex:0 0 100%/.test(d(".ws::after")), "a line ends after the move"); a.ok(/order:4; flex:1 1 0/.test(d(".wname")));
  });
  t.test("words: one name for the app, no edition; a phone's empty lists speak of a tap", async a => {
    for(const f of ["../js/welcome.js", "../js/settings.js", "../js/settings-registry.js"]) a.ok(!/uest edition"/.test(await read(f)), f);
    for(const f of ["../README.txt", "../How%20to%20start%20on%20Mac.txt", "../start.sh", "../Start%20Chartbook%20(Mac).command", "../server/keys.py"])
      for(const line of (await read(f)).split("\n")) if(!/^#/.test(line)) a.ok(!/Chartbook(?! \((Mac|Windows)\)|\.(bat|vbs|app|lnk|desktop)|\.$)/.test(line.replace(/Logs\/Chartbook/g, "")), f + ": " + line);
    for(const id of ["drawings", "alerts"]){ a.ok(!/click|Alt\+|rail/.test(emptyStateModel(id, { sym: "SPY" }, true).text), id); a.ok(/click/.test(emptyStateModel(id, { sym: "SPY" }).text), "with a mouse as before"); }
  });
  t.test("hints that say how to turn a setting on, and the Options Lab's small labels, are readable text", a => {
    const rules = cssRules(APP_CSS);
    a.ok(!rules.some(r => /\.set-row\.dis \.txt span/.test(r.sel) && /opacity/.test(r.decl)));
    for(const s of [".olab-fs-sym .olab-fs-caret", ".olab-hm-colbtn small", ".olab-exp-dte", ".olab-lane-tag"]) a.ok(rules.some(r => r.sel === s && /color:var\(--text-2\)/.test(r.decl)), s);
  });
  t.test("a tooltip inside a menu opens beside the menu: under its choice it covered the next ones", async a => {
    a.ok(/closest\("\[data-tip-beside\], \.menu"\)/.test(await read("../js/tooltip.js")));
  });
  t.test("Escape closes the sidebar's overlay when a click on its text left nothing focused", async a => {
    const src = await read("../js/layout.js");
    a.ok(/e\.key !== "Escape" \|\| e\.target !== document\.body \|\| sidebarMode\(\) === "docked"/.test(src) && /isMenuOpen\(\)\) return;/.test(src));
  });
}
