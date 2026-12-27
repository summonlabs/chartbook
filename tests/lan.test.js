/* Local: Encrypted LAN crypto (RFC 7748 + RFC 8439 + Python<->JS match) & QR encoder tests. */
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
} from "../js/lan-crypto.js";
import { qrMatrix, qrSvg } from "../js/qr.js";

export default t => {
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

  t.test("qr: valid ISO 18004 matrix dimensions, finder patterns, and SVG output", a => {
    const url = "http://192.168.1.42:8086";
    const mat = qrMatrix(url);
    a.ok([21, 25, 29, 33].includes(mat.length), `valid QR size ${mat.length}`);
    a.ok(mat.every(row => row.length === mat.length), "square matrix");
    // Top-left 7x7 finder corners
    a.ok(mat[0][0] && mat[0][6] && mat[6][0] && mat[6][6] && mat[3][3], "top-left finder");
    a.ok(!mat[1][1] && !mat[1][5] && !mat[5][1], "top-left finder ring");
    const svg = qrSvg(url, { size: 128 });
    a.ok(svg.startsWith("<svg") && svg.includes('width="128"') && svg.includes("<path d="), "SVG rendered");
  });
};
