/* ---------------- Options Lab: high-DPI SVG payoff diagram & mini spark (no innerHTML) ----------------
   Renders:
   - Horizontal gridlines & $0 zero-profit baseline
   - Optional 1σ shaded log-normal probability density bell curve
   - Profit (--up) & Loss (--down) shaded polygons + split-colored expiration curve (clipPath)
   - Smooth T+N theoretical payoff curve (--accent)
   - Optional right-axis Greek overlay curve (--warn, dashed)
   - Current spot dashed vertical marker, breakeven dots & labels, strike ticks
   - Interactive crosshair (pointer, touch, ArrowLeft/ArrowRight) with live readout bar */
import { fmtPrice, fmtPct, DASH } from "./format.js";
import { fmtSignedMoney, fmtMoneyAbs } from "./optlab-model.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const e = document.createElementNS(SVG_NS, tag);
  for(const [k, v] of Object.entries(attrs)) if(v != null) e.setAttribute(k, String(v));
  return e;
};
const divEl = (cls, text) => {
  const e = document.createElement("div");
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
};
const spEl = (cls, text) => {
  const e = document.createElement("span");
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
};

let clipSeq = 0;

function yValsOf(points, mode){
  if(mode === "pctRisk") return points.map(p => [p.expPctRisk, p.curPctRisk]);
  if(mode === "pctCost") return points.map(p => [p.expPctCost, p.curPctCost]);
  if(mode === "value") return points.map(p => [p.expVal, p.curVal]);
  return points.map(p => [p.expPnl, p.curPnl]);
}
function fmtAxisY(v, mode){
  if(mode === "pctRisk" || mode === "pctCost"){
    const a = Math.abs(v);
    return `${v < 0 ? "−" : v > 0 ? "+" : ""}${a >= 100 ? Math.round(a) : a.toFixed(0)}%`;
  }
  if(mode === "value") return fmtMoneyAbs(v, 0);
  return fmtSignedMoney(v, 0);
}
const GREEK_META = {
  delta: { label: "Delta", fmt: v => v.toFixed(2) },
  gamma: { label: "Gamma", fmt: v => v.toFixed(3) },
  theta: { label: "Theta/d", fmt: v => fmtSignedMoney(v, 2) },
  vega: { label: "Vega", fmt: v => fmtSignedMoney(v, 2) },
};

/** Build a compact mini SVG payoff spark for the Sidebar tab & Optimizer rows. */
export function renderMiniPayoffSvg(points, { width = 180, height = 52, spot = null, ariaLabel = "Payoff sparkline" } = {}){
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "olab-spark", role: "img", "aria-label": ariaLabel, preserveAspectRatio: "none" });
  if(!points?.length) return svg;
  const ys = points.map(p => p.expPnl != null ? p.expPnl : p.pnl);
  const xs = points.map(p => p.price);
  const xMin = xs[0], xMax = xs[xs.length - 1] || xMin + 1;
  let yMin = Math.min(0, ...ys), yMax = Math.max(0, ...ys);
  if(yMax - yMin < 1){ yMin -= 1; yMax += 1; }
  const pad = 4, w = width - pad * 2, h = height - pad * 2;
  const sx = x => pad + ((x - xMin) / (xMax - xMin)) * w;
  const sy = y => pad + (1 - (y - yMin) / (yMax - yMin)) * h;
  const y0 = sy(0);
  const uid = "olm" + (++clipSeq);
  const defs = svgEl("defs");
  const cUp = svgEl("clipPath", { id: uid + "u" });
  cUp.append(svgEl("rect", { x: 0, y: 0, width, height: Math.max(0, y0) }));
  const cDn = svgEl("clipPath", { id: uid + "d" });
  cDn.append(svgEl("rect", { x: 0, y: y0, width, height: Math.max(0, height - y0) }));
  defs.append(cUp, cDn);
  svg.append(defs);

  const linePts = points.map((p, i) => `${sx(p.price).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join(" ");
  const areaD = `M${sx(xMin).toFixed(1)},${y0.toFixed(1)} L${points.map((p, i) => `${sx(p.price).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join(" L")} L${sx(xMax).toFixed(1)},${y0.toFixed(1)} Z`;

  svg.append(svgEl("path", { d: areaD, class: "olab-fill-up", "clip-path": `url(#${uid}u)` }));
  svg.append(svgEl("path", { d: areaD, class: "olab-fill-dn", "clip-path": `url(#${uid}d)` }));
  svg.append(svgEl("line", { x1: pad, y1: y0.toFixed(1), x2: width - pad, y2: y0.toFixed(1), class: "olab-zero" }));
  svg.append(svgEl("polyline", { points: linePts, class: "olab-line-up", "clip-path": `url(#${uid}u)` }));
  svg.append(svgEl("polyline", { points: linePts, class: "olab-line-dn", "clip-path": `url(#${uid}d)` }));
  if(points[0].curPnl != null){
    const curPts = points.map(p => `${sx(p.price).toFixed(1)},${sy(p.curPnl).toFixed(1)}`).join(" ");
    svg.append(svgEl("polyline", { points: curPts, class: "olab-line-cur-mini" }));
  }
  if(spot != null && spot >= xMin && spot <= xMax){
    const xS = sx(spot).toFixed(1);
    svg.append(svgEl("line", { x1: xS, y1: pad, x2: xS, y2: height - pad, class: "olab-spot-line" }));
  }
  return svg;
}

/** Build a rich OptionStrat-style payoff SVG for Optimizer Recommendation Cards.
    Shows Y/X ticks, green/red payoff fills, $0 line, dashed Spot, blue Breakeven line(s) + top label,
    and amber Target line(s) (supports dual targetLo/targetHi for Directional sentiment). */
export function renderRecCardChart(points, { spot, targetPrice = null, targetLo = null, targetHi = null, breakevens = [], prec = 2, width = 300, height = 136, ariaLabel = "Strategy payoff chart" } = {}){
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "olab-rec-svg", role: "img", "aria-label": ariaLabel });
  if(!points?.length) return svg;
  const padL = 48, padR = 10, padT = 18, padB = 22;
  const pw = width - padL - padR, ph = height - padT - padB;
  const xs = points.map(p => p.price);
  const ys = points.map(p => p.pnl);
  const xMin = xs[0], xMax = xs[xs.length - 1] || xMin + 1;
  let yMin = Math.min(0, ...ys), yMax = Math.max(0, ...ys);
  if(yMax - yMin < 10){ yMin -= 10; yMax += 10; }
  const yPad = (yMax - yMin) * 0.14;
  yMin -= yPad; yMax += yPad;
  const sx = x => padL + ((x - xMin) / (xMax - xMin)) * pw;
  const sy = y => padT + (1 - (y - yMin) / (yMax - yMin)) * ph;
  const y0 = Math.max(padT, Math.min(padT + ph, sy(0)));

  const uid = "olr" + (++clipSeq);
  const defs = svgEl("defs");
  const cPlot = svgEl("clipPath", { id: uid + "p" });
  cPlot.append(svgEl("rect", { x: padL, y: padT, width: pw, height: ph }));
  const cUp = svgEl("clipPath", { id: uid + "u" });
  cUp.append(svgEl("rect", { x: padL, y: padT, width: pw, height: Math.max(0, y0 - padT) }));
  const cDn = svgEl("clipPath", { id: uid + "d" });
  cDn.append(svgEl("rect", { x: padL, y: y0, width: pw, height: Math.max(0, padT + ph - y0) }));
  defs.append(cPlot, cUp, cDn);
  svg.append(defs);

  // Horizontal grid + Y labels (3-4 clean ticks)
  for(const frac of [0, 0.33, 0.67, 1]){
    const v = yMin + (yMax - yMin) * frac;
    const y = sy(v);
    svg.append(svgEl("line", { x1: padL, y1: y.toFixed(1), x2: padL + pw, y2: y.toFixed(1), class: "olab-grid" }));
    const lbl = svgEl("text", { x: padL - 5, y: (y + 3).toFixed(1), "text-anchor": "end", class: "olab-rec-axis" });
    lbl.textContent = fmtSignedMoney(v, 0).replace(/^\+/, "");
    svg.append(lbl);
  }

  // X ticks (4 evenly spaced dollar values, with the decimals that tell them apart)
  const xDec = Math.max(0, Math.min(8, Math.ceil(-Math.log10((xMax - xMin) / 4))));
  for(let i = 0; i < 4; i++){
    const p = xMin + ((xMax - xMin) * (i + 0.4)) / 3.8;
    const xp = sx(p);
    const lbl = svgEl("text", { x: xp.toFixed(1), y: height - 6, "text-anchor": "middle", class: "olab-rec-axis" });
    lbl.textContent = `$${p.toFixed(xDec)}`;
    svg.append(lbl);
  }

  const lineCoords = points.map((p, i) => `${sx(p.price).toFixed(1)},${sy(ys[i]).toFixed(1)}`);
  const areaD = `M${sx(xMin).toFixed(1)},${y0.toFixed(1)} L${lineCoords.join(" L")} L${sx(xMax).toFixed(1)},${y0.toFixed(1)} Z`;
  const plotG = svgEl("g", { "clip-path": `url(#${uid}p)` });
  plotG.append(svgEl("path", { d: areaD, class: "olab-fill-up", "clip-path": `url(#${uid}u)` }));
  plotG.append(svgEl("path", { d: areaD, class: "olab-fill-dn", "clip-path": `url(#${uid}d)` }));
  plotG.append(svgEl("polyline", { points: lineCoords.join(" "), class: "olab-line-up", "clip-path": `url(#${uid}u)` }));
  plotG.append(svgEl("polyline", { points: lineCoords.join(" "), class: "olab-line-dn", "clip-path": `url(#${uid}d)` }));
  svg.append(plotG);

  // $0 baseline
  svg.append(svgEl("line", { x1: padL, y1: y0.toFixed(1), x2: padL + pw, y2: y0.toFixed(1), class: "olab-zero" }));

  // Spot dashed line
  if(spot != null && spot >= xMin && spot <= xMax){
    const xS = sx(spot).toFixed(1);
    svg.append(svgEl("line", { x1: xS, y1: padT, x2: xS, y2: padT + ph, class: "olab-spot-line" }));
  }

  // Amber Target line(s)
  const targets = (targetLo != null && targetHi != null) ? [targetLo, targetHi] : (targetPrice != null ? [targetPrice] : []);
  for(const tg of targets){
    if(tg >= xMin && tg <= xMax){
      const xT = sx(tg).toFixed(1);
      svg.append(svgEl("line", { x1: xT, y1: padT, x2: xT, y2: padT + ph, class: "olab-rec-target" }));
    }
  }

  // Blue Breakeven vertical line(s) + top label(s)
  const beX = (breakevens || []).slice(0, 2).filter(be => be >= xMin && be <= xMax).map(sx), BE_W = 46;
  if(beX.length === 2 && beX[1] - beX[0] < BE_W){            // two labels side by side, not on top of each other
    const mid = Math.max(padL + BE_W - 7, Math.min(width - padR - BE_W + 7, (beX[0] + beX[1]) / 2));
    beX[0] = mid - BE_W / 2; beX[1] = mid + BE_W / 2;
  }
  for(const be of (breakevens || []).slice(0, 2)){
    if(be >= xMin && be <= xMax){
      const xB = sx(be);
      svg.append(svgEl("line", { x1: xB.toFixed(1), y1: padT, x2: xB.toFixed(1), y2: padT + ph, class: "olab-rec-be" }));
      const bLbl = svgEl("text", { x: Math.max(padL + 16, Math.min(width - padR - 16, beX.shift())).toFixed(1), y: (padT - 5).toFixed(1), "text-anchor": "middle", class: "olab-rec-be-txt" });
      bLbl.textContent = fmtPrice(be, prec).startsWith("$") ? fmtPrice(be, prec) : `$${fmtPrice(be, prec)}`;
      svg.append(bLbl);
    }
  }
  return svg;
}

/** Render the interactive Options Lab payoff diagram into `host`. */
export function renderPayoffChart(host, curves, { spot, summary, strategy, mode = "pnl", showProb = true, greekOverlay = "none", prec = 2, onHover = null } = {}){
  host.textContent = "";
  const pts = curves?.points || [];
  if(!pts.length){
    host.append(divEl("olab-empty", "Add an option or stock leg to plot its payoff diagram."));
    return;
  }

  const wrap = divEl("olab-chart-wrap");
  const readout = divEl("olab-readout");
  readout.setAttribute("aria-live", "polite");
  const stage = divEl("olab-chart-stage");
  stage.tabIndex = 0;
  stage.setAttribute("role", "img");
  stage.setAttribute("aria-label", `Payoff diagram for ${strategy?.name || "strategy"}. Use left and right arrow keys to inspect prices.`);

  const hasGreek = greekOverlay !== "none" && GREEK_META[greekOverlay];
  const cw = host.clientWidth || 0;
  const ch = host.clientHeight ? Math.max(180, host.clientHeight - 58) : 0;
  const W = cw >= 320 ? Math.round(cw) : 760;
  const H = ch >= 180 ? Math.round(ch) : 290;
  const padL = 68, padR = hasGreek ? 62 : 20, padT = 18, padB = 34;
  const pw = Math.max(100, W - padL - padR), ph = Math.max(80, H - padT - padB);

  const xMin = pts[0].price, xMax = pts[pts.length - 1].price || xMin + 1;
  const pairs = yValsOf(pts, mode);
  let yMin = mode === "value" ? 0 : 0, yMax = 0;
  for(const [e, c] of pairs){
    yMin = Math.min(yMin, e, c);
    yMax = Math.max(yMax, e, c);
  }
  if(yMax - yMin < 1e-3){ yMin -= 10; yMax += 10; }
  const yPad = (yMax - yMin) * 0.12;
  yMin -= yPad; yMax += yPad;
  if(mode !== "value" && yMin > 0) yMin = -yPad * 0.4;
  if(mode !== "value" && yMax < 0) yMax = yPad * 0.4;

  const sx = x => padL + ((x - xMin) / (xMax - xMin)) * pw;
  const sy = y => padT + (1 - (y - yMin) / (yMax - yMin)) * ph;
  const y0 = mode === "value" ? sy(0) : sy(0);
  const yZeroClamped = Math.max(padT, Math.min(padT + ph, y0));

  const uid = "olp" + (++clipSeq);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "olab-svg" });
  const defs = svgEl("defs");
  const cPlot = svgEl("clipPath", { id: uid + "p" });
  cPlot.append(svgEl("rect", { x: padL, y: padT, width: pw, height: ph }));
  const cUp = svgEl("clipPath", { id: uid + "u" });
  cUp.append(svgEl("rect", { x: padL, y: padT, width: pw, height: Math.max(0, yZeroClamped - padT) }));
  const cDn = svgEl("clipPath", { id: uid + "d" });
  cDn.append(svgEl("rect", { x: padL, y: yZeroClamped, width: pw, height: Math.max(0, padT + ph - yZeroClamped) }));
  defs.append(cPlot, cUp, cDn);
  svg.append(defs);

  // Gridlines & Y labels
  const yTicks = 5;
  for(let i = 0; i <= yTicks; i++){
    const v = yMin + ((yMax - yMin) * i) / yTicks;
    const y = sy(v);
    svg.append(svgEl("line", { x1: padL, y1: y.toFixed(1), x2: padL + pw, y2: y.toFixed(1), class: "olab-grid" }));
    const lbl = svgEl("text", { x: padL - 8, y: (y + 3.5).toFixed(1), "text-anchor": "end", class: "olab-axis-txt" });
    lbl.textContent = fmtAxisY(v, mode);
    svg.append(lbl);
  }

  // Optional 1σ probability bell curve behind profit fills
  if(showProb && pts.some(p => p.probDensity > 0)){
    const base = padT + ph;
    const bellH = ph * 0.42;
    const pathD = `M${sx(xMin).toFixed(1)},${base.toFixed(1)} L` +
      pts.map(p => `${sx(p.price).toFixed(1)},${(base - p.probDensity * bellH).toFixed(1)}`).join(" L") +
      ` L${sx(xMax).toFixed(1)},${base.toFixed(1)} Z`;
    svg.append(svgEl("path", { d: pathD, class: "olab-prob-fill", "clip-path": `url(#${uid}p)` }));
  }

  // Zero profit baseline
  if(mode !== "value" || (y0 >= padT && y0 <= padT + ph)){
    svg.append(svgEl("line", { x1: padL, y1: yZeroClamped.toFixed(1), x2: padL + pw, y2: yZeroClamped.toFixed(1), class: "olab-zero" }));
  }

  // Expiration payoff filled polygons & split-colored polyline
  const expCoords = pts.map((p, i) => `${sx(p.price).toFixed(1)},${sy(pairs[i][0]).toFixed(1)}`);
  const expLine = expCoords.join(" ");
  const expArea = `M${sx(xMin).toFixed(1)},${yZeroClamped.toFixed(1)} L${expCoords.join(" L")} L${sx(xMax).toFixed(1)},${yZeroClamped.toFixed(1)} Z`;

  const plotG = svgEl("g", { "clip-path": `url(#${uid}p)` });
  if(mode !== "value"){
    plotG.append(svgEl("path", { d: expArea, class: "olab-fill-up", "clip-path": `url(#${uid}u)` }));
    plotG.append(svgEl("path", { d: expArea, class: "olab-fill-dn", "clip-path": `url(#${uid}d)` }));
    plotG.append(svgEl("polyline", { points: expLine, class: "olab-line-up", "clip-path": `url(#${uid}u)` }));
    plotG.append(svgEl("polyline", { points: expLine, class: "olab-line-dn", "clip-path": `url(#${uid}d)` }));
  } else {
    plotG.append(svgEl("polyline", { points: expLine, class: "olab-line-exp-val" }));
  }

  // T+N theoretical payoff line
  const curLine = pts.map((p, i) => `${sx(p.price).toFixed(1)},${sy(pairs[i][1]).toFixed(1)}`).join(" ");
  plotG.append(svgEl("polyline", { points: curLine, class: "olab-line-cur" }));

  // Optional secondary right-axis Greek overlay
  if(hasGreek){
    const gVals = pts.map(p => p[greekOverlay]);
    let gMin = Math.min(...gVals), gMax = Math.max(...gVals);
    if(gMax - gMin < 1e-6){ gMin -= 1; gMax += 1; }
    const gPad = (gMax - gMin) * 0.1;
    gMin -= gPad; gMax += gPad;
    const gy = v => padT + (1 - (v - gMin) / (gMax - gMin)) * ph;
    const gPts = pts.map((p, i) => `${sx(p.price).toFixed(1)},${gy(gVals[i]).toFixed(1)}`).join(" ");
    plotG.append(svgEl("polyline", { points: gPts, class: "olab-line-greek" }));
    for(const v of [gMin, (gMin + gMax) / 2, gMax]){
      const t = svgEl("text", { x: W - padR + 7, y: (gy(v) + 3.5).toFixed(1), class: "olab-axis-greek" });
      t.textContent = GREEK_META[greekOverlay].fmt(v);
      svg.append(t);
    }
  }
  svg.append(plotG);

  // Strike ticks along X-axis
  const strikes = [...new Set((strategy?.legs || []).filter(l => l.enabled !== false && l.kind !== "stock" && l.strike >= xMin && l.strike <= xMax).map(l => l.strike))];
  for(const k of strikes){
    const xk = sx(k);
    svg.append(svgEl("line", { x1: xk.toFixed(1), y1: padT + ph, x2: xk.toFixed(1), y2: padT + ph + 5, class: "olab-strike-tick" }));
  }

  // X-axis labels
  const xTicks = 6;
  for(let i = 0; i <= xTicks; i++){
    const p = xMin + ((xMax - xMin) * i) / xTicks;
    const xp = sx(p);
    const lbl = svgEl("text", { x: xp.toFixed(1), y: H - 12, "text-anchor": i === 0 ? "start" : i === xTicks ? "end" : "middle", class: "olab-axis-txt" });
    lbl.textContent = fmtPrice(p, prec);
    svg.append(lbl);
  }

  // Current spot dashed line
  if(spot >= xMin && spot <= xMax){
    const xS = sx(spot);
    svg.append(svgEl("line", { x1: xS.toFixed(1), y1: padT, x2: xS.toFixed(1), y2: padT + ph, class: "olab-spot-line" }));
    const sLbl = svgEl("text", { x: xS.toFixed(1), y: padT - 5, "text-anchor": "middle", class: "olab-spot-txt" });
    sLbl.textContent = `Spot ${fmtPrice(spot, prec)}`;
    svg.append(sLbl);
  }

  // Breakeven dots & badges
  for(const be of (summary?.breakevens || [])){
    if(be < xMin || be > xMax || mode === "value") continue;
    const xb = sx(be);
    svg.append(svgEl("circle", { cx: xb.toFixed(1), cy: yZeroClamped.toFixed(1), r: 4, class: "olab-be-dot" }));
    const bLbl = svgEl("text", { x: xb.toFixed(1), y: (yZeroClamped > padT + 22 ? yZeroClamped - 9 : yZeroClamped + 15).toFixed(1), "text-anchor": "middle", class: "olab-be-txt" });
    bLbl.textContent = `BE ${fmtPrice(be, prec)}`;
    svg.append(bLbl);
  }

  // Crosshair overlay
  const hair = svgEl("line", { x1: 0, y1: padT, x2: 0, y2: padT + ph, class: "olab-hair", hidden: "hidden" });
  const dotCur = svgEl("circle", { cx: 0, cy: 0, r: 4.5, class: "olab-dot-cur", hidden: "hidden" });
  const dotExp = svgEl("circle", { cx: 0, cy: 0, r: 4, class: "olab-dot-exp", hidden: "hidden" });
  svg.append(hair, dotExp, dotCur);

  // Legend row
  const legend = divEl("olab-chart-legend");
  const legItem = (cls, text) => { const s = spEl("olab-leg-it"); s.append(spEl("olab-swatch " + cls), spEl(null, text)); return s; };
  legend.append(legItem("exp", "At expiration"), legItem("cur", "Selected date (T+N)"));
  if(showProb) legend.append(legItem("prob", "1σ probability"));
  if(hasGreek) legend.append(legItem("greek", GREEK_META[greekOverlay].label));

  let activeIdx = pts.reduce((best, p, i) => Math.abs(p.price - spot) < Math.abs(pts[best].price - spot) ? i : best, 0);
  const paintReadout = idx => {
    const p = pts[idx], [eVal, cVal] = pairs[idx];
    const chg = spot > 0 ? (p.price - spot) / spot : 0;
    const tone = v => v > 0.005 ? "up" : v < -0.005 ? "down" : "";
    readout.textContent = "";
    const item = (lbl, val, cls = "") => {
      const box = spEl("olab-ro-it");
      box.append(spEl("olab-ro-l", lbl), spEl("num " + cls, val));
      return box;
    };
    readout.append(
      item("Price", `${fmtPrice(p.price, prec)} (${fmtPct(chg, { sign: true, digits: 1 })})`),
      item("T+N", mode === "value" ? fmtMoneyAbs(cVal, 0) : fmtAxisY(cVal, mode), mode === "value" ? "" : tone(cVal)),
      item("At Exp", mode === "value" ? fmtMoneyAbs(eVal, 0) : fmtAxisY(eVal, mode), mode === "value" ? "" : tone(eVal)),
      item("Value", fmtMoneyAbs(p.curVal, 0)),
      item("Δ", p.delta.toFixed(2)),
      item("Γ", p.gamma.toFixed(3)),
      item("Θ", fmtSignedMoney(p.theta, 2), tone(p.theta)),
      item("ν", fmtSignedMoney(p.vega, 2))
    );
  };
  const showAt = (idx, showHair = true) => {
    activeIdx = Math.max(0, Math.min(pts.length - 1, idx));
    const p = pts[activeIdx], [eVal, cVal] = pairs[activeIdx];
    const x = sx(p.price).toFixed(1);
    hair.setAttribute("x1", x); hair.setAttribute("x2", x);
    dotCur.setAttribute("cx", x); dotCur.setAttribute("cy", sy(cVal).toFixed(1));
    dotExp.setAttribute("cx", x); dotExp.setAttribute("cy", sy(eVal).toFixed(1));
    for(const node of [hair, dotCur, dotExp]){
      if(showHair) node.removeAttribute("hidden"); else node.setAttribute("hidden", "hidden");
    }
    paintReadout(activeIdx);
    onHover?.(p);
  };

  paintReadout(activeIdx);

  const pickX = clientX => {
    const r = svg.getBoundingClientRect();
    if(!(r.width > 0)) return activeIdx;
    const vx = ((clientX - r.left) / r.width) * W;
    const price = xMin + Math.max(0, Math.min(1, (vx - padL) / pw)) * (xMax - xMin);
    let lo = 0, hi = pts.length - 1;
    while(lo < hi){ const m = (lo + hi) >> 1; if(pts[m].price < price) lo = m + 1; else hi = m; }
    if(lo > 0 && Math.abs(pts[lo - 1].price - price) < Math.abs(pts[lo].price - price)) lo--;
    return lo;
  };
  stage.addEventListener("pointermove", e => showAt(pickX(e.clientX), true));
  stage.addEventListener("pointerdown", e => showAt(pickX(e.clientX), true));
  stage.addEventListener("pointerleave", () => { for(const node of [hair, dotCur, dotExp]) node.setAttribute("hidden", "hidden"); });
  stage.addEventListener("keydown", e => {
    if(e.key === "ArrowLeft"){ e.preventDefault(); showAt(activeIdx - (e.shiftKey ? 5 : 1), true); }
    else if(e.key === "ArrowRight"){ e.preventDefault(); showAt(activeIdx + (e.shiftKey ? 5 : 1), true); }
    else if(e.key === "Home"){ e.preventDefault(); showAt(0, true); }
    else if(e.key === "End"){ e.preventDefault(); showAt(pts.length - 1, true); }
  });

  stage.append(svg);
  wrap.append(readout, stage, legend);
  host.append(wrap);
}
