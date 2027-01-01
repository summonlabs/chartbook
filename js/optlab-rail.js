/* ---------------- Options Lab: OptionStrat-style Month-Grouped Expiry Bar, Strike Ruler & Leg Popover ----------------
   - Reusable month-grouped expiration calendar bar (Dec [31] | Jan '27 [8 15 22 29] | ...)
   - Minimal, uncluttered strike ruler with spot marker dot + ticker label
   - Long flags above with ▲, Short flags below with ▼ (drag horizontally to move, Shift+drag moves all)
   - Floating Leg Inspector popover (position: fixed, clamped inside viewport) matching OptionStrat:
     title + ✕, conditional liquidity warning, Qty stepper, editable Price, clickable Bid/Ask telemetry grid,
     Switch to Put/Call, Flip to Short/Long, Change Expiration, Exclude/Include, Remove
   - Empty-strike click opens compact quick-add bar right below the ruler */
import { fmtDay, fmtPrice, fmtPct, DASH } from "./format.js";
import { state } from "./state.js";
import { applyViewThemeAttrs } from "./theme.js";
import { MAX_LEG_QTY, dteLabel, legEntryPrice, contractAt, groupExpiriesByMonth, contractLiquidityNote, priceDecimals, strikeLabel } from "./optlab-model.js";

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
};
const btn = (cls, text, onClick, title = "") => {
  const b = el("button", cls, text);
  b.type = "button";
  if(title) b.title = title;
  b.addEventListener("click", onClick);
  return b;
};

let centredOn = "", trackCentre = 0;      // the strikes shown, and the middle of what is seen of them: the ruler is made again on every repaint
let selectedLegId = null;
let quickAddStrike = null;
let dragTipEl = null;
let legPopEl = null;
let legPopCleanup = null;

function showDragTip(text, x, y){
  if(!dragTipEl){
    dragTipEl = el("div", "olab-drag-tip");
    document.body.append(dragTipEl);
  }
  applyViewThemeAttrs(dragTipEl, "optlab", state);
  dragTipEl.textContent = text;
  dragTipEl.style.left = `${Math.round(x + 12)}px`;
  dragTipEl.style.top = `${Math.round(y - 28)}px`;
  dragTipEl.hidden = false;
}
function hideDragTip(){
  if(dragTipEl) dragTipEl.hidden = true;
}

const fmtShortDate = exp => {
  const dt = new Date(exp * 1000);
  return `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}/${String(dt.getUTCFullYear()).slice(-2)}`;
};

/** Close the floating Leg Inspector popover if open. Returns true if it was open. */
export function closeLegPopover(){
  const wasOpen = !!legPopEl || !!selectedLegId;
  if(legPopCleanup){ legPopCleanup(); legPopCleanup = null; }
  if(legPopEl){ legPopEl.remove?.(); legPopEl = null; }
  selectedLegId = null;
  return wasOpen;
}
export const isLegPopoverOpen = () => !!legPopEl;

/** Reusable OptionStrat month-grouped expiration calendar bar. */
export function renderMonthExpiryBar({ expiries = [], activeExpiry = null, off = -5 * 3600, legExps = null, showDteLabel = true, onSelect, onMoveAll = null }){
  const wrap = el("div", "olab-mbar-wrap");
  if(showDteLabel && activeExpiry != null){
    wrap.append(el("span", "olab-mbar-cap", `EXPIRATION: ${dteLabel(activeExpiry, off)}`));
  }
  const bar = el("div", "olab-mbar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Expirations");
  const groups = groupExpiriesByMonth(expiries, off);
  for(const g of groups){
    const grp = el("div", "olab-mgrp");
    grp.append(el("div", "olab-mhdr", g.label));
    const days = el("div", "olab-mdays");
    for(const d of g.days){
      const b = btn("olab-mday num", String(d.day), () => {
        closeLegPopover();
        quickAddStrike = null;
        onSelect?.(d.expiry);
      }, `${fmtDay(d.expiry)} (${d.dte}d)`);
      b.setAttribute("aria-pressed", String(d.expiry === activeExpiry));
      if(legExps?.has(d.expiry)) b.classList.add("has-leg");
      days.append(b);
    }
    grp.append(days);
    bar.append(grp);
  }
  wrap.append(bar);
  if(activeExpiry != null && legExps?.size === 1 && !legExps.has(activeExpiry) && onMoveAll){
    wrap.append(btn("olab-exp-move", `Move legs to ${fmtDay(activeExpiry)}`, () => onMoveAll(activeExpiry)));
  }
  return wrap;
}

/** Open the floating OptionStrat-style Leg Inspector popover anchored to `anchorEl`. */
function openLegPopover(anchorEl, leg, opts){
  closeLegPopover();
  selectedLegId = leg.id;
  const { chain, expiries = [], strategy, prec = 2, onEditLeg, onRemoveLeg, onRefresh } = opts;
  const c = contractAt(chain, leg.strike, leg.kind);
  const sym = strategy?.symbol || chain?.symbol || "";
  const off = chain?.off ?? -5 * 3600;
  const dp = priceDecimals(leg.strike), entryPx = v => +v.toFixed(priceDecimals(leg.strike, 4));

  const pop = el("div", "olab-leg-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", `${sym} ${strikeLabel(leg.strike)}${leg.kind === "call" ? "C" : "P"} inspector`);

  // Header
  const head = el("div", "olab-leg-pop-head");
  head.append(
    el("strong", "num", `${sym} ${strikeLabel(leg.strike)}${leg.kind === "call" ? "C" : "P"} ${fmtShortDate(leg.expiry)}`),
    btn("olab-leg-pop-x", "✕", () => { closeLegPopover(); onRefresh?.(); }, "Close")
  );
  pop.append(head);

  // Conditional liquidity warning
  const warn = contractLiquidityNote(c);
  if(warn){
    pop.append(el("div", "olab-leg-warn", `⚠ ${warn}`));
  }

  // Qty stepper & editable Price
  const ctrl = el("div", "olab-leg-ctrl");
  const qtyBox = el("div", "olab-leg-field");
  qtyBox.append(el("span", "olab-leg-lbl", "Quantity"));
  const step = el("div", "olab-stepper");
  const qVal = el("span", "olab-step-v num", String(leg.qty));
  const qDec = btn("olab-step-b", "‹", () => {
    const next = Math.max(1, leg.qty - 1);
    onEditLeg?.(leg.id, { qty: next });
    qVal.textContent = String(next);
    leg.qty = next;
  }, "Decrease quantity");
  const qInc = btn("olab-step-b", "›", () => {
    const next = Math.max(leg.qty, Math.min(MAX_LEG_QTY, leg.qty + 1));
    onEditLeg?.(leg.id, { qty: next });
    qVal.textContent = String(next);
    leg.qty = next;
  }, "Increase quantity");
  step.append(qDec, qVal, qInc);
  qtyBox.append(step);

  const pxBox = el("div", "olab-leg-field");
  pxBox.append(el("span", "olab-leg-lbl", "Price"));
  const pxIn = el("input", "scr-field num olab-leg-px");
  pxIn.type = "number"; pxIn.step = "0.01"; pxIn.min = "0"; pxIn.value = leg.price.toFixed(dp);
  pxIn.addEventListener("change", () => {
    const text = String(pxIn.value).trim(), v = Number(text);      // an empty or unfinished number ("", "-") is no $0 entry
    if(!text || !Number.isFinite(v) || v < 0){ pxIn.value = leg.price.toFixed(dp); return; }
    leg.price = entryPx(v);
    onEditLeg?.(leg.id, { price: leg.price });
  });
  pxBox.append(pxIn);
  ctrl.append(qtyBox, pxBox);
  pop.append(ctrl);

  // 2-column telemetry grid (Bid green clickable, Ask red clickable, Volume, OI, IV, Delta, Theta, Gamma, Vega, Rho)
  const grid = el("div", "olab-leg-grid");
  const addRow = (label, value, cls = "", onClick = null, tip = "") => {
    const cell = el("div", "olab-lg-cell");
    cell.append(el("span", "olab-lg-l", label));
    if(onClick){
      const vb = btn("olab-lg-btn num " + cls, value, onClick, tip);
      cell.append(vb);
    } else {
      cell.append(el("span", "olab-lg-v num " + cls, value));
    }
    grid.append(cell);
  };
  const bidStr = c?.bid != null ? `$${c.bid.toFixed(dp)}` : DASH;
  const askStr = c?.ask != null ? `$${c.ask.toFixed(dp)}` : DASH;
  addRow("Bid", bidStr, c?.bid != null ? "up" : "", c?.bid != null ? () => {
    leg.price = entryPx(c.bid); pxIn.value = leg.price.toFixed(dp); onEditLeg?.(leg.id, { price: leg.price });
  } : null, "Click to fill at Bid");
  addRow("Ask", askStr, c?.ask != null ? "down" : "", c?.ask != null ? () => {
    leg.price = entryPx(c.ask); pxIn.value = leg.price.toFixed(dp); onEditLeg?.(leg.id, { price: leg.price });
  } : null, "Click to fill at Ask");
  addRow("Volume", c?.vol != null ? c.vol.toLocaleString("en-US") : DASH);
  addRow("OI", c?.oi != null ? c.oi.toLocaleString("en-US") : DASH);
  addRow("IV", c?.iv != null ? fmtPct(c.iv, { digits: 1 }) : DASH);
  addRow("Delta", c?.delta != null ? c.delta.toFixed(3) : DASH);
  addRow("Theta", c?.theta != null ? c.theta.toFixed(3) : DASH);
  addRow("Gamma", c?.gamma != null ? c.gamma.toFixed(4) : DASH);
  addRow("Vega", c?.vega != null ? c.vega.toFixed(4) : DASH);
  addRow("Rho", c?.rho != null ? c.rho.toFixed(4) : DASH);
  pop.append(grid);

  // Flat action rows
  const acts = el("div", "olab-leg-pop-acts");
  const nextKind = leg.kind === "call" ? "put" : "call";
  acts.append(
    btn("olab-lp-act", `Switch to ${nextKind === "call" ? "Call" : "Put"}`, () => {
      closeLegPopover();
      onEditLeg?.(leg.id, { kind: nextKind, reprice: true });
    }),
    btn("olab-lp-act", leg.side > 0 ? "Flip to Short (Sell)" : "Flip to Long (Buy)", () => {
      closeLegPopover();
      onEditLeg?.(leg.id, { side: -leg.side, reprice: true });
    })
  );
  if(expiries.length > 1){
    const expRow = el("label", "olab-lp-exp");
    expRow.append(el("span", null, "Expiration"));
    const sel = el("select", "scr-field olab-lp-sel");
    for(const e of expiries){
      const o = el("option", null, `${fmtDay(e)} (${dteLabel(e, off)})`);
      o.value = String(e);
      sel.append(o);
    }
    sel.value = String(leg.expiry);
    sel.addEventListener("change", () => {
      const nextExp = +sel.value;
      closeLegPopover();
      onEditLeg?.(leg.id, { expiry: nextExp, reprice: true });
    });
    expRow.append(sel);
    acts.append(expRow);
  }
  acts.append(
    btn("olab-lp-act", leg.enabled === false ? "Include leg" : "Exclude leg", () => {
      closeLegPopover();
      onEditLeg?.(leg.id, { enabled: leg.enabled === false });
    }),
    btn("olab-lp-act danger", "✕ Remove", () => {
      closeLegPopover();
      onRemoveLeg?.(leg.id);
    })
  );
  pop.append(acts);
  applyViewThemeAttrs(pop, "optlab", state);
  document.body.append(pop);
  legPopEl = pop;

  // Position cleanly below anchor (flip above if clipping bottom, clamp horizontally)
  const rect = anchorEl?.getBoundingClientRect?.() || { left: 120, bottom: 180, top: 160, width: 52 };
  const pw = pop.offsetWidth || 262;
  const ph = pop.offsetHeight || 360;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  let left = rect.left + rect.width / 2 - pw / 2;
  left = Math.max(8, Math.min(vw - pw - 8, left));
  let top = rect.bottom + 8;
  if(top + ph > vh - 8 && rect.top - ph - 8 > 8) top = rect.top - ph - 8;
  else top = Math.max(8, Math.min(vh - ph - 8, top));
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;

  const onOutside = e => {
    if(pop.contains(e.target) || anchorEl?.contains?.(e.target)) return;
    closeLegPopover();
    onRefresh?.();
  };
  setTimeout(() => document.addEventListener("pointerdown", onOutside, true), 0);
  legPopCleanup = () => document.removeEventListener("pointerdown", onOutside, true);
}

/** Where a price sits among the strikes (ascending), in columns: 1.5 is halfway from the 2nd to the 3rd; the ends hold it. */
export function strikeSlot(strikes, price){
  const n = strikes.length, i = strikes.findIndex(k => k >= price);
  if(i === 0 || !(price > 0)) return 0;
  return i < 0 ? n - 1 : i - 1 + (price - strikes[i - 1]) / (strikes[i] - strikes[i - 1]);
}
/** Render the OptionStrat month-grouped Expiration Bar, minimal Strike Ruler, Quick-Add & Chain Picker. The ruler and
    everything that adds a leg are there only while `chain` is the active expiration's own. */
export function renderStrikeRail(host, opts){
  const {
    chain,
    expiries = [],
    activeExpiry = null,
    strategy,
    spot,
    prec = 2,
    chainOpen = false,
    onSelectExpiry,
    onMoveAllToExpiry,
    onMoveLeg,
    onPreviewLeg,
    onPreviewEnd,
    onEditLeg,
    onRemoveLeg,
    onShiftAll,
    onPickContract,
  } = opts;

  host.textContent = "";
  const off = chain?.off ?? opts.off ?? -5 * 3600;
  const legs = strategy?.legs || [];
  const legExps = new Set(legs.filter(l => l.enabled !== false && l.kind !== "stock" && l.expiry).map(l => l.expiry));
  if(selectedLegId && !legs.some(l => l.id === selectedLegId)) closeLegPopover();

  // 1. Month-grouped Expiration Calendar Bar
  if(expiries.length){
    host.append(renderMonthExpiryBar({
      expiries,
      activeExpiry,
      off,
      legExps,
      showDteLabel: true,
      onSelect: exp => onSelectExpiry?.(exp),
      onMoveAll: onMoveAllToExpiry,
    }));
  }

  // 2. Minimal, Clean Strike Ruler (no noisy Shift/Narrow/Widen/Flip toolbar)
  const rows = (activeExpiry == null || chain?.expiry === activeExpiry ? chain?.rows : null) || [];
  if(rows.length){
    const COL_W = 54;
    const trackWrap = el("div", "olab-track-wrap");
    const track = el("div", "olab-track");
    track.style.width = `${rows.length * COL_W}px`;

    const spotSlot = strikeSlot(rows.map(r => r.strike), spot);         // between two strikes, where the price is
    const spotLine = el("div", "olab-track-spot");
    spotLine.style.left = `${Math.round((spotSlot + 0.5) * COL_W)}px`;
    const spotTag = el("span", "olab-track-spot-dot");
    const spotOf = chain.priceOf || strategy?.symbol || chain.symbol;
    spotTag.title = `${spotOf} @ ${fmtPrice(spot, prec)}`;
    const spotLbl = el("span", "olab-track-spot-sym", spotOf);
    spotLine.append(spotTag, spotLbl);
    track.append(spotLine);

    const laneLong = el("div", "olab-lane olab-lane-long");
    const ruler = el("div", "olab-ruler");
    const laneShort = el("div", "olab-lane olab-lane-short");

    rows.forEach(rw => {
      const kBtn = btn("olab-k num", strikeLabel(rw.strike), () => {
        closeLegPopover();
        quickAddStrike = quickAddStrike === rw.strike ? null : rw.strike;
        renderStrikeRail(host, opts);
      }, `Quick-add call or put at strike ${rw.strike}`);
      if(quickAddStrike === rw.strike) kBtn.classList.add("is-pick");
      kBtn.style.width = `${COL_W}px`;
      ruler.append(kBtn);
    });

    const chipsByPos = new Map();
    const hasShort = legs.some(l => l.kind !== "stock" && l.expiry === activeExpiry && l.side < 0);
    if(!hasShort) laneShort.classList.add("is-empty");

    for(const l of legs){
      if(l.kind === "stock" || l.expiry !== activeExpiry) continue;
      let idx = -1, best = Infinity;
      for(let i = 0; i < rows.length; i++){
        const d = Math.abs(rows[i].strike - l.strike);
        if(d < best){ best = d; idx = i; }
      }
      if(idx < 0) continue;
      const laneKey = `${l.side > 0 ? "L" : "S"}|${idx}`;
      const stack = chipsByPos.get(laneKey) || 0;
      chipsByPos.set(laneKey, stack + 1);

      const chip = el("div", `olab-chip ${l.kind === "call" ? "call" : "put"} ${l.side > 0 ? "long" : "short"}${l.enabled === false ? " is-excluded" : ""}`);
      if(selectedLegId === l.id) chip.classList.add("is-open");
      const qtyPfx = l.qty > 1 ? `${l.qty}×` : "";
      const arrow = l.side > 0 ? " ▲" : " ▼";
      chip.textContent = `${qtyPfx}${strikeLabel(l.strike)}${l.kind === "call" ? "C" : "P"}${arrow}`;
      chip.title = `${l.side > 0 ? "Long" : "Short"} ${l.qty} ${l.strike} ${l.kind.toUpperCase()} — click to inspect, drag to move (Shift+drag moves all)`;
      chip.style.left = `${idx * COL_W + 1}px`;
      chip.style.minWidth = `${COL_W - 2}px`;
      if(l.side > 0) chip.style.bottom = `${4 + stack * 22}px`;
      else chip.style.top = `${4 + stack * 22}px`;

      chip.addEventListener("pointerdown", e => {
        if(e.button !== 0 && e.button != null) return;
        e.preventDefault();
        e.stopPropagation();
        try{ chip.setPointerCapture?.(e.pointerId); }catch{}
        const x0 = e.clientX;
        const startIdx = idx;
        let lastIdx = startIdx;
        let moved = false, ended = false;
        let rafId = 0;
        chip.classList.add("dragging");

        const onMove = mv => {
          const dx = mv.clientX - x0;
          if(Math.abs(dx) > 4) moved = true;
          const nextIdx = Math.max(0, Math.min(rows.length - 1, Math.round(startIdx + dx / COL_W)));
          chip.style.left = `${nextIdx * COL_W + 1}px`;
          const rw = rows[nextIdx];
          const px = legEntryPrice(rw?.[l.kind], l.side, strategy?.fillMode || "mid");
          if(moved) showDragTip(`${l.side > 0 ? "+" : "−"}${l.qty}${l.kind === "call" ? "C" : "P"} ${strikeLabel(rw.strike)} · $${px.toFixed(priceDecimals(rw.strike))}${mv.shiftKey ? " (all)" : ""}`, mv.clientX, mv.clientY);
          if(nextIdx !== lastIdx){
            lastIdx = nextIdx;
            if(onPreviewLeg && !rafId){
              rafId = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : cb => setTimeout(cb, 16))(() => {
                rafId = 0;
                if(!ended) onPreviewLeg(l.id, rows[lastIdx].strike, !!mv.shiftKey);
              });
            }
          }
        };
        const onUp = up => {
          ended = true;
          chip.classList.remove("dragging");
          hideDragTip();
          chip.removeEventListener("pointermove", onMove);
          chip.removeEventListener("pointerup", onUp);
          chip.removeEventListener("pointercancel", onUp);
          const delta = up.type === "pointercancel" ? 0 : lastIdx - startIdx;      // a drag the browser took away moves nothing
          if(!moved){
            quickAddStrike = null;
            if(selectedLegId === l.id){
              closeLegPopover();
              renderStrikeRail(host, opts);
            } else {
              openLegPopover(chip, l, {
                chain,
                expiries,
                strategy,
                prec,
                onEditLeg,
                onRemoveLeg,
                onRefresh: () => renderStrikeRail(host, opts),
              });
            }
          } else if(delta !== 0){
            closeLegPopover();
            if(up.shiftKey) onShiftAll?.(delta);
            else onMoveLeg?.(l.id, rows[lastIdx].strike);
          } else {
            chip.style.left = `${startIdx * COL_W + 1}px`;
            onPreviewEnd?.();
          }
        };
        chip.addEventListener("pointermove", onMove);
        chip.addEventListener("pointerup", onUp);
        chip.addEventListener("pointercancel", onUp);
      });

      if(l.side > 0) laneLong.append(chip);
      else laneShort.append(chip);
    }

    const rulerRow = el("div", "olab-ruler-wrap");
    rulerRow.append(el("span", "olab-ruler-cap", "STRIKE:"));
    track.append(laneLong, ruler, laneShort);
    trackWrap.append(track);
    rulerRow.append(trackWrap);
    host.append(rulerRow);

    const centerKey = `${chain.symbol}|${activeExpiry}`;
    if(centerKey !== centredOn){
      centredOn = centerKey;
      trackCentre = (spotSlot + 0.5) * COL_W;
    }
    const half = () => (trackWrap.clientWidth || 600) / 2;
    // a ruler not on the page yet, or without its size, keeps no scroll position, and its width may still change (the phone
    // on its side): placed again when it has one or gets another, and only a scroll at the width it was placed at is the user's
    let placed = false, placedW = 0;
    const place = tries => {
      const want = Math.max(0, trackCentre - half());
      trackWrap.scrollLeft = want;
      placed = trackWrap.isConnected && trackWrap.clientWidth > 0
               && Math.abs(trackWrap.scrollLeft - Math.min(want, Math.max(0, trackWrap.scrollWidth - trackWrap.clientWidth))) < 2;
      placedW = trackWrap.clientWidth;
      if(!placed && tries > 0 && typeof requestAnimationFrame === "function") requestAnimationFrame(() => place(tries - 1));
    };
    place(10);
    if(typeof ResizeObserver === "function") new ResizeObserver(() => { if(trackWrap.isConnected && trackWrap.clientWidth !== placedW) place(3); }).observe(trackWrap);
    trackWrap.addEventListener("scroll", () => { if(placed && trackWrap.isConnected && trackWrap.clientWidth === placedW) trackCentre = trackWrap.scrollLeft + half(); });
  }

  // 3. Inline quick-add bar (when clicking an empty strike tick on the ruler)
  if(quickAddStrike != null && rows.length){
    const near = Math.max(1e-12, Math.abs(quickAddStrike) * 1e-6);
    const rw = rows.find(r => Math.abs(r.strike - quickAddStrike) <= near);
    if(rw){
      const pop = el("div", "olab-rail-pop");
      pop.append(el("strong", "num", `Strike ${strikeLabel(rw.strike)}:`));
      const addOpt = (kind, side, label, cls) => {
        const c = rw[kind];
        if(!c) return;
        const b = btn(`olab-mini-btn outlined ${cls}`, `${label} ($${legEntryPrice(c, side, strategy?.fillMode || "mid").toFixed(priceDecimals(rw.strike))})`, () => {
          quickAddStrike = null;
          onPickContract?.(kind, side, rw.strike, chain.expiry, c);
        });
        pop.append(b);
      };
      addOpt("call", 1, "+ Buy Call", "olab-add-c");
      addOpt("call", -1, "− Sell Call", "olab-add-c");
      addOpt("put", 1, "+ Buy Put", "olab-add-p");
      addOpt("put", -1, "− Sell Put", "olab-add-p");
      pop.append(el("span", "olab-acts-sp"), btn("olab-mini-btn", "Close", () => { quickAddStrike = null; renderStrikeRail(host, opts); }));
      host.append(pop);
    }
  }

  // 4. Optional Inline Chain Picker
  if(chainOpen && rows.length){
    const picker = el("div", "olab-picker");
    const t = el("table", "olab-picker-tbl");
    const thead = el("thead"), hr = el("tr");
    for(const h of ["B/S", "Δ", "IV", "Bid", "Ask", "Strike", "Bid", "Ask", "IV", "Δ", "B/S"]){
      const th = el("th", null, h); th.scope = "col"; hr.append(th);
    }
    thead.append(hr);
    const tbody = el("tbody");
    const near = rows.filter(r => r.strike < spot).slice(-8).concat(rows.filter(r => r.strike >= spot).slice(0, 8));
    for(const rw of near){
      const tr = el("tr");
      if(Math.abs(rw.strike - spot) < (rows.length > 1 ? Math.abs(rows[1].strike - rows[0].strike) * 0.6 : 1)) tr.classList.add("atm");
      const bsCell = (c, kind) => {
        const td = el("td", "olab-bs");
        if(!c) return td;
        td.append(
          btn("olab-buy", "B", () => onPickContract?.(kind, 1, rw.strike, chain.expiry, c), `Buy ${rw.strike} ${kind}`),
          btn("olab-sell", "S", () => onPickContract?.(kind, -1, rw.strike, chain.expiry, c), `Sell ${rw.strike} ${kind}`)
        );
        return td;
      };
      const fx = (v, d = 2) => v == null ? DASH : v.toFixed(d);
      const ivt = v => v == null ? DASH : fmtPct(v, { digits: 0 });
      const cc = rw.call, pc = rw.put;
      tr.append(
        bsCell(cc, "call"),
        el("td", "num", fx(cc?.delta)),
        el("td", "num", ivt(cc?.iv)),
        el("td", "num", fx(cc?.bid)),
        el("td", "num", fx(cc?.ask)),
        el("th", "num olab-pk", strikeLabel(rw.strike)),
        el("td", "num", fx(pc?.bid)),
        el("td", "num", fx(pc?.ask)),
        el("td", "num", ivt(pc?.iv)),
        el("td", "num", fx(pc?.delta)),
        bsCell(pc, "put")
      );
      tbody.append(tr);
    }
    t.append(thead, tbody);
    picker.append(t);
    host.append(picker);
  }
}
