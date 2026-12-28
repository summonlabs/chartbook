/* ---------------- Sealed LAN transport (Tephra-style, X25519 + ChaCha20-Poly1305) ----------------
   Activates ONLY on non-localhost http:// origins (e.g. http://192.168.1.42:8086 on a phone or
   another browser on your trusted local network). On 127.0.0.1 / localhost and in Node tests,
   it is a complete no-op.
   - Generates & persists a random 48-hex-char device key in localStorage["chartdesk.lanKey"]
   - Wraps window.fetch so every same-origin /api/* and /yahoo/* call (except /api/lan/hello and
     /api/lan/sealed) travels encrypted end-to-end with forward secrecy and replay protection
   - Shows a clean 6-digit OTP Pairing Overlay (#lanPairWrap) until admitted on the PC, polling
     /api/health every 2 s and reloading seamlessly into the full unlocked app once admitted. */
import {
  bytesToHex,
  hexToBytes,
  randomBytes,
  x25519Public,
  deriveLine,
  packEnvelope,
  unpackEnvelope,
  sealLine,
  openLine,
} from "./lan-crypto.js";

export const LAN_KEY_STORE = "chartdesk.lanKey";
export const HELLO_ROUTE = "/api/lan/hello";
export const SEALED_ROUTE = "/api/lan/sealed";

const KEY_RE = /^[0-9a-fA-F]{48}$/;
const td = new TextDecoder();
const te = new TextEncoder();

export function isLanOrigin(loc = globalThis.location){
  if(!loc || loc.protocol !== "http:") return false;
  const h = String(loc.hostname || "").toLowerCase();
  return !!h && h !== "127.0.0.1" && h !== "localhost";
}

let cachedKey = null;
let pageId = Math.floor(Math.random() * 1e9) + 1;
let activeLinePromise = null;
const pageFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
let rawFetch = pageFetch;
let linkListeners = new Set();
let pairWrapEl = null;
let pairCodeEl = null;
let pairLeftEl = null;
let pairBarFill = null;
let pairTimeEl = null;
let pairMode = "";
let pairTimer = null;
let pairPoll = null;
let pairUntil = 0;

export function onLinkState(fn){
  linkListeners.add(fn);
  return () => linkListeners.delete(fn);
}
function notifyLink(st){
  for(const fn of linkListeners){ try{ fn(st); }catch{} }
}

/** Persistent 48-hex-char device key (only its SHA-256 hash is stored on the PC). */
export function getDeviceKey(storage = null){
  if(cachedKey && KEY_RE.test(cachedKey)) return cachedKey;
  const st = storage ?? (() => { try{ return globalThis.localStorage; }catch{ return null; } })();
  try{
    const saved = st?.getItem(LAN_KEY_STORE);
    if(saved && KEY_RE.test(saved)){ cachedKey = saved.toLowerCase(); return cachedKey; }
  }catch{}
  const fresh = bytesToHex(randomBytes(24));
  cachedKey = fresh;
  try{ st?.setItem(LAN_KEY_STORE, fresh); }catch{}
  return fresh;
}

async function handshake(){
  const secret = randomBytes(32);
  const pubHex = bytesToHex(x25519Public(secret));
  const r = await rawFetch(HELLO_ROUTE, {
    method: "POST",
    cache: "no-store",
    headers: { "X-ChartDesk": "1", "Content-Type": "text/plain" },
    body: pubHex,
  });
  if(!r.ok) throw new Error(`LAN handshake failed (${r.status})`);
  const data = await r.json();
  const serverPub = hexToBytes(data?.open);
  if(!data?.id || !serverPub || serverPub.length !== 32) throw new Error("Invalid LAN handshake reply");
  const line = deriveLine(secret, data.id, serverPub);
  // The PC takes only small requests on a line until a linked device's key came over it: this one brings the key, so a
  // large save that comes first on a new line is not refused (413).
  try{ await sendOnce(line, "GET", "/api/health", {}, new Uint8Array()); }catch{ /* the request that wanted the line says it */ }
  return line;
}

function normalizePath(url){
  if(typeof url === "string"){
    if(url.startsWith("/")) return url;
    try{
      const u = new URL(url, globalThis.location.href);
      return u.pathname + u.search;
    }catch{ return url; }
  }
  if(url && typeof url.url === "string"){
    try{
      const u = new URL(url.url, globalThis.location.href);
      return u.pathname + u.search;
    }catch{ return url.url; }
  }
  return String(url || "/");
}

function extractHeaders(hdrs){
  const out = {};
  if(!hdrs) return out;
  if(typeof hdrs.forEach === "function"){
    hdrs.forEach((v, k) => { out[k] = v; });
  } else if(Array.isArray(hdrs)){
    for(const [k, v] of hdrs) out[k] = String(v);
  } else if(typeof hdrs === "object"){
    for(const [k, v] of Object.entries(hdrs)) if(v != null) out[k] = String(v);
  }
  return out;
}

async function extractBodyBytes(body){
  if(body == null) return new Uint8Array();
  if(body instanceof Uint8Array) return body;
  if(body instanceof ArrayBuffer) return new Uint8Array(body);
  if(typeof body === "string") return te.encode(body);
  if(typeof Blob !== "undefined" && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return te.encode(String(body));
}

/** Seconds the number is still good for: 0 is over, not unknown; 120 only when the PC did not say. */
export function pairSeconds(left){
  const n = Number(left);
  return Number.isFinite(n) ? Math.max(0, n) : 120;
}

function tickPairLeft(){
  if(!pairLeftEl) return;
  const ms = Math.max(0, pairUntil - Date.now());
  const secs = Math.ceil(ms / 1000);
  pairLeftEl.classList.toggle("soon", secs <= 20);
  pairBarFill.style.width = `${Math.min(100, (ms / 120000) * 100)}%`;
  pairTimeEl.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

function showPairOverlay(info){
  if(typeof document === "undefined" || !document.body) return;
  if(!pairWrapEl){
    pairWrapEl = document.createElement("div");
    pairWrapEl.id = "lanPairWrap";
    pairWrapEl.setAttribute("role", "dialog");
    pairWrapEl.setAttribute("aria-modal", "true");
    pairWrapEl.setAttribute("aria-label", "Link this device");
    document.body.append(pairWrapEl);
  }
  pairWrapEl.hidden = false;

  if(info.rejected){
    pairMode = "rejected";
    pairCodeEl = pairLeftEl = pairBarFill = pairTimeEl = null;
    clearInterval(pairPoll); pairPoll = null;
    clearInterval(pairTimer); pairTimer = null;
    pairWrapEl.textContent = "";
    const box = document.createElement("div");
    box.className = "lan-linking";
    const p = document.createElement("p");
    p.textContent = "This device was not linked.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = "Try again";
    btn.addEventListener("click", () => globalThis.location.reload());
    box.append(p, btn);
    pairWrapEl.append(box);
    return;
  }

  pairUntil = Date.now() + pairSeconds(info.left) * 1000;
  if(pairMode === "number" && pairCodeEl && pairCodeEl.isConnected){
    pairCodeEl.textContent = info.number || "—";
    tickPairLeft();
    return;
  }

  pairMode = "number";
  pairWrapEl.textContent = "";
  const box = document.createElement("div");
  box.className = "lan-linking";

  pairCodeEl = document.createElement("strong");
  pairCodeEl.className = "lan-otp-code num";
  pairCodeEl.textContent = info.number || "—";

  pairLeftEl = document.createElement("div");
  pairLeftEl.className = "lan-left";
  const track = document.createElement("div");
  track.className = "lan-track";
  track.setAttribute("aria-hidden", "true");
  pairBarFill = document.createElement("div");
  track.append(pairBarFill);
  pairTimeEl = document.createElement("span");
  pairTimeEl.setAttribute("role", "timer");
  pairLeftEl.append(track, pairTimeEl);

  const p = document.createElement("p");
  p.textContent = "Type this number in ChartBook on the PC to link this device.";
  box.append(pairCodeEl, pairLeftEl, p);
  pairWrapEl.append(box);
  tickPairLeft();

  if(!pairTimer) pairTimer = setInterval(tickPairLeft, 250);
  if(!pairPoll){
    pairPoll = setInterval(async () => {
      try{
        const r = await sealedFetch("/api/health", { method: "GET" });
        if(r.ok){
          clearInterval(pairPoll); pairPoll = null;
          clearInterval(pairTimer); pairTimer = null;
          notifyLink({ state: "linked" });
          globalThis.location.reload();
        }
      }catch{}
    }, 2000);
  }
}

async function sendOnce(line, method, path, headers, bodyBytes, signal){
  const n = ++line.n;
  const env = packEnvelope({
    method,
    path,
    headers,
    key: getDeviceKey(),
    page: pageId,
  }, bodyBytes);
  const sealed = sealLine(line, n, env);
  const res = await rawFetch(SEALED_ROUTE, {
    method: "POST",
    cache: "no-store",
    signal,
    headers: {
      "X-ChartDesk": "1",
      "Content-Type": "application/octet-stream",
      "X-Lan-Line": line.id,
      "X-Lan-Seq": String(n),
    },
    body: sealed,
  });
  if(res.status === 409) return null; // Server restarted / line expired -> re-handshake
  if(!res.ok) return new Response(null, { status: res.status });
  const raw = new Uint8Array(await res.arrayBuffer());
  const plain = openLine(line, n, raw);
  if(!plain) return null;
  const [head, payload] = unpackEnvelope(plain);
  const status = Number(head?.status) || 500;
  const outHeaders = new Headers();
  for(const [k, v] of Object.entries(head?.headers || {})){
    if(v != null && k.toLowerCase() !== "content-length"){
      try{ outHeaders.set(k, String(v)); }catch{}
    }
  }
  if(status === 401){
    try{
      const j = JSON.parse(td.decode(payload));
      if(j?.error === "unlinked"){
        notifyLink({ state: "unlinked", number: j.number, left: j.left });
        if(isLanOrigin()) showPairOverlay({ number: j.number, left: j.left });
      }
    }catch{}
  } else if(status === 403){
    try{
      const j = JSON.parse(td.decode(payload));
      if(j?.error === "rejected" && isLanOrigin()) showPairOverlay({ rejected: true });
    }catch{}
  }
  return new Response(status === 204 || status === 304 ? null : payload, { status, headers: outHeaders });
}

/** Perform an encrypted request through POST /api/lan/sealed (re-handshakes once on 409). */
export async function sealedFetch(url, init = {}){
  const method = String(init.method || (typeof url === "object" && url?.method) || "GET").toUpperCase();
  const path = normalizePath(url);
  const headers = extractHeaders(init.headers || (typeof url === "object" ? url?.headers : null));
  const bodyBytes = await extractBodyBytes(init.body);
  for(let turn = 0; turn < 2; turn++){
    const mine = (activeLinePromise ??= handshake());
    let line;
    try{ line = await mine; }
    catch(err){ if(activeLinePromise === mine) activeLinePromise = null; throw err; }
    const ans = await sendOnce(line, method, path, headers, bodyBytes, init.signal);
    if(ans) return ans;
    if(activeLinePromise === mine) activeLinePromise = null;
  }
  return new Response(JSON.stringify({ error: "lan_conflict" }), { status: 409, headers: { "Content-Type": "application/json" } });
}

// Install transparent window.fetch wrapper ONLY on non-localhost LAN http:// origins
if(isLanOrigin() && rawFetch){
  globalThis.fetch = (input, init) => {
    const p = normalizePath(input);
    const isSame = typeof input === "string"
      ? (input.startsWith("/") || input.startsWith(globalThis.location.origin))
      : (input?.url && String(input.url).startsWith(globalThis.location.origin));
    if(isSame && (p.startsWith("/api/") || p.startsWith("/yahoo/")) && !p.startsWith(HELLO_ROUTE) && !p.startsWith(SEALED_ROUTE)){
      return sealedFetch(input, init);
    }
    return rawFetch(input, init);
  };
}

/** Tests: forget the line and the key; `fetchFn` stands in for the network until the next reset. */
export function resetLanForTests(fetchFn = null){
  rawFetch = fetchFn || pageFetch;
  cachedKey = null;
  activeLinePromise = null;
  clearInterval(pairTimer); pairTimer = null;
  clearInterval(pairPoll); pairPoll = null;
  pairMode = ""; pairCodeEl = pairLeftEl = pairBarFill = pairTimeEl = null;
  if(pairWrapEl){ pairWrapEl.remove?.(); pairWrapEl = null; }
}
