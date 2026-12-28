/* ---------------- PC-side Remote Access UI (ported from Tephra) ----------------
   - Clean Settings > Remote access panel: toggle switch, single LAN URL + Copy button, calm
     instructions, automatic Windows Firewall setup on enable, and linked devices with Remove
   - Floating centered Knock dialog (above Settings) with large 000 000 numeric input that
     auto-submits on the 6th digit, smooth countdown bar (M:SS), mismatch caption, and Don't link
   Never mounts on a remote LAN origin (only on localhost PC). */
import { toast } from "./dom.js";
import { storeApi } from "./sync.js";
import { registerSettingsSection } from "./settings.js";
import { isLanOrigin } from "./lan-transport.js";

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

let started = false;
let pollTimer = null;
let lastStatus = null;
let panelHost = null;
let asking = false;
let fwError = "";

let knockEl = null;
let knockTitle = null;
let knockInp = null;
let knockLeftEl = null;
let knockBarFill = null;
let knockTimeEl = null;
let knockHint = null;
let knockClock = null;
let knockUntil = 0;
let knockWrong = false;
let busyAdmit = false;

async function fetchStatus(){
  try{
    const r = await storeApi("GET", "/api/lan/status");
    if(r.status === 200 && r.data){
      lastStatus = r.data;
      return r.data;
    }
  }catch{}
  return null;
}

async function forgetDevice(id, name, onDone){
  const r = await storeApi("POST", "/api/lan/forget", { body: JSON.stringify({ id }) });
  if(r.status === 200 && r.data){
    lastStatus = r.data;
    toast(`Removed ${name}`, 2400, { id: "lan-forget" });
    onDone?.();
  } else if(r.data?.error) toast(r.data.error, 4000, { id: "lan-forget" });
}

function tickKnockLeft(){
  if(!knockLeftEl) return;
  const ms = Math.max(0, knockUntil - Date.now());
  const secs = Math.ceil(ms / 1000);
  knockLeftEl.classList.toggle("soon", secs <= 20);
  knockBarFill.style.width = `${Math.min(100, (ms / 120000) * 100)}%`;
  knockTimeEl.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

function hideKnock(){
  if(knockClock){ clearInterval(knockClock); knockClock = null; }
  if(knockEl){ knockEl.remove(); knockEl = null; }
  knockTitle = knockInp = knockLeftEl = knockBarFill = knockTimeEl = knockHint = null;
  knockWrong = false;
}

function paintKnockHint(){
  if(!knockHint) return;
  knockHint.classList.toggle("minus", knockWrong);
  knockHint.textContent = knockWrong ? "That is not the number on the device." : "Type the number the device shows.";
}

async function tryAdmit(typed){
  if(busyAdmit) return;
  const digits = String(typed || "").replace(/\D/g, "");
  knockWrong = false;
  paintKnockHint();
  if(digits.length < 6) return;
  if(knockInp) knockInp.value = "";
  busyAdmit = true;
  try{
    const r = await storeApi("POST", "/api/lan/admit", { body: JSON.stringify({ id: "", code: digits.slice(0, 6) }) });
    if(r.status === 200 && r.data){
      lastStatus = r.data;
      toast("Device linked", 2400, { id: "lan-admit" });
      renderKnockDialog(lastStatus.knocks);
      paintPanel();
    } else if(r.status >= 500){
      toast(r.data?.error || "The device could not be linked", 4000, { id: "lan-admit" });
      knockInp?.focus?.();
    } else {
      knockWrong = true;
      paintKnockHint();
      knockInp?.focus?.();
    }
  }catch{
    knockWrong = true;
    paintKnockHint();
  }finally{
    busyAdmit = false;
  }
}

function renderKnockDialog(knocks){
  const active = Array.isArray(knocks) ? knocks : [];
  if(!active.length){
    hideKnock();
    return;
  }
  const minLeft = Math.min(...active.map(k => Math.max(0, Number(k.left) || 0)));
  knockUntil = Date.now() + minLeft * 1000;
  const heading = active.length > 1 ? "Some devices want to link to Chartbook" : `${active[0].name} wants to link to Chartbook`;

  if(knockEl && knockEl.isConnected){
    knockTitle.textContent = heading;
    tickKnockLeft();
    return;
  }

  knockEl = el("div", "lan-knock");
  knockEl.setAttribute("role", "dialog");
  knockEl.setAttribute("aria-label", "Link a device");

  knockTitle = el("div", null, heading);
  knockInp = el("input", "lan-digits num");
  knockInp.inputMode = "numeric";
  knockInp.autocomplete = "off";
  knockInp.maxLength = 7;
  knockInp.placeholder = "000 000";
  knockInp.setAttribute("aria-label", "Six-digit number");
  knockInp.addEventListener("input", () => tryAdmit(knockInp.value));

  knockLeftEl = el("div", "lan-left");
  const track = el("div", "lan-track");
  track.setAttribute("aria-hidden", "true");
  knockBarFill = el("div");
  track.append(knockBarFill);
  knockTimeEl = el("span");
  knockTimeEl.setAttribute("role", "timer");
  knockLeftEl.append(track, knockTimeEl);

  knockHint = el("small");
  knockWrong = false;
  paintKnockHint();

  const acts = el("div", "lan-knock-acts");
  acts.append(btn("btn", "Don't link", async () => {
    knockWrong = false;
    const r = await storeApi("POST", "/api/lan/reject", { body: JSON.stringify({ id: "" }) });
    if(r.status === 200 && r.data) lastStatus = r.data;
    hideKnock();
    paintPanel();
  }));

  knockEl.append(knockTitle, knockInp, knockLeftEl, knockHint, acts);
  document.body.append(knockEl);
  tickKnockLeft();
  knockClock = setInterval(tickKnockLeft, 250);
  if(typeof requestAnimationFrame === "function") requestAnimationFrame(() => knockInp?.focus?.());
}

/** The switch was not saved: say why, and show what the server does now (off stops it even then). */
async function configFailed(r){
  fwError = r.data?.error || "Chartbook could not save this change.";
  await fetchStatus();
}

async function switchRemote(on){
  fwError = "";
  if(!on){
    asking = false;
    const r = await storeApi("POST", "/api/lan/config", { body: JSON.stringify({ enabled: false }) });
    if(r.status === 200 && r.data) lastStatus = r.data;
    else await configFailed(r);
    hideKnock();
    paintPanel();
    return;
  }
  asking = true;
  paintPanel();
  const r = await storeApi("POST", "/api/lan/config", { body: JSON.stringify({ enabled: true }) });
  if(r.status === 200 && r.data) lastStatus = r.data;
  else await configFailed(r);
  if(!fwError && lastStatus?.running && lastStatus.url){
    paintPanel();
    const fw = await storeApi("POST", "/api/lan/firewall", { body: "{}" });
    if(fw.status === 200 && fw.data?.error) fwError = fw.data.error;
  }
  asking = false;
  paintPanel();
}

function paintPanel(){
  if(!panelHost) return;
  panelHost.textContent = "";
  const st = lastStatus;
  const wrap = el("div", "lan-sec");

  // Native Settings row + switch matching Appearance
  const row = el("div", "set-row");
  const txt = el("div", "txt");
  txt.append(el("b", null, "Phone & local network"), el("span", "set-hint", "For devices on your home network that you link, one by one."));
  const ctl = el("div", "set-ctl");
  const swLbl = el("label", "set-switch");
  const chk = el("input");
  chk.type = "checkbox";
  chk.setAttribute("role", "switch");
  chk.setAttribute("aria-label", "Phone & local network");
  chk.checked = !!st?.enabled;
  chk.disabled = asking;
  chk.addEventListener("change", () => switchRemote(chk.checked));
  const track = el("span", "track");
  track.setAttribute("aria-hidden", "true");
  swLbl.append(chk, track);
  ctl.append(swLbl);
  row.append(txt, ctl);
  wrap.append(row);

  const errMsg = fwError || st?.error || "";
  if(errMsg) wrap.append(el("p", "lan-err", errMsg));

  if(st?.running && st.url){
    const link = el("div", "lan-link");
    link.append(
      el("code", "num lan-url", st.url),
      btn("btn", "Copy", () => {
        navigator.clipboard?.writeText(st.url).then(() => toast("Copied address", 2000, { id: "lan-copy" })).catch(() => {});
      }, "Copy the address"),
    );
    wrap.append(
      link,
      el("p", "lan-note", asking
        ? "Making Windows let phones in. Say yes if it asks."
        : "Open it on the phone, on the same Wi-Fi. It shows a number to type here."),
    );
  }

  const devs = st?.devices || [];
  for(const d of devs){
    const dr = el("div", "set-row lan-dev-row");
    const info = el("div", "txt");
    const when = d.since ? new Date(d.since).toLocaleDateString() : "";
    info.append(el("b", null, d.name), el("span", "set-hint", when ? `Linked ${when}` : "Linked"));
    const dctl = el("div", "set-ctl");
    dctl.append(btn("btn", "Remove", () => forgetDevice(d.id, d.name, paintPanel)));
    dr.append(info, dctl);
    wrap.append(dr);
  }

  panelHost.append(wrap);
}

function startPolling(){
  if(pollTimer) return;
  pollTimer = setInterval(async () => {
    if(typeof document !== "undefined" && document.hidden) return;
    if(!lastStatus?.enabled && !(panelHost && panelHost.offsetParent !== null)) return;
    const st = await fetchStatus();
    if(!st) return;
    renderKnockDialog(st.knocks);
    if(panelHost && panelHost.offsetParent !== null && !asking) paintPanel();
  }, 3000);
}

/** Boot Remote Access UI on localhost PC (no-op on remote LAN origins or in Node tests). */
export function initLanUi(){
  if(started || isLanOrigin() || typeof document === "undefined") return;
  started = true;
  registerSettingsSection({
    id: "remote",
    label: "Remote access",
    order: 75,
    render: host => {
      panelHost = host;
      fetchStatus().then(() => {
        paintPanel();
        renderKnockDialog(lastStatus?.knocks);
      });
    },
  });
  fetchStatus().then(st => { if(st) renderKnockDialog(st.knocks); });
  startPolling();
}
