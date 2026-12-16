/* ---------------- small builders shared by the research and planning drawers (local) ----------------
   Every text goes in as text, never as markup. */
import { setTip } from "./tooltip.js";

export const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
export const btn = (cls, text, run, tip) => { const b = el("button", cls, text); b.type = "button"; b.addEventListener("click", run); if(tip) setTip(b, tip); return b; };
/** A row of buttons of which one is pressed: items [[id, label]]. */
export function segment(label, items, cur, pick){
  const g = el("div", "wt-seg"); g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
  for(const [id, text] of items){ const b = btn("wt-b", text, () => pick(id)); b.setAttribute("aria-pressed", String(id === cur)); g.append(b); }
  return g;
}
/** A checkbox with its words: {label, input}. */
export function check(text, on, run, tip){
  const label = el("label", "rs-check"), input = el("input"); input.type = "checkbox"; input.checked = !!on;
  input.addEventListener("change", () => run(input.checked));
  label.append(input, el("span", null, text)); if(tip) setTip(label, tip);
  return { label, input };
}
/** A table with its caption (for screen readers) and column heads (text or elements): {t, tbody}. */
export function table(caption, heads){
  const t = el("table", "wt rs-table"), thead = el("thead"), tr = el("tr"), tbody = el("tbody");
  t.append(el("caption", "sr-only", caption));
  for(const h of heads){ const th = el("th"); th.scope = "col"; if(typeof h === "string") th.textContent = h; else th.append(h); tr.append(th); }
  thead.append(tr); t.append(thead, tbody);
  return { t, tbody };
}
export const rowHead = (text, cls) => { const th = el("th", cls, text); th.scope = "row"; return th; };
export const cell = (text, cls = "", tip = "") => { const td = el("td", "num " + cls, text); if(tip) setTip(td, tip); return td; };
export const groupRow = (label, n) => { const tr = el("tr", "rs-group"), th = el("th", null, label); th.colSpan = n; th.scope = "colgroup"; tr.append(th); return tr; };
export const note = text => { const p = el("p", "rs-note", text); p.setAttribute("role", "status"); return p; };
