/* ---------------- Options Lab: P&L heatmap matrix table (OptionStrat / OPC style) ----------------
   - Sticky top date headers (click a column header to snap the Date/DTE slider to it)
   - Sticky left price axis showing price and % move from spot (highlights Spot & Breakeven rows)
   - Auto-centers vertical scroll on the Spot row when switching symbol/strategy/row count
   - Theme-safe color-mix() heat gradient clamped 0..42% for crisp contrast in all 4 themes & 3 schemes
   - Live hover / focus crosshair highlighting row + column and updating inspection readout with Greeks */
import { fmtPrice, fmtPct } from "./format.js";
import { fmtMatrixVal, fmtMoneyAbs, fmtSignedMoney } from "./optlab-model.js";

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
};

function heatStyle(intensity){
  if(!intensity || Math.abs(intensity) < 0.01) return "";
  const pct = Math.min(52, Math.round(Math.abs(intensity) * 52));
  const color = intensity > 0 ? "var(--up)" : "var(--down)";
  return `color-mix(in srgb, ${color} ${pct}%, var(--bg))`;
}

let lastAutoCenterKey = "";
let savedScrollTop = 0;

/** Render the interactive P&L matrix heatmap into `host` with OptionStrat-style 2-row month/day header
    and single-line compact price rows. */
export function renderHeatmap(host, matrix, { spot, summary, strategy = null, mode = "pnl", selectedCol = 0, prec = 2, onSelectCol = null } = {}){
  const prevScroll = host.querySelector?.(".olab-hm-scroll");
  if(prevScroll) savedScrollTop = prevScroll.scrollTop || 0;
  host.textContent = "";
  if(!matrix?.prices?.length || !matrix?.dates?.length){
    host.append(el("div", "olab-empty", "Add an option or stock leg to build the P&L matrix."));
    return;
  }

  const wrap = el("div", "olab-hm-wrap");
  const inspect = el("div", "olab-readout olab-hm-readout");
  inspect.setAttribute("aria-live", "polite");
  const scroller = el("div", "olab-hm-scroll");
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", "Profit and loss heatmap matrix");

  const table = el("table", "olab-hm");
  const thead = el("thead");
  const mrow = el("tr", "olab-hm-mrow");
  const drow = el("tr", "olab-hm-drow");

  const corner = el("th", "olab-hm-corner", "");
  corner.scope = "col";
  corner.rowSpan = 2;
  mrow.append(corner);

  // Build month groups for top header row (col 0, Now or the Overnight preview's open, spans both rows)
  const colHeads = [];
  const hasDayLabels = matrix.dates.some(d => d.dayLabel && d.dayLabel !== d.label);
  if(hasDayLabels){
    let i = 0;
    while(i < matrix.dates.length){
      const d = matrix.dates[i];
      if(i === 0 && !d.isExp){
        const th = el("th", "olab-hm-col olab-hm-now");
        th.scope = "col";
        th.rowSpan = 2;
        if(selectedCol === 0) th.classList.add("sel");
        const btn = el("button", "olab-hm-colbtn");
        btn.type = "button";
        btn.append(el("span", null, d.label), el("small", null, d.sub));
        btn.setAttribute("aria-pressed", String(selectedCol === 0));
        btn.title = `Select ${d.label} (${d.sub})`;
        btn.addEventListener("click", () => onSelectCol?.(0, d));
        th.append(btn);
        mrow.append(th);
        colHeads[0] = th;
        i++;
        continue;
      }
      const mk = d.monthKey || d.monthLabel || "";
      let j = i + 1;
      while(j < matrix.dates.length && (matrix.dates[j].monthKey || matrix.dates[j].monthLabel || "") === mk) j++;
      const mth = el("th", "olab-hm-mth", d.monthLabel || "");
      mth.scope = "colgroup";
      mth.colSpan = j - i;
      mrow.append(mth);
      for(let ci = i; ci < j; ci++){
        const cd = matrix.dates[ci];
        const th = el("th", "olab-hm-col");
        th.scope = "col";
        if(ci === selectedCol) th.classList.add("sel");
        if(cd.isExp) th.classList.add("exp");
        const btn = el("button", "olab-hm-colbtn olab-hm-daybtn");
        btn.type = "button";
        btn.textContent = cd.dayLabel || cd.label;
        btn.setAttribute("aria-pressed", String(ci === selectedCol));
        btn.title = `Select ${cd.label} (${cd.sub})`;
        btn.addEventListener("click", () => onSelectCol?.(ci, cd));
        th.append(btn);
        drow.append(th);
        colHeads[ci] = th;
      }
      i = j;
    }
    thead.append(mrow, drow);
  } else {
    corner.rowSpan = 1;
    matrix.dates.forEach((d, ci) => {
      const th = el("th", "olab-hm-col");
      th.scope = "col";
      if(ci === selectedCol) th.classList.add("sel");
      if(d.isExp) th.classList.add("exp");
      const btn = el("button", "olab-hm-colbtn");
      btn.type = "button";
      btn.append(el("span", null, d.label), el("small", null, d.sub));
      btn.setAttribute("aria-pressed", String(ci === selectedCol));
      btn.title = `Select ${d.label} (${d.sub})`;
      btn.addEventListener("click", () => onSelectCol?.(ci, d));
      th.append(btn);
      mrow.append(th);
      colHeads.push(th);
    });
    thead.append(mrow);
  }

  const closestRow = target => {
    let best = -1, dist = Infinity;
    for(let i = 0; i < matrix.prices.length; i++){
      const d = Math.abs(matrix.prices[i] - target);
      if(d < dist){ dist = d; best = i; }
    }
    return best;
  };
  const spotRi = closestRow(spot);
  const beRows = new Set((summary?.breakevens || [])
    .filter(b => b >= matrix.prices[matrix.prices.length - 1] && b <= matrix.prices[0])
    .map(closestRow));

  const tbody = el("tbody");
  const allRows = [];
  let prevHiRow = -1, prevHiCol = -1;

  const paintInspect = (ri, ci) => {
    const cell = matrix.cells[ri]?.[ci];
    const d = matrix.dates[ci];
    if(!cell || !d) return;
    const chg = spot > 0 ? (cell.price - spot) / spot : 0;
    const tone = v => v > 0.005 ? "up" : v < -0.005 ? "down" : "";
    inspect.textContent = "";
    const add = (lbl, val, cls = "") => {
      const box = el("span", "olab-ro-it");
      box.append(el("span", "olab-ro-l", lbl), el("span", "num " + cls, val));
      inspect.append(box);
    };
    add("Price", `${fmtPrice(cell.price, prec)} (${fmtPct(chg, { sign: true, digits: 1 })})`);
    add("Date", `${d.label} (${d.sub})`);
    add("P&L", fmtSignedMoney(cell.pnl, 0), tone(cell.pnl));
    add("ROI risk", `${cell.pctRisk >= 0 ? "+" : "−"}${Math.abs(cell.pctRisk).toFixed(1)}%`, tone(cell.pctRisk));
    add("Value", fmtMoneyAbs(cell.value, 0));
    add("Δ", cell.delta.toFixed(2));
    add("Γ", cell.gamma.toFixed(3));
    add("Θ", fmtSignedMoney(cell.theta, 2), tone(cell.theta));
    add("ν", fmtSignedMoney(cell.vega, 2));
  };

  const highlight = (ri, ci) => {
    if(prevHiRow >= 0 && allRows[prevHiRow]){
      allRows[prevHiRow].tr.classList.remove("hi-row");
      allRows[prevHiRow].cells[prevHiCol]?.classList.remove("hi-cell");
    }
    if(prevHiCol >= 0){
      colHeads[prevHiCol]?.classList.remove("hi-col");
      for(const rw of allRows) rw.cells[prevHiCol]?.classList.remove("hi-col");
    }
    prevHiRow = ri; prevHiCol = ci;
    if(ri >= 0 && ci >= 0 && allRows[ri]){
      allRows[ri].tr.classList.add("hi-row");
      allRows[ri].cells[ci]?.classList.add("hi-cell");
      colHeads[ci]?.classList.add("hi-col");
      for(const rw of allRows) rw.cells[ci]?.classList.add("hi-col");
      paintInspect(ri, ci);
    }
  };

  for(let ri = 0; ri < matrix.prices.length; ri++){
    const p = matrix.prices[ri];
    const chg = spot > 0 ? (p - spot) / spot : 0;
    const tr = el("tr");
    if(ri === spotRi) tr.classList.add("spot-row");
    else if(beRows.has(ri)) tr.classList.add("be-row");

    const rh = el("th", "olab-hm-price num");
    rh.scope = "row";
    const pxStr = p >= 100 ? `$${Math.round(p)}` : fmtPrice(p, prec).startsWith("$") ? fmtPrice(p, prec) : `$${fmtPrice(p, prec)}`;
    const pctAbs = Math.abs(chg * 100);
    const pctStr = `${chg >= 0 ? "" : "−"}${pctAbs >= 10 ? Math.round(pctAbs) : pctAbs.toFixed(1)}%`;
    rh.append(el("span", "olab-hm-px", pxStr), el("small", chg >= 0 ? "up" : "down", pctStr));
    tr.append(rh);

    const rowCells = [];
    for(let ci = 0; ci < matrix.dates.length; ci++){
      const c = matrix.cells[ri][ci];
      const td = el("td", "olab-hm-cell num", fmtMatrixVal(c.displayVal, mode));
      if(ci === selectedCol) td.classList.add("sel");
      const bg = heatStyle(c.intensity);
      if(bg) td.style.background = bg;
      td.dataset.r = String(ri);
      td.dataset.c = String(ci);
      tr.append(td);
      rowCells.push(td);
    }
    tbody.append(tr);
    allRows.push({ tr, cells: rowCells });
  }

  table.addEventListener("pointerover", e => {
    const td = e.target.closest?.(".olab-hm-cell");
    if(!td) return;
    highlight(+td.dataset.r, +td.dataset.c);
  });
  table.addEventListener("click", e => {
    const td = e.target.closest?.(".olab-hm-cell");
    if(!td) return;
    const ri = +td.dataset.r, ci = +td.dataset.c;
    highlight(ri, ci);
    if(onSelectCol && ci !== selectedCol) onSelectCol(ci, matrix.dates[ci]);
  });
  table.addEventListener("pointerleave", () => {
    if(spotRi >= 0 && selectedCol >= 0) highlight(spotRi, Math.min(selectedCol, matrix.dates.length - 1));
  });

  if(spotRi >= 0) paintInspect(spotRi, Math.min(Math.max(0, selectedCol), matrix.dates.length - 1));

  table.append(thead, tbody);
  scroller.append(table);
  wrap.append(inspect, scroller);
  host.append(wrap);

  // Auto-center vertically on Spot row when symbol, strategy, or row count changes
  const centerKey = `${strategy?.symbol || ""}|${strategy?.id || ""}|${matrix.prices.length}`;
  if(centerKey !== lastAutoCenterKey){
    lastAutoCenterKey = centerKey;
    if(typeof requestAnimationFrame === "function"){
      requestAnimationFrame(() => {
        const spotTr = allRows[spotRi]?.tr;
        if(!spotTr || !(scroller.clientHeight > 0)) return;
        const targetTop = spotTr.offsetTop - scroller.clientHeight / 2 + (spotTr.offsetHeight || 28) / 2;
        scroller.scrollTop = Math.max(0, targetTop);
      });
    }
  } else if(savedScrollTop > 0){
    scroller.scrollTop = savedScrollTop;
  }
}
