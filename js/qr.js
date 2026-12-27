/* ---------------- Zero-dependency ISO 18004 QR Code SVG generator ----------------
   Byte mode, Error Correction Level L, Versions 1–4 (up to 78 UTF-8 bytes — plenty for any
   http://192.168.xxx.xxx:8086 LAN URL). Pure ES module, no external dependencies. */

// Version specs (ECC Level L): [size, dataCodewords, ecCodewords, alignmentCenters]
const VER_SPECS = [
  null,
  { size: 21, data: 19, ec: 7,  align: [] },
  { size: 25, data: 34, ec: 10, align: [6, 18] },
  { size: 29, data: 55, ec: 15, align: [6, 22] },
  { size: 33, data: 80, ec: 20, align: [6, 26] },
];

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for(let i = 0; i < 255; i++){
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if(x & 0x100) x ^= 0x11d;
  }
  for(let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();
const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];

function rsGenPoly(degree){
  let p = [1];
  for(let i = 0; i < degree; i++){
    const next = new Array(p.length + 1).fill(0);
    const root = GF_EXP[i];
    for(let j = 0; j < p.length; j++){
      next[j] ^= p[j];
      next[j + 1] ^= gfMul(p[j], root);
    }
    p = next;
  }
  return p;
}
function rsEncode(data, ecLen){
  const gen = rsGenPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data, 0);
  for(let i = 0; i < data.length; i++){
    const factor = res[i];
    if(factor === 0) continue;
    for(let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], factor);
  }
  return res.slice(data.length);
}

function encodeBytes(bytes, spec){
  const bits = [];
  const push = (val, n) => { for(let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(0b0100, 4);        // Byte mode indicator
  push(bytes.length, 8);  // Character count (8 bits for Versions 1–9)
  for(const b of bytes) push(b, 8);
  const maxBits = spec.data * 8;
  const term = Math.min(4, maxBits - bits.length);
  for(let i = 0; i < term; i++) bits.push(0);
  while(bits.length % 8 !== 0) bits.push(0);
  const code = [];
  for(let i = 0; i < bits.length; i += 8){
    let v = 0;
    for(let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    code.push(v);
  }
  const pads = [0xec, 0x11];
  let pi = 0;
  while(code.length < spec.data){ code.push(pads[pi & 1]); pi++; }
  const data = new Uint8Array(code);
  const ec = rsEncode(data, spec.ec);
  const out = new Uint8Array(data.length + ec.length);
  out.set(data, 0);
  out.set(ec, data.length);
  return out;
}

function formatBits(mask){
  // ECC Level L = 01
  const data = (0b01 << 3) | (mask & 7);
  let v = data << 10;
  const gen = 0x537;
  for(let i = 14; i >= 10; i--) if((v >>> i) & 1) v ^= gen << (i - 10);
  return ((data << 10) | v) ^ 0x5412;
}

function makeGrid(size){
  const m = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  const set = (r, c, v, isRes = true) => {
    if(r >= 0 && c >= 0 && r < size && c < size){
      m[r][c] = v ? 1 : 0;
      if(isRes) reserved[r][c] = 1;
    }
  };
  const finder = (r0, c0) => {
    for(let dr = -1; dr <= 7; dr++){
      for(let dc = -1; dc <= 7; dc++){
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const on = inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        set(r0 + dr, c0 + dc, on ? 1 : 0, true);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for(let i = 8; i < size - 8; i++){
    set(6, i, i % 2 === 0 ? 1 : 0, true);
    set(i, 6, i % 2 === 0 ? 1 : 0, true);
  }
  // Reserve format info strips
  for(let i = 0; i <= 8; i++){
    if(i !== 6){ reserved[8][i] = 1; reserved[i][8] = 1; }
  }
  for(let i = 0; i < 8; i++){
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }
  set(size - 8, 8, 1, true); // dark module
  return { m, reserved };
}

function addAlignment(m, reserved, centers){
  if(!centers.length) return;
  const max = centers[centers.length - 1];
  for(const r0 of centers){
    for(const c0 of centers){
      // Skip finder corners
      if((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === max) || (r0 === max && c0 === 6)) continue;
      for(let dr = -2; dr <= 2; dr++){
        for(let dc = -2; dc <= 2; dc++){
          const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          m[r0 + dr][c0 + dc] = on ? 1 : 0;
          reserved[r0 + dr][c0 + dc] = 1;
        }
      }
    }
  }
}

function placeData(m, reserved, codewords){
  const size = m.length;
  const bits = [];
  for(const b of codewords) for(let i = 7; i >= 0; i--) bits.push((b >>> i) & 1);
  let bi = 0;
  let up = true;
  for(let right = size - 1; right > 0; right -= 2){
    if(right === 6) right--;
    for(let vert = 0; vert < size; vert++){
      const r = up ? size - 1 - vert : vert;
      for(let dx = 0; dx < 2; dx++){
        const c = right - dx;
        if(reserved[r][c]) continue;
        m[r][c] = bi < bits.length ? bits[bi++] : 0;
      }
    }
    up = !up;
  }
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyFormat(m, mask){
  const size = m.length;
  const fb = formatBits(mask);
  const bit = i => (fb >>> i) & 1;
  // Top-left around finder
  for(let i = 0; i <= 5; i++) m[8][i] = bit(i);
  m[8][7] = bit(6); m[8][8] = bit(7); m[7][8] = bit(8);
  for(let i = 9; i < 15; i++) m[14 - i][8] = bit(i);
  // Bottom-left & top-right
  for(let i = 0; i < 7; i++) m[size - 1 - i][8] = bit(i);
  for(let i = 7; i < 15; i++) m[8][size - 15 + i] = bit(i);
}

function penalty(m){
  const n = m.length;
  let score = 0;
  // Rule 1: runs of >= 5 same color
  for(let r = 0; r < n; r++){
    let run = 1;
    for(let c = 1; c < n; c++){
      if(m[r][c] === m[r][c - 1]) run++;
      else { if(run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if(run >= 5) score += 3 + (run - 5);
  }
  for(let c = 0; c < n; c++){
    let run = 1;
    for(let r = 1; r < n; r++){
      if(m[r][c] === m[r - 1][c]) run++;
      else { if(run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if(run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for(let r = 0; r < n - 1; r++){
    for(let c = 0; c < n - 1; c++){
      const v = m[r][c];
      if(v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for(let r = 0; r < n; r++) for(let c = 0; c < n; c++) dark += m[r][c];
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/** Generate a QR Code boolean matrix (true = dark module) for `text`. */
export function qrMatrix(text){
  const bytes = new TextEncoder().encode(String(text ?? ""));
  const spec = VER_SPECS.slice(1).find(s => bytes.length + 2 <= s.data);
  if(!spec) throw new Error(`QR text too long (${bytes.length} bytes, max 78)`);
  const codewords = encodeBytes(bytes, spec);
  const { m: base, reserved } = makeGrid(spec.size);
  addAlignment(base, reserved, spec.align);
  placeData(base, reserved, codewords);

  let best = null, bestScore = Infinity;
  for(let mask = 0; mask < 8; mask++){
    const cand = base.map(row => new Uint8Array(row));
    const fn = MASK_FNS[mask];
    for(let r = 0; r < spec.size; r++){
      for(let c = 0; c < spec.size; c++){
        if(!reserved[r][c] && fn(r, c)) cand[r][c] ^= 1;
      }
    }
    applyFormat(cand, mask);
    const s = penalty(cand);
    if(s < bestScore){ bestScore = s; best = cand; }
  }
  return best.map(row => [...row].map(v => v === 1));
}

/** Render a crisp SVG QR code element string for `text` (white background for universal phone scanning). */
export function qrSvg(text, { size = 160, margin = 3, ariaLabel = "QR code" } = {}){
  const mat = qrMatrix(text);
  const n = mat.length;
  const vb = n + margin * 2;
  let d = "";
  for(let r = 0; r < n; r++){
    for(let c = 0; c < n; c++){
      if(mat[r][c]) d += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  const safeLbl = String(ariaLabel).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${size}" height="${size}" role="img" aria-label="${safeLbl}" shape-rendering="crispEdges">`
    + `<rect width="${vb}" height="${vb}" fill="#ffffff"/>`
    + `<path d="${d}" fill="#111318"/>`
    + `</svg>`;
}
