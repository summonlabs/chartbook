/* Local: Encrypted LAN crypto tests (RFC 7748 + RFC 8439 + Python<->JS match). */
import {
  x25519,
  x25519Public,
  aeadSeal,
  aeadOpen,
  deriveLine,
  sealLine,
  openLine,
  packEnvelope,
  unpackEnvelope,
  bytesToHex,
  hexToBytes,
  concatBytes,
  randomBytes,
  sha256,
} from "../js/lan-crypto.js";
import { HELLO_ROUTE, getDeviceKey, pairSeconds, resetLanForTests, sealedFetch } from "../js/lan-transport.js";

/** The PC's side of the line as server/handler.py answers it for a linked device: at most 2048 bytes on a line until
    a request came over it. `frames`: the size of each sealed request, `paths`: what those let through asked for. */
function fakePc(){
  const te = new TextEncoder(), secret = randomBytes(32), pub = x25519Public(secret);
  const pc = { frames: [], paths: [], hellos: 0 };
  let line = null, known = false;
  pc.fetch = async (url, init) => {
    if(url === HELLO_ROUTE){
      const theirs = hexToBytes(init.body), shared = x25519(secret, theirs);
      const k = way => sha256(concatBytes(te.encode(`chartdesk-lan 1 ${way}`), shared, theirs, pub));
      line = { id: `line${++pc.hellos}`, up: k("down"), down: k("up") };      // mirrored: what the page opens, this seals
      known = false;
      return new Response(JSON.stringify({ id: line.id, open: bytesToHex(pub) }));
    }
    const n = Number(init.headers["X-Lan-Seq"]);
    pc.frames.push(init.body.length);
    if(!known && init.body.length > 2048) return new Response("{}", { status: 413 });
    const [head, body] = unpackEnvelope(openLine(line, n, init.body));
    known = true;
    pc.paths.push(`${head.method} ${head.path}`);
    return new Response(sealLine(line, n, packEnvelope({ status: 200, headers: {} }, te.encode(String(body.length)))));
  };
  return pc;
}

/** js/lan-ui.js from its source with its imports stubbed (they reach the whole app; under Node only): just enough of
    a document for its panel, and `answer(route, call)` for the PC. Nothing polls. */
let uiCase = 0;
async function lanPanel(answer, run){
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../js/lan-ui.js", import.meta.url), "utf8").replace(/^import .*$/gm, "");
  class El {
    constructor(tag){ this.tag = tag; this.kids = []; this.on = {}; this.own = ""; this.style = {}; this.classList = { toggle(){} }; }
    append(...k){ this.kids.push(...k); }
    setAttribute(){}
    addEventListener(ev, fn){ this.on[ev] = fn; }
    set textContent(v){ this.own = String(v); this.kids = []; }
    get textContent(){ return this.own + this.kids.map(k => k.textContent).join(" "); }
    all(ok){ return [...(ok(this) ? [this] : []), ...this.kids.flatMap(k => k.all(ok))]; }
  }
  const settle = async () => { for(let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
  const calls = [], host = new El("div");
  let section = null;
  globalThis.__lanUi = {
    toast(){}, isLanOrigin: () => false, registerSettingsSection: s => { section = s; },
    document: { hidden: false, createElement: tag => new El(tag) }, setInterval: () => 1,
    storeApi: async (method, path, { body, timeout = 10000 } = {}) => {      // 10 s: js/sync.js REQ_TIMEOUT_MS
      const call = { route: `${method} ${path}`, body, timeout };
      calls.push(call);
      const [status, data] = await answer(call.route, call);
      return { status, data };
    },
  };
  try{
    const { initLanUi } = await import("data:text/javascript," + encodeURIComponent(
      `const { ${Object.keys(globalThis.__lanUi).join(", ")} } = globalThis.__lanUi;\n${src}\n// ${++uiCase}`));
    initLanUi();
    section.render(host);
    await settle();
    await run({
      settle,
      asked: route => calls.filter(c => c.route === route),
      text: () => host.textContent,
      button: name => host.all(e => e.tag === "button" && e.own === name)[0] || null,
      toggle: () => host.all(e => e.tag === "input")[0],
      show: async () => { section.onShow(); await settle(); },
    });
  }finally{ delete globalThis.__lanUi; }
}
const FW = "POST /api/lan/firewall", LOOK = "GET /api/lan/status?fw=1", CONFIG = "POST /api/lan/config", ALLOW = "Allow in Windows Firewall";
const lanStatus = on => ({ enabled: on, running: on, url: on ? "http://192.168.4.23:8086" : "", error: "", devices: [], knocks: [] });
const firewall = (allowed, network = "Private", detail = allowed ? "" : "Windows Firewall has not allowed phones on port 8086 yet.") =>
  ({ supported: true, allowed, network, detail });
const count = (text, part) => text.split(part).length - 1;

function uiTests(t){
  t.test("lan-ui: phone access already on and the firewall in the way: found, and allowed with one button", async a => {
    let open = false;
    await lanPanel(route => {
      if(route === LOOK) return [200, { ...lanStatus(true), firewall: firewall(open) }];
      if(route === FW){ open = true; return [200, { ok: true, error: "", firewall: firewall(true) }]; }
      return [200, lanStatus(true)];
    }, async p => {
      a.eq(p.asked(LOOK).length, 1, "asked once for this address");
      a.ok(p.asked(LOOK)[0].timeout >= 15000, "PowerShell is given its time");
      a.eq(count(p.text(), firewall(false).detail), 1, "said once");
      a.ok(p.button(ALLOW), "the button is there");
      p.button(ALLOW).on.click();
      a.ok(p.toggle().disabled, "busy while Windows asks");
      a.eq(p.button(ALLOW), null, "not offered twice");
      await p.settle();
      a.ok(p.asked(FW)[0].timeout >= 60000, `time for the user to answer Windows: ${p.asked(FW)[0].timeout} ms`);
      a.eq(p.toggle().disabled, false); a.eq(p.button(ALLOW), null); a.eq(count(p.text(), "Windows Firewall"), 0);
      await p.show();
      a.eq(p.asked(LOOK).length, 1, "allowed: not asked again");
    });
  });

  t.test("lan-ui: turning on asks Windows, and no answer leaves the switch and the button usable", async a => {
    let on = false;
    await lanPanel((route, call) => {
      if(route === CONFIG) on = JSON.parse(call.body).enabled;
      if(route === FW) throw new DOMException("aborted", "AbortError");
      if(route === LOOK) return [200, { ...lanStatus(on), firewall: firewall(false) }];
      return [200, lanStatus(on)];
    }, async p => {
      a.eq(p.asked(LOOK).length, 0, "off: the firewall is not looked at");
      p.toggle().checked = true; p.toggle().on.change();
      a.ok(p.toggle().disabled, "busy");
      await p.settle();
      a.eq(p.asked(FW).length, 1); a.ok(p.asked(FW)[0].timeout >= 60000);
      a.eq(p.toggle().disabled, false, "not stuck");
      a.ok(p.text().includes("did not answer in time")); a.ok(p.button(ALLOW), "it can be tried again");
      a.ok(!p.text().includes(firewall(false).detail), "one message, not two");
      p.toggle().checked = false; p.toggle().on.change();
      await p.settle();
      a.eq(p.toggle().checked, false); a.eq(p.button(ALLOW), null); a.eq(count(p.text(), "Windows Firewall"), 0);
    });
  });

  t.test("lan-ui: a switch request that is not answered does not hold the switch", async a => {
    await lanPanel(route => {
      if(route === CONFIG) throw new TypeError("Failed to fetch");
      return [200, lanStatus(false)];
    }, async p => {
      p.toggle().checked = true; p.toggle().on.change();
      await p.settle();
      a.eq(p.toggle().disabled, false); a.eq(p.toggle().checked, false);
      a.eq(p.asked(FW).length, 0); a.ok(p.text().includes("ChartBook did not answer in time"));
    });
  });

  t.test("lan-ui: a public network is explained without the button, and looked at again when shown", async a => {
    let fw = firewall(false, "Public", "Windows treats this network as public.");
    await lanPanel(route => [200, route === LOOK ? { ...lanStatus(true), firewall: fw } : lanStatus(true)], async p => {
      a.eq(count(p.text(), "treats this network as public"), 1); a.eq(p.button(ALLOW), null);
      fw = firewall(true);
      await p.show();
      a.eq(p.asked(LOOK).length, 2); a.ok(!p.text().includes("public"));
    });
  });
}

export default t => {
  if(globalThis.process?.versions?.node) uiTests(t);

  t.test("lan-transport: a large save that comes first on a new line is not refused (413)", async a => {
    const pc = fakePc();
    resetLanForTests(pc.fetch);
    try{
      getDeviceKey({ getItem: () => null, setItem(){} });
      const body = "x".repeat(100000);
      const [r, r2] = await Promise.all([
        sealedFetch("/api/userdata", { method: "PUT", body, headers: { "X-ChartDesk": "1", "If-Match": '"0123456789abcdef01234567"' } }),
        sealedFetch("/api/health"),
      ]);
      a.eq(r.status, 200); a.eq(await r.text(), "100000"); a.eq(r2.status, 200);
      a.eq(pc.hellos, 1, "one line for both");
      a.eq(pc.paths[0], "GET /api/health", "a small request introduces the device first");
      a.eq(pc.paths.length, 3);
      a.ok(pc.frames[0] < 1024, `it fits what a device not linked may send: ${pc.frames[0]} bytes`);
    }finally{ resetLanForTests(); }
  });

  t.test("lan-transport: the countdown ends at 0 and is 2:00 only when the PC did not say", a => {
    a.eq(pairSeconds(0), 0);
    a.eq(pairSeconds("37"), 37);
    a.eq(pairSeconds(-1), 0);
    a.eq(pairSeconds(undefined), 120);
    a.eq(pairSeconds("soon"), 120);
  });

  t.test("lan-crypto: RFC 7748 X25519 & RFC 8439 ChaCha20-Poly1305 vectors", a => {
    const al = hexToBytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const alp = "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a";
    const bo = hexToBytes("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
    const bop = "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f";
    const sh = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";
    a.eq(bytesToHex(x25519Public(al)), alp);
    a.eq(bytesToHex(x25519Public(bo)), bop);
    a.eq(bytesToHex(x25519(al, hexToBytes(bop))), sh);
    a.eq(bytesToHex(x25519(bo, hexToBytes(alp))), sh);

    const key = hexToBytes("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f");
    const nonce = hexToBytes("070000004041424344454647");
    const aad = hexToBytes("50515253c0c1c2c3c4c5c6c7");
    const pt = new TextEncoder().encode("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
    const sealed = aeadSeal(key, nonce, pt, aad);
    a.eq(bytesToHex(sealed.subarray(sealed.length - 16)), "1ae10b594f09e26a7e902ecbd0600691");
    a.eq(new TextDecoder().decode(aeadOpen(key, nonce, sealed, aad)), new TextDecoder().decode(pt));

    const bad = new Uint8Array(sealed); bad[0] ^= 1;
    a.eq(aeadOpen(key, nonce, bad, aad), null, "tampered ciphertext rejected");
    a.eq(aeadOpen(key, nonce, sealed, new TextEncoder().encode("wrong")), null, "tampered aad rejected");
  });

  t.test("lan-crypto: cross-language Python<->JS sealed vector and envelope round-trip", a => {
    const al = hexToBytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const bop = hexToBytes("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
    const line = deriveLine(al, "line1", bop);
    const ct = sealLine(line, 42, new TextEncoder().encode("chartdesk test"));
    a.eq(bytesToHex(ct), "7e87cb17b9fd0e2b2b61c2f2917a9180bc71b9b31c7f1c663a80897c5cad", "matches server/lan_crypto.py");

    const env = packEnvelope({ method: "GET", path: "/api/health" }, new TextEncoder().encode("payload"));
    const [head, body] = unpackEnvelope(env);
    a.eq(head.method, "GET"); a.eq(head.path, "/api/health");
    a.eq(new TextDecoder().decode(body), "payload");
    // Open with mirrored keys
    const mirrored = { id: line.id, up: line.down, down: line.up, n: 0 };
    a.eq(new TextDecoder().decode(openLine(mirrored, 42, ct)), "chartdesk test");
  });
};
