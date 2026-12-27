/* ---------------- PC-side Remote Access UI (Settings > Remote access + Knock toast) ----------------
   - Lets the user toggle encrypted LAN & phone access (Tephra-style X25519 + ChaCha20-Poly1305)
   - Shows LAN URL, Copy button, and inline QR SVG (js/qr.js) for instant phone open
   - Shows Windows Firewall status & "Allow on Private network" button
   - Displays active pairing requests with 6-digit OTP input (Link / Reject) both in Settings and
     as a non-blocking corner Knock Card when Settings is closed
   - Lists paired devices with one-click Forget (revokes immediately)
   Never mounts on a remote LAN origin (only on localhost PC). */
import { toast } from "./dom.js";
import { storeApi } from "./sync.js";
import { registerSettingsSection } from "./settings.js";
import { qrSvg } from "./qr.js";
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
let knockEl = null;
let dismissedKnocks = new Set();

async function fetchStatus(fw = false){
  try{
    const r = await storeApi("GET", fw ? "/api/lan/status?fw=1" : "/api/lan/status");
    if(r.status === 200 && r.data){
      lastStatus = r.data;
      return r.data;
    }
  }catch{}
  return null;
}

async function admitDevice(id, code, errEl, onDone){
  const digits = String(code || "").replace(/\s+/g, "");
  if(!/^\d{6}$/.test(digits)){
    if(errEl) errEl.textContent = "Enter the 6-digit code shown on the device.";
    return;
  }
  const r = await storeApi("POST", "/api/lan/admit", { body: JSON.stringify({ id, code: digits }) });
  if(r.status === 200 && r.data){
    lastStatus = r.data;
    dismissedKnocks.delete(id);
    toast("Device linked", 2400, { id: "lan-admit" });
    onDone?.();
  } else {
    if(errEl) errEl.textContent = r.data?.error || "Code did not match.";
  }
}

async function rejectDevice(id, onDone){
  const r = await storeApi("POST", "/api/lan/reject", { body: JSON.stringify({ id }) });
  if(r.status === 200 && r.data){
    lastStatus = r.data;
    dismissedKnocks.add(id);
    onDone?.();
  }
}

async function forgetDevice(id, name, onDone){
  const r = await storeApi("POST", "/api/lan/forget", { body: JSON.stringify({ id }) });
  if(r.status === 200 && r.data){
    lastStatus = r.data;
    toast(`Removed ${name}`, 2400, { id: "lan-forget" });
    onDone?.();
  }
}

function renderKnockToast(knocks){
  const active = (knocks || []).filter(k => !dismissedKnocks.has(k.id));
  if(!active.length){
    if(knockEl){ knockEl.remove(); knockEl = null; }
    return;
  }
  // Hide toast if Settings panel is already visible on screen
  if(panelHost && panelHost.offsetParent !== null){
    if(knockEl){ knockEl.remove(); knockEl = null; }
    return;
  }
  const k = active[0];
  if(knockEl && knockEl.dataset.id === k.id) return;
  if(knockEl) knockEl.remove();
  knockEl = el("div", "lan-knock-toast");
  knockEl.dataset.id = k.id;
  knockEl.setAttribute("role", "dialog");
  knockEl.setAttribute("aria-label", `${k.name} wants to link`);

  const title = el("strong", null, `${k.name} wants to link`);
  const sub = el("div", "lan-knock-sub", "Type the 6-digit code shown on the device:");
  const row = el("form", "lan-knock-row");
  const inp = el("input", "scr-field num lan-code-in");
  inp.placeholder = "000 000"; inp.maxLength = 7; inp.autocomplete = "one-time-code";
  const err = el("div", "lan-err", "");
  const go = el("button", "olab-btn", "Link"); go.type = "submit";
  const no = btn("olab-mini-btn", "Decline", () => rejectDevice(k.id, () => { renderKnockToast(lastStatus?.knocks); paintPanel(); }));
  row.addEventListener("submit", e => {
    e.preventDefault();
    admitDevice(k.id, inp.value, err, () => { renderKnockToast(lastStatus?.knocks); paintPanel(); });
  });
  row.append(inp, go, no);
  knockEl.append(title, sub, row, err);
  document.body.append(knockEl);
}

function paintPanel(){
  if(!panelHost) return;
  panelHost.textContent = "";
  const st = lastStatus;
  const wrap = el("div", "lan-sec");

  // 1. Master toggle
  const toggleRow = el("label", "lan-toggle-row");
  const chk = el("input");
  chk.type = "checkbox";
  chk.checked = !!st?.enabled;
  chk.addEventListener("change", async () => {
    const r = await storeApi("POST", "/api/lan/config", { body: JSON.stringify({ enabled: chk.checked }) });
    if(r.status === 200 && r.data){
      lastStatus = r.data;
      if(chk.checked) await fetchStatus(true);
      paintPanel();
    }
  });
  const tText = el("div", "lan-toggle-txt");
  tText.append(
    el("strong", null, "Allow phone & trusted local network access"),
    el("small", null, "Serves Chartbook on your home Wi-Fi / LAN with X25519 + ChaCha20-Poly1305 end-to-end encryption. Every device must be linked once with a 6-digit code.")
  );
  toggleRow.append(chk, tText);
  wrap.append(toggleRow);

  if(st?.error){
    wrap.append(el("div", "lan-err", st.error));
  }

  // 2. Live URL + QR Code
  if(st?.running && st.url){
    const addrBox = el("div", "lan-addr-box");
    const urlCol = el("div", "lan-url-col");
    urlCol.append(el("span", "lan-lbl", "Open on your phone or LAN browser"));
    const urlRow = el("div", "lan-url-row");
    const code = el("code", "num lan-url", st.url);
    const copyB = btn("olab-btn", "Copy", () => {
      navigator.clipboard?.writeText(st.url).then(() => toast("Copied LAN URL", 2000, { id: "lan-copy" })).catch(() => {});
    });
    urlRow.append(code, copyB);
    urlCol.append(urlRow);
    urlCol.append(el("small", "lan-muted", "Includes live charting (1s/tick), Options Lab, SEC Research, Plan, Portfolio & live sync."));

    const qrBox = el("div", "lan-qr-box");
    try{
      qrBox.innerHTML = qrSvg(st.url, { size: 128, margin: 3, ariaLabel: `QR code for ${st.url}` });
    }catch{
      qrBox.textContent = st.url;
    }
    addrBox.append(urlCol, qrBox);
    wrap.append(addrBox);
  }

  // 3. Windows Firewall status
  if(st?.firewall?.supported){
    const fwBox = el("div", "lan-fw-box");
    const info = el("div", "lan-fw-txt");
    const ok = st.firewall.allowed && st.firewall.network !== "Public";
    info.append(
      el("strong", ok ? "up" : "", ok ? `Firewall ready (${st.firewall.network} network)` : `Firewall: ${st.firewall.network} network`),
      st.firewall.detail ? el("small", null, st.firewall.detail) : el("small", null, "Inbound TCP allowed for LocalSubnet on Private networks only.")
    );
    const fwBtn = btn("olab-mini-btn outlined", ok ? "Recheck" : "Allow on Private network", async () => {
      fwBtn.disabled = true;
      const r = await storeApi("POST", "/api/lan/firewall", { body: "{}" });
      fwBtn.disabled = false;
      if(r.status === 200 && r.data?.firewall){
        lastStatus = { ...lastStatus, firewall: r.data.firewall };
        paintPanel();
      }
    });
    fwBox.append(info, fwBtn);
    wrap.append(fwBox);
  }

  // 4. Active pairing requests (knocks)
  const knocks = st?.knocks || [];
  if(knocks.length){
    const kSec = el("div", "lan-subsec");
    kSec.append(el("h4", null, "Pairing requests"));
    for(const k of knocks){
      const card = el("form", "lan-dev-row");
      const nameCol = el("div", "lan-dev-info");
      nameCol.append(el("strong", null, k.name), el("small", "num", `Expires in ${k.left}s`));
      const inp = el("input", "scr-field num lan-code-in");
      inp.placeholder = "000 000"; inp.maxLength = 7;
      const err = el("div", "lan-err", "");
      const linkB = el("button", "olab-btn", "Link"); linkB.type = "submit";
      const decB = btn("olab-mini-btn", "Decline", () => rejectDevice(k.id, paintPanel));
      card.addEventListener("submit", e => {
        e.preventDefault();
        admitDevice(k.id, inp.value, err, paintPanel);
      });
      card.append(nameCol, inp, linkB, decB, err);
      kSec.append(card);
    }
    wrap.append(kSec);
  }

  // 5. Paired devices
  const devs = st?.devices || [];
  const dSec = el("div", "lan-subsec");
  dSec.append(el("h4", null, `Linked devices (${devs.length})`));
  if(!devs.length){
    dSec.append(el("p", "lan-muted", "No devices linked yet. Open the URL above on your phone to start pairing."));
  } else {
    for(const d of devs){
      const row = el("div", "lan-dev-row");
      const info = el("div", "lan-dev-info");
      const when = d.since ? new Date(d.since).toLocaleDateString([], { dateStyle: "medium" }) : "";
      info.append(el("strong", null, d.name), el("small", null, when ? `Linked ${when}` : "Linked"));
      row.append(info, btn("olab-mini-btn outlined danger", "Forget", () => forgetDevice(d.id, d.name, paintPanel)));
      dSec.append(row);
    }
  }
  wrap.append(dSec);
  panelHost.append(wrap);
}

function startPolling(){
  if(pollTimer) return;
  pollTimer = setInterval(async () => {
    if(typeof document !== "undefined" && document.hidden) return;
    if(!lastStatus?.enabled && !(panelHost && panelHost.offsetParent !== null)) return;
    const st = await fetchStatus(false);
    if(!st) return;
    renderKnockToast(st.knocks);
    if(panelHost && panelHost.offsetParent !== null) paintPanel();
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
      host.textContent = "Checking LAN status…";
      fetchStatus(true).then(() => {
        paintPanel();
        renderKnockToast(lastStatus?.knocks);
      });
    },
  });
  fetchStatus(false).then(st => { if(st) renderKnockToast(st.knocks); });
  startPolling();
}
