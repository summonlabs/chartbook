/* ---------------- local: Settings > Chart > Timeframe bar ----------------
   Every interval there is: the ones checked are the top bar's buttons (settings.ivBar, toolbar.js renderIntervalButtons),
   first and in their order, moved with the arrows; the others follow, and are in the menu at the bar's end. The look is the
   market strip's editor (market-strip.js). */
import { state, INTERVALS, ivLabel, editIvBar } from "./state.js";
import { normPrefs } from "./prefs.js";
import { setPref, IV_WORDS } from "./toolbar.js";
import { setTip } from "./tooltip.js";

const bar = () => normPrefs(state.prefs).ivBar;

export function buildIvEditor(host){
  const box = document.createElement("div"); box.className = "ms-edit";
  const list = document.createElement("ol"); list.className = "ms-elist iv-elist"; list.setAttribute("aria-label", "Timeframes");
  box.append(list); host.append(box);
  const ed = { list, items: new Map() };
  for(const [, iv] of INTERVALS){ const li = item(ed, iv); ed.items.set(iv, li); list.append(li); }
  paintIvEditor(ed);
  return ed;
}
function item(ed, iv){
  const li = document.createElement("li"); li.className = "ms-eitem"; li.dataset.iv = iv;
  const name = IV_WORDS[iv] || ivLabel(iv);
  const lab = document.createElement("label"); lab.className = "iv-epick";
  const box = document.createElement("input"); box.type = "checkbox";
  box.setAttribute("aria-label", `${name}: a button in the top bar`);
  const s = document.createElement("span"); s.className = "ms-esym num"; s.textContent = ivLabel(iv);
  const n = document.createElement("span"); n.className = "ms-ename"; n.textContent = name;
  lab.append(box, s, n);
  box.addEventListener("change", () => { setPref("ivBar", editIvBar(bar(), { toggle: iv })); paintIvEditor(ed); box.focus(); });
  const acts = document.createElement("span"); acts.className = "ms-eacts";
  for(const [act, text, by, label] of [["up", "\u2191", -1, `Move ${name} left in the bar`], ["down", "\u2193", 1, `Move ${name} right in the bar`]]){
    const b = document.createElement("button"); b.type = "button"; b.className = "ms-ebtn"; b.dataset.act = act;
    b.textContent = text; b.setAttribute("aria-label", label); setTip(b, label);
    b.addEventListener("click", () => {
      setPref("ivBar", editIvBar(bar(), { move: iv, by }));
      paintIvEditor(ed);
      (b.disabled ? acts.querySelector(".ms-ebtn:not(:disabled)") || box : b).focus();       // the focus stays on the one moved
    });
    acts.append(b);
  }
  li.append(lab, acts);
  return li;
}
export function paintIvEditor(ed){
  if(!ed) return;
  const on = bar(), order = [...on, ...INTERVALS.map(x => x[1]).filter(iv => !on.includes(iv))];
  order.forEach((iv, i) => {
    const li = ed.items.get(iv), at = on.indexOf(iv), shown = at >= 0;
    if(ed.list.children[i] !== li) ed.list.insertBefore(li, ed.list.children[i] || null);
    li.querySelector("input").checked = shown;
    li.classList.toggle("off", !shown);
    li.querySelector('[data-act="up"]').disabled = !shown || at === 0;
    li.querySelector('[data-act="down"]').disabled = !shown || at === on.length - 1;
  });
}
