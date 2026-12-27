/* ---------------- Zero-dependency LAN E2E cryptography (pure JS, no crypto.subtle) ----------------
   Works on plain http://<lan-ip> origins where browsers disable crypto.subtle:
   - SHA-256 (FIPS 180-4)
   - X25519 Diffie-Hellman (RFC 7748, BigInt Montgomery ladder)
   - ChaCha20-Poly1305 AEAD (RFC 8439)
   - Matches server/lan_crypto.py byte-for-byte. */

const te = new TextEncoder();
const td = new TextDecoder();

export function bytesToHex(b){
  let s = "";
  for(let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}
export function hexToBytes(hex){
  const s = String(hex || "").trim();
  if(s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) return null;
  const out = new Uint8Array(s.length / 2);
  for(let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function concatBytes(...arrs){
  let len = 0;
  for(const a of arrs) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for(const a of arrs){ out.set(a, off); off += a.length; }
  return out;
}
export function randomBytes(n){
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/* ---------------- SHA-256 ---------------- */
const SHA_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export function sha256(msg){
  const len = msg.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(msg);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for(let off = 0; off < paddedLen; off += 64){
    for(let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for(let i = 16; i < 64; i++){
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for(let i = 0; i < 64; i++){
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0); odv.setUint32(4, h1); odv.setUint32(8, h2); odv.setUint32(12, h3);
  odv.setUint32(16, h4); odv.setUint32(20, h5); odv.setUint32(24, h6); odv.setUint32(28, h7);
  return out;
}

/* ---------------- RFC 7748 X25519 ---------------- */
const P = (1n << 255n) - 19n;
const A24 = 121665n;
const BASE_U = new Uint8Array(32); BASE_U[0] = 9;
const POLY_P = (1n << 130n) - 5n;
const MASK128 = (1n << 128n) - 1n;

const modP = x => { const r = x % P; return r < 0n ? r + P : r; };
function powMod(base, exp, mod){
  let res = 1n, b = base % mod, e = exp;
  if(b < 0n) b += mod;
  while(e > 0n){
    if(e & 1n) res = (res * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return res;
}
function bytesToBigLE(bytes){
  let n = 0n;
  for(let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}
function bigToBytesLE(n, len){
  const out = new Uint8Array(len);
  let v = n;
  for(let i = 0; i < len; i++){ out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}
const cswap = (swap, a, b) => {
  const mask = swap ? -1n : 0n;
  const dummy = mask & (a ^ b);
  return [a ^ dummy, b ^ dummy];
};

/** RFC 7748 X25519 scalar multiplication on Curve25519 (32-byte inputs). */
export function x25519(kBytes, uBytes){
  if(kBytes.length !== 32 || uBytes.length !== 32) throw new Error("x25519 requires 32-byte inputs");
  const kb = new Uint8Array(kBytes);
  kb[0] &= 248; kb[31] &= 127; kb[31] |= 64;
  const k = bytesToBigLE(kb);
  const ub = new Uint8Array(uBytes); ub[31] &= 127;
  const x1 = bytesToBigLE(ub) % P;
  let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
  for(let t = 254n; t >= 0n; t--){
    const kt = (k >> t) & 1n;
    swap ^= kt;
    [x2, x3] = cswap(swap, x2, x3);
    [z2, z3] = cswap(swap, z2, z3);
    swap = kt;

    const A = modP(x2 + z2);
    const AA = modP(A * A);
    const B = modP(x2 - z2);
    const BB = modP(B * B);
    const E = modP(AA - BB);
    const C = modP(x3 + z3);
    const D = modP(x3 - z3);
    const DA = modP(D * A);
    const CB = modP(C * B);
    const s1 = modP(DA + CB);
    const s2 = modP(DA - CB);
    x3 = modP(s1 * s1);
    z3 = modP(x1 * modP(s2 * s2));
    x2 = modP(AA * BB);
    z2 = modP(E * modP(AA + A24 * E));
  }
  [x2, x3] = cswap(swap, x2, x3);
  [z2, z3] = cswap(swap, z2, z3);
  return bigToBytesLE(modP(x2 * powMod(z2, P - 2n, P)), 32);
}
export const x25519Public = secretBytes => x25519(secretBytes, BASE_U);

/* ---------------- RFC 8439 ChaCha20-Poly1305 ---------------- */
const rotl = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
function quarter(s, a, b, c, d){
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 7);
}
export function chacha20Block(key, counter, nonce){
  const kdv = new DataView(key.buffer, key.byteOffset, key.byteLength);
  const ndv = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  const st = new Uint32Array([
    0x61707865, 0x3320646e, 0x79622d32, 0x6b206574,
    kdv.getUint32(0, true), kdv.getUint32(4, true), kdv.getUint32(8, true), kdv.getUint32(12, true),
    kdv.getUint32(16, true), kdv.getUint32(20, true), kdv.getUint32(24, true), kdv.getUint32(28, true),
    counter >>> 0,
    ndv.getUint32(0, true), ndv.getUint32(4, true), ndv.getUint32(8, true),
  ]);
  const w = new Uint32Array(st);
  for(let i = 0; i < 10; i++){
    quarter(w, 0, 4, 8, 12); quarter(w, 1, 5, 9, 13); quarter(w, 2, 6, 10, 14); quarter(w, 3, 7, 11, 15);
    quarter(w, 0, 5, 10, 15); quarter(w, 1, 6, 11, 12); quarter(w, 2, 7, 8, 13); quarter(w, 3, 4, 9, 14);
  }
  const out = new Uint8Array(64);
  const odv = new DataView(out.buffer);
  for(let i = 0; i < 16; i++) odv.setUint32(i * 4, (w[i] + st[i]) >>> 0, true);
  return out;
}
function chacha20Xor(key, counter, nonce, data){
  const out = new Uint8Array(data.length);
  for(let off = 0; off < data.length; off += 64){
    const blk = chacha20Block(key, counter + Math.floor(off / 64), nonce);
    const end = Math.min(64, data.length - off);
    for(let i = 0; i < end; i++) out[off + i] = data[off + i] ^ blk[i];
  }
  return out;
}
function poly1305Tag(otk, msg){
  const r = bytesToBigLE(otk.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const s = bytesToBigLE(otk.subarray(16, 32));
  let acc = 0n;
  for(let off = 0; off < msg.length; off += 16){
    const chunk = msg.subarray(off, Math.min(msg.length, off + 16));
    let n = bytesToBigLE(chunk) | (1n << BigInt(chunk.length * 8));
    acc = ((acc + n) * r) % POLY_P;
  }
  return bigToBytesLE((acc + s) & MASK128, 16);
}
function macData(aad, ct){
  const padA = (16 - (aad.length & 15)) & 15;
  const padC = (16 - (ct.length & 15)) & 15;
  const lens = new Uint8Array(16);
  const dv = new DataView(lens.buffer);
  dv.setBigUint64(0, BigInt(aad.length), true);
  dv.setBigUint64(8, BigInt(ct.length), true);
  return concatBytes(aad, new Uint8Array(padA), ct, new Uint8Array(padC), lens);
}

export function aeadSeal(key, nonce, plaintext, aad = new Uint8Array()){
  const otk = chacha20Block(key, 0, nonce).subarray(0, 32);
  const ct = chacha20Xor(key, 1, nonce, plaintext);
  const tag = poly1305Tag(otk, macData(aad, ct));
  return concatBytes(ct, tag);
}
export function aeadOpen(key, nonce, sealed, aad = new Uint8Array()){
  if(sealed.length < 16) return null;
  const ct = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const otk = chacha20Block(key, 0, nonce).subarray(0, 32);
  const exp = poly1305Tag(otk, macData(aad, ct));
  let diff = 0;
  for(let i = 0; i < 16; i++) diff |= tag[i] ^ exp[i];
  if(diff !== 0) return null;
  return chacha20Xor(key, 1, nonce, ct);
}

/* ---------------- Session framing (matches server/lan_crypto.py) ---------------- */
export const seqNonce = n => {
  const b = new Uint8Array(12);
  new DataView(b.buffer).setBigUint64(4, BigInt(n), false);
  return b;
};
export const seqAad = (lineId, n) => te.encode(`${lineId} ${n}`);

export function deriveLine(secretBytes, lineId, serverPubBytes){
  const clientPub = x25519Public(secretBytes);
  const shared = x25519(secretBytes, serverPubBytes);
  if(shared.every(b => b === 0)) throw new Error("invalid server public key");
  const k = way => sha256(concatBytes(te.encode(`chartdesk-lan 1 ${way}`), shared, clientPub, serverPubBytes));
  return { id: lineId, up: k("up"), down: k("down"), n: 0 };
}
export function packEnvelope(head, body = new Uint8Array()){
  const h = te.encode(JSON.stringify(head));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, h.length, false);
  return concatBytes(len, h, body);
}
export function unpackEnvelope(bytes){
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  const head = JSON.parse(td.decode(bytes.subarray(4, 4 + size)));
  return [head, bytes.subarray(4 + size)];
}
export const sealLine = (line, n, plain) => aeadSeal(line.up, seqNonce(n), plain, seqAad(line.id, n));
export const openLine = (line, n, sealed) => aeadOpen(line.down, seqNonce(n), sealed, seqAad(line.id, n));
