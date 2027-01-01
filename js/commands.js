/* ---------------- item 40: the app's commands ----------------
   Every shortcut, and what the palette lists besides (js/shortcuts.js; the spec: js/shortcuts-model.js). An
   item that adds a feature registers its commands here or in its own module. Item 39 part 2: the layouts (.,
   Tab / Shift+Tab and the palette's "layouts" source: js/cells.js). Item 18: G (go to a date), Home (the start of the data).
   The entries without run() are what a component takes itself while it has the focus, and the gestures: they
   are in the help overlay and take part in the collision check of their own scope. */
import { $, toast, focusNewestToast } from "./dom.js";
import { resetMonitorLayout } from "./monitors.js";
import { state, INTERVALS, RANGES, viewOnScreen } from "./state.js";
import { registerCommand, registerPaletteSource, runCommand, shortcutRegistry, paintKeyAttrs } from "./shortcuts.js";
import { openPalette } from "./palette.js";
import { openHelp } from "./help-overlay.js";
import { openSearch, setTypedPick } from "./search.js";
import { IND_DEFS } from "./chart.js";
import { activeColumn, activeChart } from "./chart-instance.js";   // item 39: the keys and the palette act on the active chart
import { TYPES } from "./chart-types.js";
import { LINE_SETS } from "./price-lines.js";
import { THEMES, SCHEMES, normTheme, normScheme } from "./theme.js";
import { TZ_MODES, normTz } from "./timezone.js";
import { normPrefs, PREF_DEFAULTS } from "./prefs.js";
import { chooseInterval, chooseRange, isRange, chooseType, toggleIndicator, nextTheme, setTheme, setScheme, setTimezone, setPref, RANGE_WORDS,
         addIndicator, removeIndicatorById, applyIndicatorTemplate } from "./toolbar.js";
import { instancesOf, instName, kindIds, kindOf, allTemplates, TOGGLE_IDS } from "./indicator-model.js";   // item 36
import { openIndicatorSettings } from "./ind-settings.js";
import { scaleModeNow, setScaleMode, setScaleInvert, setScaleLock, SCALE_MODES } from "./scale.js";
import { saveChartImage, copyChartImage } from "./screenshot.js";
import { exportCsv, copyTsv } from "./export.js";                       // item 27
import { openExplorer } from "./explorer.js";
import { stepWatchSymbol, watchReadOnly, addToWatch, isWatchMember, newSection } from "./watchlist.js";
import { selectList, openListMenu as openWatchlistMenu, addToList } from "./watchlists.js";
import { openResearch } from "./research.js";
import { openPlanning } from "./planning.js";
import { openOptLab, toggleOptLab, toggleOptLabFullscreen } from "./optlab.js";
import { toggleWatchTable, isWatchTableOpen } from "./watch-table.js";
import { activeOf } from "./watchlists-model.js";
import { toggleSidebar, isSidebarOpenNow, sidebarMode, sidebarReturn, selectTab, selectedTab, allSidebarTabs, onSidebarTabsChange, resetSidebarOrder } from "./sidebar.js";
import { openMore, showChartView } from "./layout.js";
import { setTool, undoDrawing, redoDrawing, clearDrawings, selectedDrawing, armedTool, deleteSelected, duplicateSelected, copySelected, pasteCopied,
         hasCopied, nudgeSelected, drawingsHidden, setDrawingsHidden } from "./drawings.js";
import { undoIndicatorRemoval } from "./legend.js";
import { chooseTool, allTools } from "./draw-rail.js";   // item 37 part 2
import { openAlertDialog } from "./alerts.js";
import { openNoteDialog } from "./notes.js";
import { openRiskDialog } from "./risk.js";
import { openTxDialog } from "./portfolio.js";
import { clearCompares } from "./compare.js";
import { registerSetting, openSettings, settingsRegistry, clearCachedHistory } from "./settings.js";
import { openDesktopDialog, desktopOffered } from "./desktop.js";
import { refreshNow } from "./feed.js";
import { openListMenu } from "./chart-menu.js";
import { openGoto, goToStart } from "./history.js";    // item 18
import { getDoc } from "./sync.js";
import { announceSoon } from "./announce.js";
import { stepCell, saveLayoutImage, layoutPaletteItems, cellsShown, toggleMaxCell, cellMaximised, saveAll } from "./cells.js";   // item 39 part 2

const pref = k => normPrefs(state.prefs)[k];
const say = t => announceSoon("command", t, 150);
/** Press a control of the bars (a compact bar's: its More panel first, so its menu opens beside it). */
function press(sel){
  const b = $(sel); if(!b) return;
  if(b.offsetParent === null && b.closest?.("#moreSheet")) openMore();
  b.focus?.({ preventScroll: true });
  b.click?.();
}
/* Where the focus is after a shortcut of the sidebar (fix round 1): where it was while that can still be seen, so the
   arrows, Home and End go on moving the chart; never on the rail, whose arrows change the tab (and open the sidebar
   again), unless it was there. The overlay (a narrower window) covers the chart: it takes the focus into its
   panel, so Escape closes it. */
const within = (sel, x) => { const p = $(sel); return !!p && !!x && p.contains(x); };
const onScreen = x => !!x && x.isConnected !== false && x.offsetParent !== null;
/** Focus into the shown tab's panel: the watchlist's row, what scrolls in it (the arrows scroll it then), or the panel itself. */
function focusPanel(){
  const tab = $("#sideTab-" + selectedTab()), panel = tab && $("#" + tab.getAttribute("aria-controls")); if(!panel) return;
  const scrolls = x => x.scrollHeight - x.clientHeight > 1 && typeof getComputedStyle === "function" && /auto|scroll/.test(getComputedStyle(x).overflowY);
  const to = panel.querySelector(".wrow[tabindex=\"0\"]") || [...panel.querySelectorAll("div,section")].find(scrolls) || panel;
  if(!to.hasAttribute("tabindex")){
    to.setAttribute("tabindex", "-1");                       // only while it has it: a click beside its controls takes no focus
    to.addEventListener("blur", () => to.removeAttribute("tabindex"), { once: true });
  }
  to.focus({ preventScroll: true });
}
/** The overlay just opened, or shows another tab: the focus into it, unless it is in it already. */
function overlayFocus(){
  const a = document.activeElement;
  if(sidebarMode() !== "overlay" || !isSidebarOpenNow() || (within("#side", a) && onScreen(a))) return false;
  focusPanel();
  return true;
}
/** The sidebar's panel shown or hidden. Hidden with the focus in the sidebar (a row, the rail): back to where it was when
    the overlay opened, else to the chart (sidebar.js sidebarReturn: never the rail). */
function toggleSide(){
  const inside = within("#side", document.activeElement);
  toggleSidebar();
  if(!isSidebarOpenNow()){ if(inside) sidebarReturn()?.focus?.(); }
  else overlayFocus();
}
/** A tab shown by its key (or the palette). On the rail the focus goes along; what was focused in the tab shown before
    is gone with it: to the chart. `label`: what is said ("": nothing, it has been). */
function showTab({ id, label }){
  const a = document.activeElement, rail = within("#sideTablist", a);
  selectTab(id, { focus: rail });
  if(rail || overlayFocus()) return;
  if(within("#sidePanel", a) && !onScreen(a) && sidebarMode() === "docked") activeColumn()?.focus?.();
  if(label) say(`${label}.`);
}
function toggleLog(){
  const log = scaleModeNow() === "log";
  setScaleMode(log ? "auto" : "log");
  say(log ? "Regular price scale." : "Logarithmic price scale.");
}
const IV_NAMES = { "tick": "Tick-by-tick", "1s": "1-second bars", "1m": "1-minute bars", "5m": "5-minute bars", "15m": "15-minute bars", "30m": "30-minute bars", "60m": "1-hour bars",
                   "3m": "3-minute bars", "2h": "2-hour bars", "4h": "4-hour bars", "12h": "12-hour bars",
                   "1d": "Daily bars", "1wk": "Weekly bars", "1mo": "Monthly bars" };
/** The codes typed for an interval, the one shown first. */
const IV_CODES = { "tick": [], "1s": ["1s"], "1m": ["1", "1m"], "5m": ["5", "5m"], "15m": ["15", "15m"], "30m": ["30", "30m"], "60m": ["60", "60m", "1h"],
                   "3m": ["3", "3m"], "2h": ["120", "2h"], "4h": ["240", "4h"], "12h": ["720", "12h"],   // local: TradingView's codes
                   "1d": ["D", "1D"], "1wk": ["W", "1W", "1wk"], "1mo": ["M", "1M", "1mo"] };

/** The keys that move the chart: not from the drawer over it, and up, down, Home and End not from the sidebar's panel
    (the watchlist, a tab's list), which they belong to. */
/* Item 39: the chart the keys and the palette act on (the active one), and its model. */
const chart = () => activeChart();
const cm = () => chart()?.model ?? state;
const onActive = fn => { const c = chart(); return c ? fn(c) : false; };
function onChart(e){
  const t = e && e.target;
  if(!t || typeof t.closest !== "function") return true;
  return !t.closest("#drawer") && !(/^(ArrowUp|ArrowDown|Home|End)$/.test(e.key) && t.closest("#sidePanel"));
}

/** Local: the arrows walk the watchlist wherever the focus is, as in TradingView, but the drawer's table keeps its own. */
const offDrawer = e => !/^Arrow/.test(e?.key || "") || !e.target?.closest?.("#drawer");

/* Local: TradingView's keys (https://www.tradingview.com/support/shortcuts/), each on its feature here. Where one took a
   key Chartbook had on something else, that moved to Alt+Shift+ the same letter (the calculator, the newest
   notification, the sidebar). Without a feature here: bar replay, trading, Pine, the Screener's screens. */
/** An arrow key moves the selected drawing first (not from the sidebar or the drawer). True when it did. */
const nudge = (bars, dy, ctx) => !ctx?.event?.target?.closest?.("#side, #drawer") && nudgeSelected(bars, dy);
/** Tab goes to the next chart only from a chart (or from nothing): anywhere else it moves the focus as always. */
const tabOnChart = e => { if(e?.key !== "Tab") return true; const t = e.target; return !t || t === document.body || !!t.matches?.("#chartCol, .cell"); };
const textSelected = () => typeof getSelection === "function" && !!String(getSelection() ?? "");
function togglePercent(){
  const on = scaleModeNow() === "pct";
  setScaleMode(on ? "auto" : "pct");
  say(on ? "Regular price scale." : "Percent price scale.");
}
function addShown(){
  const s = cm().symbol;
  if(isWatchMember(s)) toast(`${s} is in the watchlist already`, 2600, { id: "watch-add" });
  else if(addToWatch(s)) toast(`${s} added to the watchlist`, 2600, { id: "watch-add" });
}
function addShownTo(){
  const s = cm().symbol, lists = (getDoc()?.watchlists || []).filter(w => !w.auto), b = $("#symBtn");
  if(b && lists.length) openListMenu(lists.map(w => ({ label: `Add ${s} to “${w.name || "Watchlist"}”`, run: () => addToList(s, w.id) })), b);
}

function registerKeys(){
  const C = registerCommand;
  /* Everywhere */
  C({ id: "palette.open", label: "Command palette: every action, indicators, watchlists, symbols", group: "Everywhere", keys: ["Ctrl+K"], palette: false, run: () => openPalette() });
  C({ id: "help.open", label: "Keyboard shortcuts and gestures", group: "Everywhere", keys: ["?"], keywords: "help keys hotkeys", run: openHelp });
  C({ id: "toast.focus", label: "Go to the newest notification's button (Undo, Retry)", group: "Everywhere", keys: ["Alt+Shift+N"], palette: false, run: () => { focusNewestToast(); } });
  C({ id: "esc", label: "Close what is open; put the drawing tool down; give a drag up; put the selected drawing down", group: "Everywhere", keys: ["Escape"] });
  /* Symbol */
  C({ id: "search.type", label: "Symbol search (or click the symbol)", group: "Symbol", gesture: "Type any letter" });
  C({ id: "watch.prev", label: "Previous symbol of the watchlist", group: "Symbol", keys: ["ArrowUp"], repeat: true, when: offDrawer, run: c => { if(!nudge(0, -1, c)) step(-1, c); } });
  C({ id: "watch.next", label: "Next symbol of the watchlist", group: "Symbol", keys: ["ArrowDown"], repeat: true, when: offDrawer, run: c => { if(!nudge(0, 1, c)) step(1, c); } });
  C({ id: "watch.addShown", label: "Add the chart's symbol to the watchlist", group: "Symbol", keys: ["Alt+W"], keywords: "watchlist add", run: addShown });
  C({ id: "watch.addTo", label: "Add the chart's symbol to a watchlist of your choice", group: "Symbol", keys: ["Ctrl+Alt+W"], keywords: "watchlist add list", run: addShownTo });
  /* Interval */
  C({ id: "interval.type", label: "Change the interval (type it, then Enter)", group: "Interval", keys: [","], palette: false, run: () => openSearch("set", "", { typed: true }) });
  INTERVALS.forEach(([label, iv]) => C({ id: "interval." + iv, label: IV_NAMES[iv] || `${label} bars`, group: "Interval", keywords: `interval ${label}`,
    typed: IV_CODES[iv] || [], checked: () => cm().interval === iv, run: () => { showChartView(); chooseInterval(iv); } }));
  /* Chart */
  const pan = (id, label, keys, n, opts) => C({ id, label, group: "Chart", keys, repeat: true, when: onChart, run: ctx => { if(opts || !nudge(n, 0, ctx)) onActive(c => c.view.panBars(n, opts)); } });
  pan("chart.back", "Pan one bar back", ["ArrowLeft"], -1);
  pan("chart.forward", "Pan one bar forward", ["ArrowRight"], 1);
  pan("chart.pageBack", "Pan a page back", ["Ctrl+ArrowLeft"], -1, { page: true });
  pan("chart.pageForward", "Pan a page forward", ["Ctrl+ArrowRight"], 1, { page: true });
  C({ id: "chart.zoomIn", label: "Zoom in", group: "Chart", keys: ["Ctrl+ArrowUp"], repeat: true, when: onChart, run: () => { onActive(c => c.view.zoomBars(1)); } });
  C({ id: "chart.zoomOut", label: "Zoom out", group: "Chart", keys: ["Ctrl+ArrowDown"], repeat: true, when: onChart, run: () => { onActive(c => c.view.zoomBars(-1)); } });
  // item 18: Home goes to the start of available data (older bars asked first), not only of the bars loaded
  // local: TradingView's Alt+R: the default bar width, the latest bar at the right edge, every pane's price scale auto-fitted
  C({ id: "chart.reset", label: "Reset the chart view (time and price scales)", group: "Chart", keys: ["Alt+R"], keywords: "reset view fit auto scale zoom default",
      run: () => { onActive(c => { c.view.resetView?.(); }); } });
  C({ id: "chart.first", label: "Jump to the start of the data (earlier bars are loaded first)", group: "Chart", keys: ["Home", "Alt+Shift+ArrowLeft"], keywords: "oldest start first bar history", when: onChart, run: () => { onActive(c => goToStart(c)); } });
  C({ id: "chart.last", label: "Jump to the last bar", group: "Chart", keys: ["End", "Alt+Shift+ArrowRight"], keywords: "latest newest now", when: onChart, run: () => { onActive(c => c.view.jumpTo("last")); } });
  C({ id: "chart.goto", label: "Go to a date", group: "Chart", keys: ["Alt+G", "G"], keywords: "date jump history centre", when: onChart, run: () => { showChartView(); openGoto(); } });   // item 18
  C({ id: "indicators.menu", label: "Indicators", group: "Chart", keys: ["/"], keywords: "menu studies", run: () => press("#indBtn") });
  C({ id: "alert.new", label: "Alert at the last price", group: "Chart", keys: ["Alt+A"], keywords: "new add alarm notification", run: () => openAlertDialog() });
  C({ id: "risk.open", label: "Position size calculator", group: "Chart", keys: ["Alt+Shift+P"], keywords: "risk stop target shares", run: () => openRiskDialog() });
  C({ id: "image.save", label: "Save the chart image", group: "Chart", keys: ["Alt+S", "Ctrl+Alt+S"], keywords: "screenshot png picture download", run: () => { saveChartImage(); } });
  C({ id: "scale.log", label: "Log scale", group: "Chart", keys: ["Alt+L", "L"], keywords: "logarithmic price scale", checked: () => scaleModeNow() === "log", run: toggleLog });
  C({ id: "scale.percent", label: "Percent scale", group: "Chart", keys: ["Alt+P"], palette: false, checked: () => scaleModeNow() === "pct", run: togglePercent });
  // item 39 part 2: the layout menu (1 to 4 charts, sync, saved layouts) and the active chart of the layout
  C({ id: "layout.menu", label: "Chart layout: 1 to 4 charts, sync, saved layouts", group: "Chart", keys: ["."], keywords: "layout grid multi split charts timeframes load open",
      run: () => press("#layoutBtn") });
  // local: TradingView's Save: every change now (the charts' symbol and interval, the saved layout they came from)
  C({ id: "layout.saveKey", label: "Save all changes", group: "Chart", keys: ["Ctrl+S"], keywords: "save layout store", run: () => { saveAll(); } });
  C({ id: "cell.max", label: "Maximise the active chart of the layout, or restore it", group: "Chart", keys: ["Alt+Enter"], keywords: "layout cell maximize enlarge",
      when: () => cellsShown() > 1, checked: cellMaximised, run: () => { toggleMaxCell(); } });
  C({ id: "cell.next", label: "Next chart of the layout (it takes the toolbar and the keys)", group: "Chart", keys: ["Tab", "Alt+."], keywords: "layout cell active chart",
      when: e => cellsShown() > 1 && tabOnChart(e), run: () => { stepCell(1); } });
  C({ id: "cell.prev", label: "Previous chart of the layout", group: "Chart", keys: ["Shift+Tab", "Alt+,"], keywords: "layout cell active chart",
      when: e => cellsShown() > 1 && tabOnChart(e), run: () => { stepCell(-1); } });
  /* View */
  C({ id: "sidebar.toggle", label: "Show or hide the sidebar", group: "View", keys: ["Alt+Shift+W"], keywords: "panel watchlist", run: toggleSide });
  C({ id: "theme.next", label: "Next theme", group: "View", keys: ["T"], keywords: "ember gold bone ink midnight blue amethyst night lantern green light colours", run: () => { say(`Theme: ${nextTheme().label}.`); } });
  C({ id: "fullscreen", label: "Fullscreen", group: "View", keys: ["Shift+F", "F"], run: () => { $("#fsBtn")?.click?.(); } });
  /* what components take while they have the focus, and gestures */
  const I = (id, group, label, spec) => C({ id, group, label, ...spec });
  const W = (id, label, keys) => I(id, "Watchlist", label, { scope: "watchlist", keys });
  W("wl.open", "Open each symbol, up or down the list", ["ArrowUp", "ArrowDown"]);
  W("wl.ends", "First and last symbol", ["Home", "End"]);
  W("wl.next", "Next symbol, round and round", [" "]);
  W("wl.prev", "Previous symbol, round and round", ["Shift+ "]);
  W("wl.enter", "Open the row's symbol (on the add row: add one)", ["Enter"]);
  W("wl.move", "Move the symbol up or down (the ones picked, together), across sections (not while sorted)", ["Alt+ArrowUp", "Alt+ArrowDown"]);
  W("wl.flag", "Flag the symbol, or take its flag off", ["Alt+Enter"]);
  W("wl.menu", "The symbol's menu", ["Shift+F10", "ContextMenu"]);
  W("wl.remove", "Remove the symbol, or the ones picked (with Undo)", ["Delete", "Backspace"]);
  W("wl.unpick", "Back to one symbol picked", ["Escape"]);
  I("wl.pick", "Watchlist", "Pick one more symbol, or take it out (the chart stays)", { scope: "watchlist", gesture: "Ctrl+click a symbol" });
  I("wl.range", "Watchlist", "Pick the symbols between (with Ctrl: as well as the ones picked); drag one to move them all", { scope: "watchlist", gesture: "Shift+click a symbol" });
  I("notes.save", "Notes", "Add the entry being written; save the note dialog", { scope: "notes", keys: ["Ctrl+Enter"] });
  I("alert.save", "Alerts", "Save the alert being written", { scope: "alerts", keys: ["Ctrl+Enter"] });
  I("alert.remove", "Alerts", "Delete the alert in focus (with Undo)", { scope: "alerts", keys: ["Delete", "Shift+Backspace"] });
  I("alert.edit", "Alerts", "Edit it", { scope: "alerts", gesture: "Double-click an alert in the list" });
  const M = (id, label, keys) => I(id, "Menus and dialogs", label, { scope: "menus", keys });
  M("menu.move", "Move through a menu or a list", ["ArrowUp", "ArrowDown"]);
  M("menu.ends", "Its first and last entry", ["Home", "End"]);
  I("menu.letter", "Menus and dialogs", "The next entry that starts with it", { scope: "menus", gesture: "A letter" });
  M("menu.choose", "Choose", ["Enter", " "]);
  M("menu.close", "Close it, back to its button", ["Escape"]);
  const G = (id, gesture, label) => I(id, "Mouse and touch", label, { gesture });
  G("g.wheel", "Scroll wheel", "Zoom the time axis, keeping the right edge; with Ctrl, at the pointer; with Shift, move along it");
  G("g.pan", "Drag the chart", "Pan (a sideways scroll does too)");
  G("g.price", "Drag the price scale", "Stretch it; double-click it to fit again");
  G("g.time", "Drag the time axis", "Zoom; double-click it for the range's window again");
  G("g.goto", "Click the time axis", "Go to a date");                                   // item 18
  G("g.back", "Scroll or drag to the left edge", "Earlier bars load by themselves, to the start of the data");
  G("g.menu", "Right-click the chart", "Its menu: alert, horizontal line, note, position size at that price, copy the price, reset the view");
  G("g.scale", "Right-click the price scale", "Its menu: log, percent, invert, lock, lines, countdown");
  G("g.alert", "Alt+click the chart", "An alert at that price, at once; with several charts, maximise that one (or restore it)");
  G("g.alertdrag", "Drag an alert's line", "Move it (a click edits it; Escape gives a drag up)");
  G("g.pos", "Click a position's line", "The position size calculator; drag its stop, target or entry line to change it (Escape gives it up)");
  G("g.pick", "Pick on chart, in the calculator", "A click on the chart fills the level (Escape brings the calculator back)");
  G("g.split", "Drag between two panes", "Resize them; double-click for the usual height");
  G("g.panemax", "Double-click an indicator's pane", "Maximise it, or restore it (on its line: its settings); with Ctrl, fold or unfold it");
  G("g.side", "Drag the sidebar's edge", "Resize it; double-click to reset");
  G("g.row", "Drag a row's handle", "Reorder the watchlist");
  G("g.hold", "Press and hold (touch)", "Crosshair and values");
  /* item 37: the drawings (js/drawings.js; the toolbar, the list and the menu: js/draw-ui.js). Ctrl+Z and Ctrl+Y never
     reach a text box (onShortcutKey leaves typing alone: the box undoes its own text); Delete / Backspace and Ctrl+D only
     with a drawing selected (a watchlist row takes its Delete itself first; Ctrl+D is the browser's bookmark otherwise).
     Item 37 part 2: the magnet and stay-in-tool switches in the palette; Shift+drag (the measure) and Ctrl (the magnet the
     other way) as gestures. */
  const sel = () => selectedDrawing();
  C({ id: "draw.undo", label: "Undo the last drawing change", group: "Drawings", keys: ["Ctrl+Z"], keywords: "undo drawing back", run: () => { onActive(c => undoIndicatorRemoval(c) || undoDrawing(c)); } });
  C({ id: "draw.redo", label: "Redo the drawing change undone", group: "Drawings", keys: ["Ctrl+Y", "Ctrl+Shift+Z"], keywords: "redo drawing", run: () => { onActive(redoDrawing); } });
  C({ id: "draw.delete", label: "Delete the selected drawing", group: "Drawings", keys: ["Delete", "Backspace"], palette: false, when: () => !!sel(),
      run: () => { deleteSelected(); } });
  C({ id: "draw.duplicate", label: "Duplicate the selected drawing", group: "Drawings", keys: ["Ctrl+D"], palette: false, when: () => !!sel(),
      run: () => { duplicateSelected(); } });
  C({ id: "draw.copy", label: "Copy the selected drawing", group: "Drawings", keys: ["Ctrl+C"], palette: false, when: () => !!sel() && !textSelected(), run: () => { copySelected(); } });
  C({ id: "draw.paste", label: "Paste it (on another symbol or interval too)", group: "Drawings", keys: ["Ctrl+V"], palette: false, when: () => hasCopied(), run: () => { onActive(pasteCopied); } });
  C({ id: "draw.hideAll", label: "Hide or show all drawings", group: "Drawings", keys: ["Ctrl+Alt+H"], keywords: "visibility", checked: drawingsHidden,
      run: () => { const on = !drawingsHidden(); setDrawingsHidden(on); toast(on ? "Drawings hidden" : "Drawings shown", on ? 6000 : 2600, { id: "draw-hide", ...(on ? { action: { label: "Show", run: () => setDrawingsHidden(false) } } : {}) }); } });
  I("draw.nudge", "Drawings", "Move the selected drawing: a bar sideways, a pixel up or down", { gesture: "Arrow keys, with a drawing selected" });
  C({ id: "tool.trend.key", label: "Trend line tool", group: "Drawings", keys: ["Alt+T"], palette: false, run: () => { showChartView(); setTool("trend"); } });
  C({ id: "tool.hline.key", label: "Horizontal line tool", group: "Drawings", keys: ["Alt+H"], palette: false, run: () => { showChartView(); setTool("hline"); } });
  C({ id: "tool.hray.key", label: "Horizontal ray tool", group: "Drawings", keys: ["Alt+J"], palette: false, run: () => { showChartView(); chooseTool("hray"); } });
  C({ id: "tool.crossline.key", label: "Cross line tool", group: "Drawings", keys: ["Alt+C"], palette: false, run: () => { showChartView(); chooseTool("crossline"); } });
  C({ id: "tool.vline.key", label: "Vertical line tool", group: "Drawings", keys: ["Alt+V"], palette: false, run: () => { showChartView(); setTool("vline"); } });   // local: as in TradingView
  C({ id: "tool.rect.key", label: "Rectangle tool", group: "Drawings", keys: ["Alt+Shift+R"], palette: false, run: () => { showChartView(); setTool("rect"); } });   // local: Alt+R resets the chart, as in TradingView
  C({ id: "tool.fib.key", label: "Fibonacci retracement tool", group: "Drawings", keys: ["Alt+F", "Alt+B"], palette: false, run: () => { showChartView(); setTool("fib"); } });
  G("g.measure", "Shift+click or Shift+drag on the chart", "Measure: the price change, %, bars and days (no tool needed; the next click or Escape clears it)");
  G("g.magnet", "Hold Ctrl while drawing", "The magnet the other way: snap to the bar's open, high, low or close (or not, when it is on)");
  G("g.dshift", "Hold Shift while drawing", "Lines at 45° steps, rectangles square (a point dragged too); a whole drawing dragged moves along one axis");
  G("g.dmulti", "Ctrl+click drawings", "Select several: move, copy or delete them together");
  G("g.dclone", "Ctrl+drag a drawing", "Drag a copy of it away");
  G("g.dmid", "Middle-click a drawing", "Delete it (with Undo)");
  G("g.dtext", "Double-click a text label", "Edit its text");
  G("g.dnote", "Drag a note's bubble", "Pin the note to another bar");
  G("g.dsel", "Click a drawing", "Select it: its handles and its toolbar (colour, width, style, timeframes, lock, delete)");
  G("g.ddrag", "Drag a drawing or a handle", "Move it, or that point (a finger: select it first); Escape gives the drag up");
  G("g.dmenu", "Right-click a drawing", "Its menu: edit, duplicate, lock, hide, timeframes, alert, delete");
}
function step(dir, { event = null } = {}){
  // (a held key says it once, and a newer press takes the older message's place)
  if(stepWatchSymbol(dir, { t0: event?.timeStamp, repeat: !!event?.repeat }) == null && !event?.repeat)
    toast(state.watch.length ? "No other symbol to go to" : "The watchlist is empty", 2600, { id: "watch-step" });
}

/* Alt+1 ... Alt+9, Alt+0: the sidebar's tabs in rail order. A tab keeps its digit while it is off the rail
   (Financials for an index): the key then says so. */
let tabSig = "";
function syncTabs(){
  const tabs = allSidebarTabs(), sig = tabs.map(t => t.id).join();
  if(sig !== tabSig){
    tabSig = sig;
    tabs.forEach((t, i) => registerCommand({ id: "tab." + t.id, label: t.label, group: "Sidebar tabs", keywords: "tab panel", order: 100 + i, keys: i < 10 ? [`Alt+${(i + 1) % 10}`] : [],
      why: () => allSidebarTabs().find(x => x.id === t.id)?.hidden ? `${t.label} has nothing for ${viewOnScreen(state).symbol}` : "",
      run: () => showTab(t) }));
  }
  paintKeyAttrs();
}

/* what the palette lists without a key of its own */
function registerPalette(){
  const C = (id, group, label, run, more = {}) => registerCommand({ id, group, label, run, order: 200, ...more });
  C("panes.reset", "View", "Reset pane sizes and the sidebar on this monitor", () => { resetMonitorLayout(); toast("Pane sizes and sidebar reset on this monitor", 3000, { id: "panes-reset" }); }, { keywords: "layout default height proportions screen" });   // local
  C("sidebar.resetOrder", "View", "Reset sidebar icon order", () => { resetSidebarOrder(); toast("Sidebar icon order reset", 2600, { id: "sidebar-order" }); }, { keywords: "rail icons order drag default" });
  C("optlab.open", "Chart", "Options Lab: Strategy builder & P&L visualizer", () => toggleOptLab("build"), { keys: ["Alt+O"], keywords: "options strat calculator payoff heatmap greeks condor spread" });
  C("optlab.fullscreen", "Chart", "Options Lab: Fullscreen studio", () => toggleOptLabFullscreen("build"), { keys: ["Alt+Shift+O"], keywords: "options strat fullscreen studio visualizer" });
  C("optlab.optimizer", "Chart", "Options Lab: Strategy optimizer", () => openOptLab("optimizer"), { keywords: "options optimizer target price roi pop scan" });
  C("optlab.saved", "Chart", "Options Lab: Saved strategies", () => openOptLab("saved"), { keywords: "options saved strategies trades" });
  C("chart.focus", "Chart", "Focus the chart", () => { showChartView(); activeColumn()?.focus?.(); }, { keywords: "keyboard" });
  C("search.open", "Symbol", "Change symbol", () => openSearch("set"), { keywords: "open ticker" });
  C("search.local", "Symbol", "Search watchlist and saved symbols", () => openSearch("set","@"), { keywords:"local cache offline ticker find recently viewed" });
  C("watch.add", "Symbol", "Add a symbol to the watchlist", () => openSearch("add"), { when: () => !watchReadOnly() });
  C("research.statements", "Research", "Financial statements", () => openResearch("statements"), { keywords: "income balance sheet cash flow sec 10-k annual quarterly" });   // local
  C("research.compare", "Research", "Compare companies", () => openResearch("compare"), { keywords: "side by side ratios peers valuation growth margins debt" });
  C("research.valuation", "Research", "Fair value", () => openResearch("valuation"), { keywords: "valuation dcf discounted cash flow intrinsic worth dividend model" });
  C("research.filings", "Research", "Filings, insiders and owners", () => openResearch("filings"), { keywords: "sec 10-k 10-q 8-k form 4 insider institutions" });
  C("plan.targets", "Portfolio", "Target weights and rebalancing", () => openPlanning("targets"), { keywords: "plan rebalance allocation target weights trades new money" });   // local
  C("plan.stress", "Portfolio", "Stress tests", () => openPlanning("stress"), { keywords: "plan 2008 crash crisis dot-com covid rates shock scenario drawdown" });
  C("plan.worth", "Portfolio", "Net worth", () => openPlanning("worth"), { keywords: "plan assets debts property mortgage cash savings loans pension" });
  C("research.screener", "Research", "Screen the US market", () => openResearch("screener"), { keywords: "screener fundamentals p/e margin growth roe debt dividend filter" });
  C("compare.add", "Chart", "Compare with a symbol", () => openSearch("compare"), { keywords: "overlay ratio" });
  C("compare.clear", "Chart", "Remove every compare symbol", () => clearCompares(), { when: () => cm().compares.length > 0 });
  C("image.copy", "Chart", "Copy the chart image", () => { copyChartImage(); }, { keys: ["Ctrl+Shift+S"], keywords: "screenshot clipboard png" });
  // item 39 part 2: every chart of the layout in one image (with one chart: the image of the chart)
  C("image.layout", "Chart", "Save an image of the whole layout", () => { saveLayoutImage(); }, { keywords: "screenshot png picture layout grid charts",
    when: () => cellsShown() > 1 });
  // item 27: the bars and the indicators shown as a table (no keys of their own)
  C("data.explore", "Data", "Open data explorer", () => openExplorer(), { keys: ["Alt+D"], keywords: "data window inspect prices history date range indicators table ohlc csv tsv json" });
  C("data.history", "Data", "Browse saved history", () => openExplorer("cache"), { keywords: "cache offline saved prices local FRED series" });
  C("data.file", "Data", "Open a local CSV or TSV", () => openExplorer("file"), { keywords:"plot table data explorer history file import" });
  C("export.csvView", "Data", "Export CSV: bars in view", () => exportCsv("view"), { keywords: "download spreadsheet excel csv data table ohlc" });
  C("export.csvAll", "Data", "Export CSV: all loaded bars", () => exportCsv("all"), { keywords: "download spreadsheet excel csv data table ohlc history" });
  C("export.tsvView", "Data", "Copy as TSV: bars in view", () => { copyTsv("view"); }, { keywords: "clipboard spreadsheet paste excel sheets data table" });
  C("export.tsvAll", "Data", "Copy as TSV: all loaded bars", () => { copyTsv("all"); }, { keywords: "clipboard spreadsheet paste excel sheets data table" });
  C("cache.clear", "Data", "Clear cached history", () => { clearCachedHistory(); }, { keywords: "indexeddb offline storage bars disk" });
  C("scale.fit", "Price scale", "Fit the price scale to the bars in view", () => { onActive(c => c.view.fitPrice()); }, { keywords: "auto reset" });
  C("scale.invert", "Price scale", "Invert the price scale", () => setScaleInvert(!cm().scaleInvert), { keys: ["Alt+I"], checked: () => !!cm().scaleInvert });
  C("scale.lock", "Price scale", "Lock the price to bar ratio", () => setScaleLock(!cm().scaleLock), { checked: () => !!cm().scaleLock });
  C("scale.menu", "Price scale", "Price scale options", () => press("#scaleBtn"));
  C("tr", "Chart", "Total return (dividends reinvested)", () => $("#trBtn")?.click?.(), { checked: () => !!cm().totalReturn });
  C("ext", "Chart", "Extended hours", () => $("#extBtn")?.click?.(), { keys: ["Alt+Shift+E"], checked: () => !!cm().prepost, keywords: "pre-market after hours ext" });
  C("note.new", "Notes", "Add a note on this symbol", () => openNoteDialog(), { keys: ["Alt+N"], keywords: "journal thesis write" });
  C("note.journal", "Notes", "Search the journal", () => { setPref("notesScope", "journal"); selectTab("notes"); requestAnimationFrame(() => $("#ntQ")?.focus?.()); }, { keywords: "notes find" });
  C("tx.new", "Portfolio", "Add a transaction", () => openTxDialog(), { keywords: "buy sell portfolio" });
  C("privacy", "Portfolio", "Hide personal data on the chart", () => setPref("privacy", !pref("privacy")), { checked: () => pref("privacy"), keywords: "eye privacy" });
  C("wl.lists", "Watchlist", "Change the watchlist", () => { showTab({ id: "watch", label: "" }); openWatchlistMenu(); }, { keys: ["Shift+W"], keywords: "switch list" });
  C("wl.newSection", "Watchlist", "New watchlist section", () => { showTab({ id: "watch", label: "" }); newSection(); }, { when: () => !watchReadOnly(), keywords: "add section group header rename" });
  C("wl.table", "View", "Watchlist screener · table and heatmap", toggleWatchTable, { checked: isWatchTableOpen });
  C("strip", "View", "Market strip", () => setPref("stripOn", !pref("stripOn")), { checked: () => pref("stripOn") });
  C("refresh", "Data", "Refresh now", refreshNow, { keywords: "update fetch reload" });
  C("desktop", "View", "Get the desktop app", openDesktopDialog, { when: () => desktopOffered().entry, keywords: "install shortcut" });
  // item 37: the object list (the Drawings tab of js/draw-ui.js) and Clear; undo / redo have keys (registerKeys)
  C("draw.list", "Drawings", "Drawings on this symbol (the object list)", () => selectTab("drawings", { open: true }), { keywords: "object list tree drawings hide lock" });
  C("draw.clear", "Drawings", "Clear all drawings for this symbol", () => { onActive(clearDrawings); });
  // item 37 part 2: the rail's two switches (the settings drawMagnet / drawStay)
  C("draw.magnet", "Drawings", "Drawing magnet: snap to the bar's open, high, low or close", () => setPref("drawMagnet", !pref("drawMagnet")), { checked: () => pref("drawMagnet"), keywords: "snap ohlc magnet" });
  C("draw.stay", "Drawings", "Stay in drawing mode (draw several in a row)", () => setPref("drawStay", !pref("drawStay")), { checked: () => pref("drawStay"), keywords: "keep tool repeat" });

  // item 36: the indicators: add any kind (its defaults), the chart's instances (their settings, their removal), the
  // fixed toggles (checked), the templates
  registerPaletteSource("indicators", () => {
    const list = instancesOf(cm());
    return [
      // (the dialog itself is the command "Indicators", /: the top bar's button)
      // its label starts with the short name ("RSI (add: Relative strength index)"), so typing RSI names it (palette-model.js calls)
      ...kindIds().map(kindOf).map(k => ({ id: "ind.add." + k.id, label: k.name === k.short ? `${k.short} (add)` : `${k.short} (add: ${k.name.replace(/[()]/g, "")})`, group: "Indicators",
        keywords: `indicator add ${k.keywords}`, run: () => { const n = addIndicator(k.id); if(n) say(`${instName(n)} added.`); } })),
      ...list.map(x => ({ id: "ind.set." + x.id, label: `${instName(x)}: settings`, group: "Indicators", keywords: "indicator settings edit colour length",
        run: () => openIndicatorSettings(activeChart(), x.id) })),
      ...list.map(x => ({ id: "ind.rm." + x.id, label: `Remove ${instName(x)}`, group: "Indicators", keywords: "indicator remove delete",
        run: () => { if(removeIndicatorById(x.id)) say(`${instName(x)} removed.`); } })),
      ...IND_DEFS.filter(d => TOGGLE_IDS.includes(d.key)).map(d => ({ id: "ind." + d.key, label: d.name, group: "Indicators", keywords: "indicator add remove overlay pane",
        checked: !!cm().ind[d.key], run: () => { const on = toggleIndicator(d.key); say(`${d.name} ${on ? "on" : "off"}.`); } })),
      ...allTemplates(state.indTemplates).map(t => ({ id: "tpl." + t.id, label: `Indicator template: ${t.name}`, group: "Indicators", keywords: "template set apply indicators",
        run: () => { const done = applyIndicatorTemplate(t.id); if(done) say(`Template ${done.name} applied.`); } })),
    ];
  });
  registerPaletteSource("watchlists", () => {
    const d = getDoc(); if(!d || !Array.isArray(d.watchlists)) return [];
    const cur = activeOf(d);
    return d.watchlists.map(w => ({ id: "list." + w.id, label: w.name || "Watchlist", group: "Watchlists", keywords: "watchlist list switch", checked: w === cur,
      // (the tab as by its own key: the focus too; another list says its name itself)
      run: () => { const other = selectList(w.id); showTab({ id: "watch", label: other ? "" : w.name || "Watchlist" }); } }));
  });
  registerPaletteSource("types", () => TYPES.map(t => ({ id: "type." + t.id, label: t.name, group: "Chart type", keywords: "chart type style", checked: cm().type === t.id, run: () => chooseType(t.id) })));
  // (item 37 fix round 1: a tool with a key (Alt+T, Alt+H: the command its rail button names) lists it)
  // item 37 part 2: every tool of the rail's groups (js/draw-rail.js TOOLS), those in a fly-out too
  registerPaletteSource("tools", () => allTools().map(t => ({ id: "tool." + t.id, label: t.name, group: "Drawing", keywords: "draw tool", keys: t.keys,
    checked: armedTool() === t.id, run: () => { showChartView(); if(t.id === "cross") setTool("cross"); else chooseTool(t.id); } })));
  registerPaletteSource("ranges", () => RANGES.map(([label, r, iv]) => ({ id: `range.${r}.${iv}`, label: `Range: ${RANGE_WORDS[r] || label}`, group: "Range", keywords: label,
    checked: isRange(r, iv), run: () => { showChartView(); chooseRange(r, iv); } })));
  registerPaletteSource("scale", () => [
    ...SCALE_MODES.filter(m => m.id !== "log").map(m => ({ id: "scale." + m.id, label: `${m.name} scale`, group: "Price scale", keywords: "price axis", checked: scaleModeNow() === m.id, run: () => setScaleMode(m.id) })),
    ...LINE_SETS.map(s => ({ id: "line." + s.id, label: `${s.label}: line`, group: "Price scale", keywords: "price line", checked: pref(s.pref), run: () => setPref(s.pref, !pref(s.pref)) })),
    { id: "line.countdown", label: "Countdown to bar close", group: "Price scale", checked: pref("countdown"), run: () => setPref("countdown", !pref("countdown")) } ]);
  registerPaletteSource("themes", () => [
    ...THEMES.map(t => ({ id: "theme." + t.id, label: `${t.label} theme`, group: "Theme", keywords: "theme colours", checked: normTheme(state.theme) === t.id, run: () => setTheme(t.id) })),
    ...SCHEMES.map(x => ({ id: "scheme." + x.id, label: `${x.label} colours`, group: "Theme", keywords: "up down scheme", checked: normScheme(state.scheme) === x.id, run: () => setScheme(x.id) })) ]);
  registerPaletteSource("zones", () => TZ_MODES.map(m => ({ id: "tz." + m.id, label: `${m.label} time`, group: "Time zone", keywords: "time zone clock", checked: normTz(state.timezone) === m.id, run: () => setTimezone(m.id) })));
  registerPaletteSource("settings", () => settingsRegistry.sections().map(s => ({ id: "set." + s.id, label: `Settings: ${s.label}`, group: "Settings", keywords: "preferences options", run: () => openSettings(s.id) })));
  // item 39 part 2: the layouts (the arrangements, the sync switches, the saved layouts and Multi-timeframe, Save as)
  registerPaletteSource("layouts", layoutPaletteItems);
}

/** Register everything and hand the search its lookup (main.js boot, once the sidebar's tabs and the settings
    sections exist). */
let started = false;
export function initCommands(){
  registerKeys();
  registerPalette();
  // "5", "60", "D" typed on the chart: the interval, before any symbol (a letter may be a symbol too)
  setTypedPick(text => {
    const c = shortcutRegistry.typedFor(text);
    return c ? { symbol: c.typed[0], name: c.label, run: () => runCommand(c.id, { from: "typed" }), only: /^\d/.test(String(text).trim()) } : null;
  });
  syncTabs();
  registerSetting({ section: "about", id: "shortcuts", order: 10, label: "Keyboard shortcuts and gestures", kind: "action", hint: "Also with ? on the chart; Ctrl+K lists every command",
    action: "Show them", run: openHelp });
  registerSetting({ section: "chart", id: "letterKeys", order: 120, label: "Single-letter shortcuts", kind: "toggle", hint: "G, L, F and T, pressed alone (typing on searches for a symbol). Off: every letter starts the search at once",
    get: () => pref("letterKeys"), set: v => setPref("letterKeys", v), defaultValue: PREF_DEFAULTS.letterKeys });
  $("#palBtn")?.addEventListener("click", () => openPalette());
  if(!started) onSidebarTabsChange(syncTabs);
  started = true;
  for(const p of shortcutRegistry.problems()) console.error("shortcuts:", p);
}
