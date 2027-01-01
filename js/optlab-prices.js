/* ---------------- Options Lab: which option prices can be believed (pure, no DOM) ----------------
   What Yahoo sends for a chain (checked on 14 symbols, 2026-12-27, a Sunday):
   - open: a bid and an ask per contract;
   - closed: every bid and ask is 0, but for a few left over from weeks ago (some at strikes from before a split), the
     volatilities are placeholders (0.125, 0.25, 0.5 ...), and the last trades are hours to weeks apart. The stock stood
     somewhere else at each of them, so two of them side by side can make a spread that never existed.
   So a chain that is not quoted is not priced from its last trades one by one. Each trade gives the volatility it was made
   at, with the stock's price at that moment; one smooth curve of volatility over the strikes is fitted to them, and every
   contract is priced from that curve at the stock's own last price ("est"), and the few a bend of the curve leaves out of
   order are put back in it (putInOrder). While the market is open the middle of the quote is the price, unless
   it cannot be one (chainFaults), when the curve stands in for it. */

const fin = v => typeof v === "number" && Number.isFinite(v);

/** Solve the symmetric positive system A x = b (small, dense; A and b are changed). Null when it is singular. */
function solve(A, b){
  const n = b.length;
  for(let i = 0; i < n; i++){
    let p = i;
    for(let r = i + 1; r < n; r++) if(Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    if(!(Math.abs(A[p][i]) > 1e-14)) return null;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for(let r = i + 1; r < n; r++){
      const f = A[r][i] / A[i][i];
      if(!f) continue;
      for(let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  for(let i = n - 1; i >= 0; i--){
    for(let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c];
    b[i] /= A[i][i];
  }
  return b;
}

const KNOTS = 21;
const STIFF = 0.3;                      // chosen on 1,127 trades kept from the curve: it met them with a median of 1.7 %, 90 % within 8 %
/** One smooth curve through volatilities. `obs`: [{z, iv, sd}] (z = ln(strike / stock) / sqrt(years), sd = how far off
    the volatility may be). Knots joined by straight lines, their bends penalised by `stiff`, points far off the others
    let go (Tukey's weights). Beyond the outermost point it stays level. -> {at(z), used, lo, hi, atm} or null (fewer than
    three points). */
export function fitVolCurve(obs, stiff = STIFF){
  const pts = (obs || []).filter(o => fin(o.z) && fin(o.iv) && o.iv > 0 && o.sd > 0).sort((a, b) => a.z - b.z);
  if(pts.length < 3) return null;
  const lo = pts[0].z, hi = pts[pts.length - 1].z;
  if(!(hi - lo > 1e-6)) return null;
  const h = (hi - lo) / (KNOTS - 1);
  const place = z => { const u = Math.max(0, Math.min(KNOTS - 1, (z - lo) / h)), i = Math.min(KNOTS - 2, Math.floor(u)); return [i, u - i]; };
  // robust from the start: the first weights come from the distance to the middle of each point's neighbours
  const near = pts.map((p, i) => { const s = pts.slice(Math.max(0, i - 3), i + 4).map(x => x.iv).sort((a, b) => a - b); return s[s.length >> 1]; });
  let fit = null, res = pts.map((p, i) => (p.iv - near[i]) / p.sd);
  for(let round = 0; round < 8; round++){
    const mad = res.map(Math.abs).sort((a, b) => a - b)[res.length >> 1], c = 4.7 * Math.max(1, 1.48 * mad);
    const w = res.map((r, i) => Math.abs(r) >= c ? 0 : (1 - (r / c) ** 2) ** 2 / pts[i].sd ** 2);
    const sum = w.reduce((a, b) => a + b, 0);
    if(!(sum > 0)) return null;
    const A = Array.from({ length: KNOTS }, () => new Array(KNOTS).fill(0)), b = new Array(KNOTS).fill(0);
    pts.forEach((p, i) => {
      if(!w[i]) return;
      const [k, t] = place(p.z), v = w[i] / sum;
      A[k][k] += v * (1 - t) ** 2; A[k][k + 1] += v * t * (1 - t); A[k + 1][k] += v * t * (1 - t); A[k + 1][k + 1] += v * t * t;
      b[k] += v * (1 - t) * p.iv; b[k + 1] += v * t * p.iv;
    });
    const s = stiff * 0.02;
    for(let k = 1; k < KNOTS - 1; k++) for(const [i, x] of [[k - 1, 1], [k, -2], [k + 1, 1]]) for(const [j, y] of [[k - 1, 1], [k, -2], [k + 1, 1]]) A[i][j] += s * x * y;
    for(let k = 0; k < KNOTS; k++) A[k][k] += 1e-9;
    fit = solve(A, b);
    if(!fit) return null;
    res = pts.map(p => { const [k, t] = place(p.z); return (p.iv - fit[k] * (1 - t) - fit[k + 1] * t) / p.sd; });
  }
  const knots = fit.map(v => Math.max(0.01, v));
  const at = z => { const [k, t] = place(z); return knots[k] * (1 - t) + knots[k + 1] * t; };
  return { at, atm: at(0), lo, hi, used: res.filter(r => Math.abs(r) < 4.7).length };
}

/** The contracts of one kind whose prices cannot stand together: [strike, ...] of the breaks of these rules, which hold
    for American options too. `list`: [{strike, price}] rising by strike. A call never costs more at a higher strike, a put never less; two strikes never differ by more than their
    distance; the middle one of three never costs more than the line between the outer two (`slack`: what a price may be off by
    for this last rule, its half spread: the middles of real quotes bend by less than that all the time). */
export function chainFaults(list, kind, S, slack = () => 0){
  const tiny = S * 1e-6;
  const out = new Set(), up = kind === "put" ? 1 : -1;
  for(let i = 0; i < list.length; i++){
    const a = list[i], own = Math.max(0, up * (a.strike - S));
    if(a.price < own - tiny || a.price > (kind === "put" ? a.strike : S) + tiny) out.add(a.strike);
    const b = list[i + 1];
    if(!b) continue;
    const step = up * (b.price - a.price);
    if(step < -tiny || step > b.strike - a.strike + tiny){ out.add(a.strike); out.add(b.strike); }
    const c = list[i + 2];
    if(!c) continue;
    const u = (b.strike - a.strike) / (c.strike - a.strike), line = a.price * (1 - u) + c.price * u;
    if(b.price > line + tiny + slack(a) * (1 - u) + slack(b) + slack(c) * u){ out.add(a.strike); out.add(b.strike); out.add(c.strike); }
  }
  return [...out];
}

/** Prices of one kind put in order: `list` [{strike, price}] rising by strike -> their prices, each lowered to the line
    under it where its neighbours show it is too dear (the lower convex hull, from a strike of 0 to one far above, whose
    prices are known). What comes out passes every rule of chainFaults, and what was in order already is not touched. */
export function putInOrder(list, kind, S){
  if(!list.length) return [];
  const put = kind === "put", far = 20 * Math.max(S, list[list.length - 1].strike), own = k => Math.max(0, put ? k - S : S - k);
  const pts = [[0, put ? 0 : S], ...list.map(x => [x.strike, Math.min(put ? x.strike : S, Math.max(own(x.strike), x.price))]), [far, put ? far - S : 0]], hull = [];
  for(const p of pts){
    while(hull.length > 1){
      const [a, b] = [hull[hull.length - 2], hull[hull.length - 1]];
      if((b[1] - a[1]) * (p[0] - a[0]) <= (p[1] - a[1]) * (b[0] - a[0])) break;
      hull.pop();
    }
    hull.push(p);
  }
  let h = 0;
  return list.map(({ strike }) => {
    while(hull[h + 1][0] < strike) h++;
    const [a, b] = [hull[h], hull[h + 1]];
    return Math.max(own(strike), a[1] + (b[1] - a[1]) * (strike - a[0]) / (b[0] - a[0]));
  });
}

/** The stock's close on the exchange day of `exp` (midnight UTC of it), from a daily Yahoo chart answer, as it was that day:
    Yahoo divides old closes by every later split, a strike of that day is not divided. Null when the day has no bar. */
export function closeOfDay(raw, exp){
  const r = raw?.chart?.result?.[0], ts = r?.timestamp, cl = r?.indicators?.quote?.[0]?.close, off = r?.meta?.gmtoffset ?? -18000;
  if(!Array.isArray(ts) || !Array.isArray(cl)) return null;
  const i = ts.findIndex(t => Math.floor((t + off) / 86400) === Math.floor(exp / 86400));
  if(i < 0 || !fin(cl[i]) || !(cl[i] > 0)) return null;
  const later = Object.values(r.events?.splits || {}).filter(s => s.date > ts[i] && s.numerator > 0 && s.denominator > 0);
  return +later.reduce((p, s) => p * s.numerator / s.denominator, cl[i]).toFixed(6);
}

/** The stock's price at a moment, from its own bars (a Yahoo chart answer): (ts) -> price, or null outside the sessions
    the bars cover. Null for an answer without bars. */
export function priceHistory(raw){
  const r = raw?.chart?.result?.[0], ts = r?.timestamp, cl = r?.indicators?.quote?.[0]?.close, op = r?.indicators?.quote?.[0]?.open;
  if(!Array.isArray(ts) || !Array.isArray(cl)) return null;
  const bars = [];
  ts.forEach((t, i) => { if(fin(t) && fin(cl[i]) && cl[i] > 0) bars.push([t, fin(op?.[i]) && op[i] > 0 ? op[i] : cl[i], cl[i]]); });
  if(!bars.length) return null;
  const steps = bars.slice(1).map((b, i) => b[0] - bars[i][0]).filter(d => d > 0).sort((a, b) => a - b), step = steps[steps.length >> 1] || 300;
  return t => {
    let i = 0, j = bars.length - 1;
    if(!(t >= bars[0][0])) return null;
    while(i < j){ const m = (i + j + 1) >> 1; if(bars[m][0] <= t) i = m; else j = m - 1; }
    const [at, o, c] = bars[i];
    return t > at + 4 * step ? null : o + (c - o) * Math.min(1, (t - at) / step);
  };
}
