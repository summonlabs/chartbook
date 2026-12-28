/* Item 42: colour tokens, contrast, theme presets.
   - every contrast pair of tools/contrast.mjs meets its target in every theme and scheme (the
     numbers come from css/tokens.css itself; `node tools/contrast.mjs` prints them);
   - the hidden probe js/theme.js reads the chart colours from sees exactly what <html> shows
     (every theme block defines every token), and every chart-read token is a colour the library
     parses;
   - the chart palette of every theme and scheme is complete, cached per pair, and follows the
     scheme (monochrome = hollow up candles);
   - offline.html's copy of the tokens equals tokens.css;
   - color.js maths against known values; theme.js names and first-run preference; the menu keys.
   Runs in Node and in the self-test page (tests/css-tokens.js reads the files either way). */
import { parsedTokens, OFFLINE_HTML, pal, useCssTokens } from "./css-tokens.js";
import { parseTokenCss, tokensFor, contrastRows, contrastReport, evalColor, PAIRS } from "../tools/contrast.mjs";
import { parseColor, formatColor, normColor, withAlpha, mixColors, composite, contrast, luminance, libLabelText } from "../js/color.js";
import { THEME_IDS, SCHEME_IDS, normTheme, normScheme, systemTheme, chartPalette, setTokenSource, domTokenSource,
         paletteFromTokens, PALETTE_TOKENS, IND_TOKENS, PAGE_THEME_IDS, INHERIT_THEME, normPageThemes, resolvePageTheme,
         sidebarTabSlot, drawerSlot, applyViewThemeAttrs } from "../js/theme.js";
import { menuMove, menuTypeahead, isTypeaheadKey } from "../js/menu-nav.js";
import { IND_DEFS } from "../js/chart.js";

const r2 = x => Math.round(x * 100) / 100;

export default function(t){
  t.test("contrast: every listed pair meets its target in every theme and scheme", a => {
    const rows = contrastRows(parsedTokens);
    a.eq(rows.length, THEME_IDS.length * SCHEME_IDS.length * PAIRS.length, "every pair checked for every theme and scheme");
    const bad = rows.filter(r => !r.ok).map(r => `${r.theme}/${r.scheme} ${r.fg} on ${r.bg}: ${r2(r.ratio)} < ${r.target}`);
    a.eq(bad.join("; "), "", "pairs below target");
    // the plan's measured failures are fixed across all 5 dark themes and light
    const at = (th, fg, bg, sc = "green-red") => rows.find(r => r.theme === th && r.scheme === sc && r.fg === fg && r.bg === bg).ratio;
    for(const th of THEME_IDS.filter(x => x !== "light")){
      a.ok(at(th, "--text-2", "--surface-1") >= 4.5, `${th} secondary text on panels`);
      a.ok(at(th, "--text-3", "--bg") >= 3, `${th} tertiary text`);
      a.ok(at(th, "--accent-text", "--selected") >= 4.5, `${th} selected-button label`);
    }
    a.ok(at("light", "--text-3", "--bg") >= 3, "light tertiary text (was 1.95)");
    a.ok(at("light", "--up-text", "--bg") >= 4.5 && at("light", "--down-text", "--bg") >= 4.5, "light up/down text (was 3.00 / 3.49)");
    // fix round 1: sparklines are checked on every watchlist row background, the hovered and the active row too
    for(const fg of ["--up", "--down"]) for(const bg of ["--chart-bg", "--surface-1", "--hover", "--selected"])
      a.ok(rows.some(r => r.fg === fg && r.bg === bg && r.target === 3), `${fg} on ${bg} is a listed pair`);
    a.ok(at("light", "--up", "--selected") >= 3 && at("light", "--up", "--hover") >= 3, "light up sparkline on the active / hovered row (was 2.91 / 2.96)");
    a.ok(contrastReport(rows).includes("0 below target"), "the report says so");
  });

  t.test("contrast maths: WCAG luminance and ratios against known values", a => {
    a.near(contrast("#000000", "#ffffff"), 21, 1e-9, "black on white");
    a.near(contrast("#ffffff", "#ffffff"), 1, 1e-9, "same colour");
    a.near(r2(contrast("#777777", "#ffffff")), 4.48, 1e-9, "#777 on white (the classic just-below-AA grey)");
    a.near(r2(contrast("#787b86", "#1e222d")), 3.76, 1e-9, "the plan's measurement: old dark dim text on panel");
    a.near(r2(contrast("#50535e", "#131722")), 2.34, 1e-9, "old dark faint text on bg");
    a.near(r2(contrast("#2962ff", "#2f3443")), 2.53, 1e-9, "old dark selected button");
    a.near(r2(contrast("#26a69a", "#ffffff")), 3.00, 1e-9, "old light up text");
    a.near(r2(contrast("#ef5350", "#ffffff")), 3.49, 1e-9, "old light down text");
    a.near(luminance("#ffffff"), 1, 1e-12); a.near(luminance("#000000"), 0, 1e-12);
    // a translucent colour is painted over its background first
    a.near(contrast("rgba(0,0,0,0)", "#ffffff"), 1, 1e-9, "transparent text = the background");
    a.eq(libLabelText("#363a45"), "white", "the library letters a dark label in white"); a.eq(libLabelText("#d3d2cc"), "black");
  });

  t.test("color.js: parse and format the forms tokens and browsers use", a => {
    const eqc = (s, r, g, b, al, msg) => { const c = parseColor(s); a.ok(c, msg + " parses");
      a.near(c.r, r, 0.6, msg + " r"); a.near(c.g, g, 0.6, msg + " g"); a.near(c.b, b, 0.6, msg + " b"); a.near(c.a, al, 0.002, msg + " a"); };
    eqc("#2962ff", 41, 98, 255, 1, "#rrggbb"); eqc("#fff", 255, 255, 255, 1, "#rgb"); eqc("#00000080", 0, 0, 0, 128 / 255, "#rrggbbaa");
    eqc("rgba(38,166,154,.45)", 38, 166, 154, 0.45, "rgba commas"); eqc("rgb(38 166 154 / 45%)", 38, 166, 154, 0.45, "rgb space syntax");
    eqc("color(srgb 0.149 0.651 0.604 / 0.45)", 38, 166, 154, 0.45, "Chromium's color-mix serialisation");
    eqc("transparent", 0, 0, 0, 0, "transparent"); eqc(" RGB(1, 2, 3) ", 1, 2, 3, 1, "case and spaces");
    a.eq(parseColor("color-mix(in srgb, red 50%, blue)"), null, "color-mix is not a colour here");
    a.eq(parseColor("nope"), null); a.eq(parseColor(""), null); a.eq(parseColor(null), null);
    // the library's own regexes (vendored 4.2.0) accept what formatColor writes
    const LWC_RGB = /^rgb\(\s*(-?\d{1,10})\s*,\s*(-?\d{1,10})\s*,\s*(-?\d{1,10})\s*\)$/;
    const LWC_RGBA = /^rgba\(\s*(-?\d{1,10})\s*,\s*(-?\d{1,10})\s*,\s*(-?\d{1,10})\s*,\s*(-?\d*\.?\d+)\s*\)$/;
    a.ok(LWC_RGB.test(normColor("#2962ff")), normColor("#2962ff"));
    a.ok(LWC_RGBA.test(withAlpha("#26a69a", 0.45)), withAlpha("#26a69a", 0.45));
    // item 41: 5.3.0 reads a colour through the page's own CSS (a hidden element's computed colour) and then this regex,
    // so every form the browser knows is taken; what formatColor writes is also the computed form itself
    const LWC5 = /^rgba?\s*\((\d+),\s*(\d+),\s*(\d+)(?:,\s*(\d*\.?\d+))?\)$/;
    a.ok(LWC5.test(normColor("#2962ff")) && LWC5.test(withAlpha("#26a69a", 0.45)), "5.3.0's regex too");
    a.eq(withAlpha("#26a69a", 0.45), "rgba(38, 166, 154, 0.45)");
    a.eq(withAlpha("rgba(38,166,154,.5)", 0.5), "rgba(38, 166, 154, 0.25)", "alpha multiplies");
    a.eq(formatColor(mixColors("#ff0000", "#0000ff", 0.5)), "rgb(128, 0, 128)", "color-mix in srgb 50%");
    a.eq(formatColor(mixColors("#ff0000", "transparent", 0.15)), "rgba(255, 0, 0, 0.15)", "a 15% tint keeps its hue");
    a.eq(formatColor(composite("rgba(255,255,255,.5)", "#000000")), "rgb(128, 128, 128)");
    a.eq(formatColor(evalColor("color-mix(in srgb, #26a69a 15%, transparent)")), "rgba(38, 166, 154, 0.15)", "the tool evaluates color-mix");
  });

  t.test("tokens: the hidden probe sees what <html> shows; every theme defines every token", a => {
    const names = th => Object.keys(tokensFor(parsedTokens, { theme: th, scheme: "green-red", root: true })).sort().join();
    for(const th of THEME_IDS) a.eq(names(th), names("ember-gold"), `${th} defines the same tokens as ember-gold`);
    for(const th of THEME_IDS) for(const sc of SCHEME_IDS){
      const root = tokensFor(parsedTokens, { theme: th, scheme: sc, root: true });
      const probe = tokensFor(parsedTokens, { theme: th, scheme: sc, root: false });
      a.eq(JSON.stringify(probe), JSON.stringify(root), `${th}/${sc}: the probe resolves every token as <html> does`);
    }
    // a plain <html> with no attributes is the default theme
    const bare = tokensFor(parsedTokens, { theme: null, scheme: null, root: true });
    a.eq(bare["--bg"], tokensFor(parsedTokens, { theme: "ember-gold", scheme: "green-red", root: true })["--bg"], "no data-theme = ember-gold");
    // chart-read tokens are plain colours (or numbers), never color-mix: the library could not parse them
    const colorNames = PALETTE_TOKENS.filter(n => !n.includes("-alpha"));
    for(const th of THEME_IDS) for(const sc of SCHEME_IDS){
      const tk = tokensFor(parsedTokens, { theme: th, scheme: sc, root: false });
      for(const n of colorNames) a.ok(parseColor(tk[n]), `${th}/${sc} ${n} = "${tk[n]}" is a plain colour`);
      for(const n of PALETTE_TOKENS.filter(n => n.includes("-alpha"))) a.ok(Number.isFinite(parseFloat(tk[n])), `${th}/${sc} ${n} is a number`);
    }
    // the strict parser refuses selectors the cascade simulation does not understand
    let threw = false; try{ parseTokenCss(".x{--a:#fff}"); }catch(e){ threw = true; }
    a.ok(threw, "tokens.css may only use theme/scheme selectors");
  });

  t.test("palette: complete for every theme and scheme, cached per pair, scheme-dependent", a => {
    useCssTokens();
    for(const th of THEME_IDS) for(const sc of SCHEME_IDS){
      const p = pal(th, sc);
      a.eq(p.missing.join(), "", `${th}/${sc} has every token`);
      a.ok(p === pal(th, sc), `${th}/${sc}: the same object again (chart.js compares by identity)`);
      for(const k of ["bg", "text", "grid", "border", "cross", "label", "up", "down", "line", "draw", "volUp", "volDn", "histUp", "histDn"])
        a.ok(/^rgba?\(/.test(p[k]), `${th}/${sc} ${k} in the library's form: ${p[k]}`);
      for(const k of Object.keys(IND_TOKENS)) a.ok(/^rgba?\(/.test(p.ind[k]), `${th}/${sc} ind.${k}`);
      a.eq(parseColor(p.volUp).a, 0.45, "volume at the --vol-alpha opacity");
      a.eq(parseColor(p.volUpExt).a, 0.225, "extended-hours volume at half of it (item 19)");
      a.eq(p.candleUpBody === "rgba(0, 0, 0, 0)", sc === "mono", `${th}/${sc}: hollow up candles only in monochrome`);
      a.eq(p.candleDownBody, p.down, "down candles filled");
    }
    a.eq(pal("ember-gold").bg, normColor("#0e0903"), "Ember Gold background");
    a.eq(pal("ember-gold").line, normColor("#e5aa46"), "Ember Gold accent line");
    a.eq(pal("bone-ink").bg, normColor("#11100c"), "Bone & Ink background");
    a.eq(pal("midnight-blue").bg, normColor("#040b1b"), "Midnight Blue background");
    a.eq(pal("amethyst-night").bg, normColor("#080510"), "Amethyst Night background");
    a.eq(pal("lantern-green").bg, normColor("#040a06"), "Lantern Green background");
    a.eq(pal("light").bg, normColor("#ffffff"), "Light background");
    a.ok(pal("ember-gold", "green-red").up !== pal("ember-gold", "blue-orange").up, "the scheme changes up");
    a.eq(pal("light", "blue-orange").up, normColor("#1565c0"), "light has its own blue/orange");
    a.eq(pal("ember-gold").bg, pal("ember-gold", "mono").bg, "a scheme changes only the up/down colours");
    // every line indicator has a token
    for(const d of IND_DEFS.filter(d => d.kind === "line" || d.kind === "bb")) a.ok(IND_TOKENS[d.key], d.key + " has a colour token");
    // unknown names fall back to the defaults
    a.ok(chartPalette("nope", "nope") === pal("ember-gold", "green-red"), "unknown theme/scheme = ember-gold / green-red");
  });

  t.test("palette: token source, cache, missing tokens, and no DOM under Node", a => {
    let reads = 0;
    setTokenSource((th, sc) => { reads++; return n => n === "--chart-bg" ? (th === "light" ? "#ffffff" : "#000000") : n.includes("-alpha") ? ".5" : "#123456"; });
    try{
      const p1 = chartPalette("ember-gold", "mono"), p2 = chartPalette("ember-gold", "mono");
      a.ok(p1 === p2 && reads === 1, "read once per theme + scheme");
      a.eq(p1.bg, "rgb(0, 0, 0)"); a.eq(chartPalette("light").bg, "rgb(255, 255, 255)");
      setTokenSource(() => n => n === "--up" ? "" : "#123456");
      const p3 = chartPalette("ember-gold"), p4 = chartPalette("ember-gold");
      a.ok(p3.missing.includes("--up") && p3.up === "rgb(128, 128, 128)", "a missing token is listed, drawn grey");
      a.ok(p3 !== p4, "an incomplete palette is not cached (read again once the stylesheet is there)");
      // item 44 added --spark-fill-alpha (the watchlist sparkline's soft area fill), item 47
      // --watermark-alpha (the main pane's watermark): 9
      // item 36 part 2: an indicator's band, Ichimoku's cloud, a pane's shaded levels (two), the volume profile's rows (two): 19
      a.eq(paletteFromTokens(() => "#ffffff").missing.filter(n => n.includes("-alpha")).length, 19, "alphas must be numbers (item 24: the band's two)");
    }finally{ useCssTokens(); }
    if(typeof document === "undefined") a.eq(domTokenSource("ember-gold", "green-red"), null, "no document: no DOM source");
  });

  t.test("offline.html carries the same token values as tokens.css", a => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(OFFLINE_HTML)[1];
    const off = parseTokenCss(style, { strict: false });
    a.ok(off.rules.length >= 6, "its token blocks are read");
    const norm = v => normColor(v) ?? String(v).trim();
    let n = 0;
    for(const th of THEME_IDS){
      const mine = tokensFor(off, { theme: th, scheme: "green-red", root: true });
      const real = tokensFor(parsedTokens, { theme: th, scheme: "green-red", root: true });
      a.ok(Object.keys(mine).length >= 12, `${th}: offline.html defines its tokens`);
      for(const [k, v] of Object.entries(mine)){ a.eq(norm(v), norm(real[k]), `offline.html ${th} ${k}`); n++; }
    }
    a.ok(n >= 72, "every copied value compared");
    // its script picks the saved theme (migrating legacy IDs), or the system's light/dark when none was ever saved
    a.ok(/\(ember-gold\|bone-ink\|midnight-blue\|amethyst-night\|lantern-green\|light\)/.test(OFFLINE_HTML)
      && OFFLINE_HTML.includes("prefers-color-scheme: light")
      && OFFLINE_HTML.includes('walnut: "ember-gold"')
      && OFFLINE_HTML.includes('dark: "midnight-blue"'), "six themes + legacy migration + first-run preference");
  });

  t.test("theme names, legacy migration, first-run preference, page themes, menu keys", a => {
    a.eq(THEME_IDS.join(), "ember-gold,bone-ink,midnight-blue,amethyst-night,lantern-green,light"); a.eq(SCHEME_IDS.join(), "green-red,blue-orange,mono");
    a.eq(normTheme("lantern-green"), "lantern-green");
    a.eq(normTheme("walnut"), "ember-gold"); a.eq(normTheme("gold"), "ember-gold");
    a.eq(normTheme("dark"), "midnight-blue"); a.eq(normTheme("midnight"), "midnight-blue");
    a.eq(normTheme("sepia"), "ember-gold"); a.eq(normTheme(undefined), "ember-gold");
    a.eq(normTheme("x", null), null, "a caller can ask for null instead of the default");
    a.eq(normTheme("walnut", null), "ember-gold", "legacy ID migrates even with null fallback");
    a.eq(normScheme("mono"), "mono"); a.eq(normScheme(null), "green-red");
    a.eq(systemTheme({ matchMedia: q => ({ matches: q === "(prefers-color-scheme: light)" }) }), "light");
    a.eq(systemTheme({ matchMedia: () => ({ matches: false }) }), "ember-gold");
    a.eq(systemTheme({}), "ember-gold", "no matchMedia: the default");
    a.eq(systemTheme({ matchMedia(){ throw new Error("x"); } }), "ember-gold");
    // Page Themes pure helpers (1:1 with all 14 right-rail tabs + Chart + Settings)
    a.eq(PAGE_THEME_IDS.join(), "chart,settings,watch,details,performance,financials,research,optlab,news,markets,portfolio,alerts,calendar,notes,macro,drawings");
    const ptNorm = normPageThemes({ chart: "walnut", optlab: INHERIT_THEME, research: "dark", bad: "light", settings: "sepia", sidebar: "lantern-green", news: "bone-ink" });
    a.eq(ptNorm.chart, "ember-gold");
    a.eq(ptNorm.research, "midnight-blue");
    a.eq(ptNorm.news, "bone-ink", "explicit rail slot wins over legacy sidebar");
    a.eq(ptNorm.macro, "lantern-green", "legacy sidebar migrates to formerly-grouped rail slots");
    a.eq(ptNorm.details, "lantern-green");
    a.eq(ptNorm.drawings, "lantern-green");
    a.ok(!("optlab" in ptNorm) && !("watch" in ptNorm) && !("sidebar" in ptNorm), "legacy sidebar does not leak into watch/optlab or stay as a key");
    const offSt = { theme: "bone-ink", scheme: "mono", pageThemesOn: false, pageThemes: { research: "amethyst-night" } };
    a.eq(resolvePageTheme("research", offSt), "bone-ink", "off: inherits global");
    const onSt = { ...offSt, pageThemesOn: true, pageThemes: { chart: "midnight-blue", research: "amethyst-night", macro: "lantern-green" } };
    a.eq(resolvePageTheme("chart", onSt), "midnight-blue");
    a.eq(resolvePageTheme("research", onSt), "amethyst-night");
    a.eq(resolvePageTheme("macro", onSt), "lantern-green");
    a.eq(resolvePageTheme("settings", onSt), "bone-ink", "unset slot inherits global");
    a.eq(sidebarTabSlot("watch"), "watch"); a.eq(sidebarTabSlot("details"), "details"); a.eq(sidebarTabSlot("research"), "research");
    a.eq(sidebarTabSlot("optlab"), "optlab"); a.eq(sidebarTabSlot("news"), "news"); a.eq(sidebarTabSlot("drawings"), "drawings");
    a.eq(sidebarTabSlot("unknown"), "chart");
    a.eq(drawerSlot("optlab"), "optlab"); a.eq(drawerSlot("research"), "research"); a.eq(drawerSlot("wltable"), "watch");
    a.eq(drawerSlot("planning"), "portfolio"); a.eq(drawerSlot("pftable"), "portfolio"); a.eq(drawerSlot("explorer"), "chart");
    const elRoot = { dataset: {} }, elSame = { dataset: { theme: "light", scheme: "green-red" } }, elDiff = { dataset: {} };
    applyViewThemeAttrs(elRoot, "chart", onSt);
    a.eq(elRoot.dataset.theme + "/" + elRoot.dataset.scheme, "midnight-blue/mono");
    applyViewThemeAttrs(elSame, "optlab", { theme: "midnight-blue", scheme: "mono", pageThemesOn: true, pageThemes: { optlab: "midnight-blue" } });
    a.ok(!("theme" in elSame.dataset) && !("scheme" in elSame.dataset), "same as root: attrs cleared");
    applyViewThemeAttrs(elDiff, "research", onSt);
    a.eq(elDiff.dataset.theme + "/" + elDiff.dataset.scheme, "amethyst-night/mono", "different slot stamps both theme and scheme");
    // ArrowDown / ArrowUp wrap, Home / End, nothing focused yet, other keys
    a.eq(menuMove(0, 7, "ArrowDown"), 1); a.eq(menuMove(6, 7, "ArrowDown"), 0, "wraps to the first");
    a.eq(menuMove(0, 7, "ArrowUp"), 6, "wraps to the last"); a.eq(menuMove(3, 7, "Home"), 0); a.eq(menuMove(3, 7, "End"), 6);
    a.eq(menuMove(-1, 7, "ArrowDown"), 0); a.eq(menuMove(-1, 7, "ArrowUp"), 6);
    a.eq(menuMove(2, 7, "Enter"), null); a.eq(menuMove(0, 0, "ArrowDown"), null, "no items");
    // fix round 1: first-letter type-ahead over the theme menu's labels
    const L = ["Dark", "Light", "Midnight", "Gold", "Green / red", "Blue / orange", "Monochrome"];
    a.eq(menuTypeahead(L, 0, "m"), 2, "the next label starting with m"); a.eq(menuTypeahead(L, 2, "m"), 6, "again: the one after");
    a.eq(menuTypeahead(L, 6, "M"), 2, "wraps; either case"); a.eq(menuTypeahead(L, -1, "d"), 0, "nothing focused: from the top");
    a.eq(menuTypeahead(["Gold", "Green / red"], -1, "g"), 0, "nothing focused: the first match, not the second");
    a.eq(menuTypeahead(L, 0, "d"), 0, "the only match is the item itself: stays"); a.eq(menuTypeahead(L, 3, "g"), 4);
    a.eq(menuTypeahead(L, 0, "x"), null, "no label starts with it"); a.eq(menuTypeahead(L, 0, " "), null, "Space is not type-ahead");
    a.eq(menuTypeahead([], 0, "a"), null, "no items"); a.eq(menuTypeahead(L, 0, "ab"), null, "one character only");
    const k = (key, mods = {}) => isTypeaheadKey({ key, ...mods });
    a.ok(k("m") && k("M") && k("5") && k("="), "printable characters");
    a.ok(!k(" ") && !k("Enter") && !k("ArrowDown") && !k("Escape") && !k("Tab"), "Space and named keys are not");
    a.ok(!k("c", { ctrlKey: true }) && !k("c", { metaKey: true }) && !k("c", { altKey: true }), "shortcuts are not");
    a.ok(k("M", { shiftKey: true }), "Shift is a capital letter");
  });
}
