/* ---------------- Options Lab: pure Bjerksund-Stensland (2002) American pricing, chains, strategies, P&L, matrix & curves (no DOM) ----------------
   High-fidelity OptionStrat + OptionsProfitCalculator engine:
   - Bjerksund-Stensland (2002) two-boundary closed-form American pricing with continuous dividend yield (q) and risk-free rate (r)
   - Drezner-Wesolowsky 10-point Gauss-Legendre bivariate normal CDF (bivariateNcdf)
   - Analytical BSM Greeks (exact when early exercise is optimal never) & smooth finite-difference American Greeks
   - Safeguarded Newton-Raphson + bisection American (and European) IV solver
   - Yahoo /api/options parser: live quotes, else one volatility curve per expiration (js/optlab-prices.js)
   - Theoretical synthetic chain generator for non-optionable / crypto / offline symbols
   - 37 preset strategy templates (Bullish, Bearish, Neutral, Volatility) + Custom (up to 8 legs)
   - Exact expiration payoff scanning, asymptotic unbounded checks, bisection breakevens
   - Log-normal Chance of Profit (POP) integration & 81-point Expected Value (EV) quadrature
   - Reg-T / defined-risk collateral estimation
   - Heatmap matrix, payoff curves, probability density overlay, chart level lines, CSV export */
import { expiryClose, expiryDay, expired, daysTo, strikeText, straddleVol, IV_MIN } from "./options-model.js";
import { fmtPrice, fmtDay, fmtPct, DASH } from "./format.js";
import { chainFaults, fitVolCurve, putInOrder } from "./optlab-prices.js";
import { isUsMarketHoliday, usEarlyCloses } from "./time.js";

const DAY = 86400;
const YEAR_S = 365 * DAY;
const SQRT2PI = Math.sqrt(2 * Math.PI);
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW_SHORT = ["Su", "M", "T", "W", "Th", "F", "Sa"];
const NUM_WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight"];
export const MAX_LEGS = 8;
/** The most contracts (or shares) one leg holds: every quantity field and the saved strategy share it. */
export const MAX_LEG_QTY = 10000;
export const DEFAULT_RATE = 0.045;
export const DEFAULT_IV = 0.30;
export const SYNTH_IV = 0.35;
export const IV_LO = 0.005;
export const IV_HI = 5.0;

const fin = v => typeof v === "number" && Number.isFinite(v);
const pos = v => fin(v) && v > 0 ? v : null;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dayNo = (ts, off) => Math.floor((ts + off) / DAY);

/** Decimals for prices around `ref`: `min` from 1 up, below it about five significant digits (0.14: 5, 0.00001234: 9). */
export const priceDecimals = (ref, min = 2) => ref > 0 && ref < 1 ? clamp(Math.ceil(-Math.log10(ref)) + 4, min, 12) : min;
/** A P&L ($) that counts as zero with the underlying at `S`: half a cent, less for a low-priced symbol. */
const zeroPnl = S => Math.min(0.005, S * 1e-4);
/** The unit of the $ floors under collateral and cost: $1, less for a symbol under $1. */
const moneyUnit = S => Math.min(1, pos(S) ?? 1);

/* ---------------- Bjerksund-Stensland (2002) American Pricing & IV Solver ---------------- */
// 10-point Gauss-Legendre quadrature nodes and weights on [0, 1]
const GL_X = [
  0.01304673574141413996, 0.06746831665550774463, 0.16029521585048779688, 0.28330230293537640460, 0.42556283050918439456,
  0.57443716949081560544, 0.71669769706462359540, 0.83970478414951220312, 0.93253168334449225537, 0.98695326425858586004,
];
const GL_W = [
  0.03333567215434406879, 0.07472567457529029657, 0.10954318125799102200, 0.13463335965499817755, 0.14776211235737643508,
  0.14776211235737643508, 0.13463335965499817755, 0.10954318125799102200, 0.07472567457529029657, 0.03333567215434406879,
];
const RHO_2002 = Math.sqrt(0.5 * (Math.sqrt(5) - 1));
const ASR_POS = Math.asin(RHO_2002);
const ASR_NEG = -ASR_POS;
const SN_POS = GL_X.map(x => Math.sin(ASR_POS * x));
const CS2_POS = GL_X.map(x => 2 * Math.cos(ASR_POS * x) ** 2);
const SN_NEG = GL_X.map(x => Math.sin(ASR_NEG * x));
const CS2_NEG = GL_X.map(x => 2 * Math.cos(ASR_NEG * x) ** 2);

/** Standard normal probability density function. */
export function npdf(x){
  return Math.exp(-0.5 * x * x) / SQRT2PI;
}
/** Standard normal cumulative distribution function (Hart 1968 / West 2005, double precision). The American
    formula multiplies far tails by large powers, so the tails must be right relative to their own size. */
export function ncdf(x){
  const z = Math.abs(x);
  let p = 0;
  if(z <= 37){
    const e = Math.exp(-0.5 * z * z);
    if(z < 7.07106781186547){
      const n = (((((0.0352624965998911 * z + 0.700383064443688) * z + 6.37396220353165) * z + 33.912866078383) * z + 112.079291497871) * z + 221.213596169931) * z + 220.206867912376;
      const d = ((((((0.0883883476483184 * z + 1.75566716318264) * z + 16.064177579207) * z + 86.7807322029461) * z + 296.564248779674) * z + 637.333633378831) * z + 793.826512519948) * z + 440.413735824752;
      p = e * n / d;
    } else p = e / (z + 1 / (z + 2 / (z + 3 / (z + 4 / (z + 0.65))))) / SQRT2PI;
  }
  return x > 0 ? 1 - p : p;
}

/** Bivariate standard normal CDF P(X <= a, Y <= b) with correlation rho via Drezner-Wesolowsky
    10-point Gauss-Legendre quadrature (with tail transformation for |rho| >= 0.925). */
export function bivariateNcdf(a, b, rho){
  if(rho <= -1) return Math.max(0, ncdf(a) + ncdf(b) - 1);
  if(rho >= 1) return ncdf(Math.min(a, b));
  if(a <= -37 || b <= -37) return 0;
  if(a >= 37) return ncdf(b);
  if(b >= 37) return ncdf(a);
  if(rho === 0) return ncdf(a) * ncdf(b);
  const a2b2 = a * a + b * b;
  const ab2 = 2 * a * b;
  const asr = Math.asin(rho);
  if(Math.abs(rho) < 0.925){
    let sum = 0;
    for(let i = 0; i < 10; i++){
      const th = asr * GL_X[i];
      const sn = Math.sin(th);
      const cs2 = 2 * Math.cos(th) ** 2;
      const ex = -(a2b2 - ab2 * sn) / cs2;
      if(ex > -700) sum += GL_W[i] * Math.exp(ex);
    }
    return clamp(ncdf(a) * ncdf(b) + (asr / (2 * Math.PI)) * sum, 0, 1);
  }
  const target = rho > 0 ? Math.PI / 2 : -Math.PI / 2;
  const span = target - asr;
  let sum = 0;
  for(let i = 0; i < 10; i++){
    const th = asr + span * GL_X[i];
    const sn = Math.sin(th);
    const cs2 = 2 * Math.cos(th) ** 2;
    if(cs2 > 1e-18){
      const ex = -(a2b2 - ab2 * sn) / cs2;
      if(ex > -700) sum += GL_W[i] * Math.exp(ex);
    }
  }
  const limit = rho > 0 ? ncdf(Math.min(a, b)) : Math.max(0, ncdf(a) + ncdf(b) - 1);
  return clamp(limit - (span / (2 * Math.PI)) * sum, 0, 1);
}

function biv2002(a, b, neg){
  if(a <= -37 || b <= -37) return 0;
  if(a >= 37) return ncdf(b);
  if(b >= 37) return ncdf(a);
  const sn = neg ? SN_NEG : SN_POS;
  const cs2 = neg ? CS2_NEG : CS2_POS;
  const asr = neg ? ASR_NEG : ASR_POS;
  const a2b2 = a * a + b * b;
  const ab2 = 2 * a * b;
  let sum = 0;
  for(let i = 0; i < 10; i++){
    const ex = -(a2b2 - ab2 * sn[i]) / cs2[i];
    if(ex > -700) sum += GL_W[i] * Math.exp(ex);
  }
  return clamp(ncdf(a) * ncdf(b) + (asr / (2 * Math.PI)) * sum, 0, 1);
}

function scaledTerm(logCoeff, prob){
  if(!(prob > 0)) return 0;
  const v = logCoeff + Math.log(prob);
  return v < -700 ? 0 : Math.exp(Math.min(v, 700));
}

function bsmEuroPrice(S, K, T, r, q, sigma, kind){
  const intr = intrinsicValue(Math.max(0, S), K, kind);
  if(!(S > 0 && K > 0)) return intr;
  if(!(T > 0) || !(sigma > 0)){
    const dfR = T > 0 ? Math.exp(-r * T) : 1;
    const dfQ = T > 0 ? Math.exp(-q * T) : 1;
    const f = kind === "put" ? K * dfR - S * dfQ : S * dfQ - K * dfR;
    return Math.max(0, T > 0 ? f : intr);
  }
  const sqT = Math.sqrt(T);
  const v = sigma * sqT;
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / v;
  const d2 = d1 - v;
  const dfQ = Math.exp(-q * T);
  const dfR = Math.exp(-r * T);
  return kind === "put"
    ? Math.max(0, K * dfR * ncdf(-d2) - S * dfQ * ncdf(-d1))
    : Math.max(0, S * dfQ * ncdf(d1) - K * dfR * ncdf(d2));
}

function bs2002Call(S, K, T, r, b, sigma){
  const v = sigma * sigma;
  const sqT = Math.sqrt(T);
  const sv = sigma * sqT;
  const d1 = (Math.log(S / K) + (b + 0.5 * v) * T) / sv;
  const eu = S * Math.exp((b - r) * T) * ncdf(d1) - K * Math.exp(-r * T) * ncdf(d1 - sv);
  // Never under exercising now or holding to the end, on either side of the X2 trigger: at X2 the formula is
  // worth exactly the intrinsic value, so one floor for both sides keeps the price continuous there
  const floor = Math.max(0, S - K, eu);
  if(b >= r - 1e-12) return floor;
  const disc = (b / v - 0.5) ** 2 + (2 * r) / v;
  if(disc < 0) return floor;
  const beta = (0.5 - b / v) + Math.sqrt(disc);
  if(!(beta > 1 + 1e-9)) return floor;
  // In units of the strike (x = S / K): powers of `beta` (hundreds at low volatility) stay in range at any price level
  const x = S / K;
  const bInf = beta / (beta - 1);
  const b0 = Math.max(1, r / (r - b));
  if(!(bInf > b0 + 1e-12)) return floor;
  const t1 = 0.5 * (Math.sqrt(5) - 1) * T;
  const kFac = 1 / ((bInf - b0) * b0);
  const h2 = Math.min(0, -(b * T + 2 * sv) * kFac);
  const h1 = Math.min(0, -(b * (T - t1) + 2 * sigma * Math.sqrt(T - t1)) * kFac);
  const X2 = b0 + (bInf - b0) * (1 - Math.exp(h2));
  const X1 = Math.max(b0, Math.min(X2, b0 + (bInf - b0) * (1 - Math.exp(h1))));
  if(x >= X2) return floor;

  const lnS = Math.log(x);
  const s1 = sigma * Math.sqrt(t1);
  const lnX2S = Math.log(X2 / x);
  const lnX1S = Math.log(X1 / x);
  const lnX1X2 = Math.log(X1 / X2);

  const phi = (gam, H, lnIS) => {
    const lam = -r + gam * b + 0.5 * gam * (gam - 1) * v;
    const kap = (2 * b) / v + (2 * gam - 1);
    const d = -(Math.log(x / H) + (b + (gam - 0.5) * v) * t1) / s1;
    const d2 = d - (2 * lnIS) / s1;
    const baseLog = lam * t1 + gam * lnS;
    return scaledTerm(baseLog, ncdf(d)) - scaledTerm(baseLog + kap * lnIS, ncdf(d2));
  };
  const psi = (gam, H) => {
    const lam = -r + gam * b + 0.5 * gam * (gam - 1) * v;
    const kap = (2 * b) / v + (2 * gam - 1);
    const mu = b + (gam - 0.5) * v;
    const e1 = (-lnX1S + mu * t1) / s1;
    const e2 = (2 * lnX2S - lnX1S + mu * t1) / s1;
    const e3 = (-lnX1S - mu * t1) / s1;
    const e4 = (2 * lnX2S - lnX1S - mu * t1) / s1;
    const lnSH = Math.log(x / H);
    const f1 = (lnSH + mu * T) / sv;
    const f2 = (2 * lnX2S + lnSH + mu * T) / sv;
    const f3 = (2 * lnX1S + lnSH + mu * T) / sv;
    const f4 = (2 * lnX1X2 + lnSH + mu * T) / sv;
    const baseLog = lam * T + gam * lnS;
    return scaledTerm(baseLog, biv2002(-e1, -f1, false))
         - scaledTerm(baseLog + kap * lnX2S, biv2002(-e2, -f2, false))
         - scaledTerm(baseLog + kap * lnX1S, biv2002(-e3, -f3, true))
         + scaledTerm(baseLog + kap * lnX1X2, biv2002(-e4, -f4, true));
  };

  const a2 = (X2 - 1) * Math.pow(X2, -beta);
  const a1 = (X1 - 1) * Math.pow(X1, -beta);
  const val = a2 * Math.pow(x, beta) - a2 * phi(beta, X2, lnX2S)
    + phi(1, X2, lnX2S) - phi(1, X1, lnX2S)
    - phi(0, X2, lnX2S) + phi(0, X1, lnX2S)
    + a1 * phi(beta, X1, lnX2S) - a1 * psi(beta, X1)
    + psi(1, X1) - psi(1, 1)
    - psi(0, X1) + psi(0, 1);
  return Number.isFinite(val) ? Math.max(floor, K * val) : floor;
}

/** Bjerksund-Stensland (2002) two-boundary closed-form American option price. */
export function bs2002Price(S, K, T, r, q, sigma, kind){
  const intr = intrinsicValue(Math.max(0, S), K, kind);
  if(!(S > 0 && K > 0) || !(T > 0)) return intr;
  if(!(sigma > 0)) return Math.max(intr, bsmEuroPrice(S, K, T, r, q, sigma, kind));
  const b = r - q;
  if(kind === "put") return bs2002Call(K, S, T, r - b, -b, sigma);
  return bs2002Call(S, K, T, r, b, sigma);
}

/** Intrinsic value of a call or put at spot S and strike K. */
export function intrinsicValue(S, K, kind){
  if(!(S >= 0 && K > 0)) return 0;
  return kind === "put" ? Math.max(0, K - S) : Math.max(0, S - K);
}

/** Option price: Bjerksund-Stensland (2002) American when `american`/`americanFloor` is true (default),
    else pure European Black-Scholes-Merton. */
export function bsPrice(S, K, T, r, q, sigma, kind, { americanFloor = true, american = americanFloor } = {}){
  if(american && T > 0 && sigma > 0) return bs2002Price(S, K, T, r, q, sigma, kind);
  return bsmEuroPrice(S, K, T, r, q, sigma, kind);
}

/** Option price and Greeks: analytical BSM Greeks when exact (European, non-dividend calls, zero-rate puts),
    smooth central finite-difference American BS2002 Greeks otherwise.
    theta per calendar day (/365), vega per +1% IV (/100), rho per +1% rate (/100). */
export function bsGreeks(S, K, T, r, q, sigma, kind, { americanFloor = true, american = americanFloor } = {}){
  const intr = intrinsicValue(Math.max(0, S), K, kind);
  if(!(S > 0 && K > 0)){
    return { price: intr, delta: kind === "put" ? (S < K ? -1 : 0) : (S > K ? 1 : 0), gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  if(!(T > 0) || !(sigma > 0)){
    const delta = kind === "put" ? (S < K ? -1 : S === K ? -0.5 : 0) : (S > K ? 1 : S === K ? 0.5 : 0);
    return { price: intr, delta, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  const useEuroGreeks = !american || (kind === "call" && q <= 1e-12) || (kind === "put" && r <= 1e-12 && r >= 0);
  if(useEuroGreeks){
    const sqT = Math.sqrt(T);
    const v = sigma * sqT;
    const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / v;
    const d2 = d1 - v;
    const dfQ = Math.exp(-q * T);
    const dfR = Math.exp(-r * T);
    const nd1 = ncdf(d1), nd2 = ncdf(d2), pdf = npdf(d1);
    const gamma = (dfQ * pdf) / (S * v);
    const vega = (S * dfQ * pdf * sqT) / 100;
    const term = -(S * dfQ * pdf * sigma) / (2 * sqT);
    if(kind === "put"){
      const price = Math.max(0, K * dfR * ncdf(-d2) - S * dfQ * ncdf(-d1));
      const delta = dfQ * (nd1 - 1);
      const theta = (term + r * K * dfR * ncdf(-d2) - q * S * dfQ * ncdf(-d1)) / 365;
      const rho = (-K * T * dfR * ncdf(-d2)) / 100;
      return { price, delta, gamma, theta, vega, rho };
    }
    const price = Math.max(0, S * dfQ * nd1 - K * dfR * nd2);
    const delta = dfQ * nd1;
    const theta = (term - r * K * dfR * nd2 + q * S * dfQ * nd1) / 365;
    const rho = (K * T * dfR * nd2) / 100;
    return { price, delta, gamma, theta, vega, rho };
  }
  const price = bs2002Price(S, K, T, r, q, sigma, kind);
  const dS = S * 5e-4;
  const pUp = bs2002Price(S + dS, K, T, r, q, sigma, kind);
  const pDn = bs2002Price(S - dS, K, T, r, q, sigma, kind);
  const delta = clamp((pUp - pDn) / (2 * dS), kind === "put" ? -1 : 0, kind === "put" ? 0 : 1);
  const gamma = Math.max(0, (pUp - 2 * price + pDn) / (dS * dS));
  const dV = 1e-4;
  const vLo = Math.max(1e-5, sigma - dV);
  const vega = (bs2002Price(S, K, T, r, q, sigma + dV, kind) - bs2002Price(S, K, T, r, q, vLo, kind)) / ((sigma + dV - vLo) * 100);
  const dR = 1e-4;
  const rho = (bs2002Price(S, K, T, r + dR, q, sigma, kind) - bs2002Price(S, K, T, r - dR, q, sigma, kind)) / (2 * dR * 100);
  // The rate of decay at this instant, as the analytical branch gives it (over a whole day it would be overstated near
  // expiry); an American option never gains from time passing
  const dT = Math.min(1e-4, T * 1e-3);
  const theta = Math.min(0, (bs2002Price(S, K, T - dT, r, q, sigma, kind) - bs2002Price(S, K, T + dT, r, q, sigma, kind)) / (2 * dT * 365));
  return { price, delta, gamma, theta, vega, rho };
}

/** Safeguarded Newton-Raphson + bisection implied volatility solver on [IV_LO, IV_HI].
    Uses Bjerksund-Stensland (2002) American pricing by default (pass { american: false } for European).
    Returns null if price is invalid, T <= 0, or outside arbitrage bounds. */
export function impliedVol(price, S, K, T, r, q, kind, { american = true } = {}){
  if(!(price > 0 && S > 0 && K > 0 && T > 1e-6)) return null;
  let minPx, maxPx;
  if(american){
    minPx = intrinsicValue(S, K, kind);
    maxPx = kind === "put" ? K : S;
  } else {
    const dfQ = Math.exp(-q * T), dfR = Math.exp(-r * T);
    minPx = Math.max(0, kind === "put" ? K * dfR - S * dfQ : S * dfQ - K * dfR);
    maxPx = kind === "put" ? K * dfR : S * dfQ;
  }
  // Tolerances follow the price level, so a symbol at a fraction of a cent solves too
  const eps = Math.min(1e-7, S * 1e-9), tol = Math.min(1e-6, S * 1e-8);
  if(price <= minPx + eps || price >= maxPx - eps) return null;
  let lo = IV_LO, hi = IV_HI;
  const opt = { american };
  if(price < bsPrice(S, K, T, r, q, lo, kind, opt) || price > bsPrice(S, K, T, r, q, hi, kind, opt)) return null;
  // Brenner-Subrahmanyam initial guess clamped inside [lo, hi]
  let sigma = clamp(Math.sqrt(2 * Math.PI / T) * (price / S), 0.05, 2.0);
  const dV = 1e-4;
  for(let i = 0; i < 80; i++){
    const px = bsPrice(S, K, T, r, q, sigma, kind, opt);
    const diff = px - price;
    if(Math.abs(diff) < tol) return sigma;
    if(diff < 0) lo = sigma; else hi = sigma;
    if(hi - lo < 1e-9) break;
    // Newton first; plain halving once it has had its chance, so the bracket always closes
    const vegaRaw = i < 30 ? (bsPrice(S, K, T, r, q, sigma + dV, kind, opt) - px) / dV : 0;
    const next = vegaRaw > S * 1e-9 ? sigma - diff / vegaRaw : (lo + hi) / 2;
    sigma = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return (lo + hi) / 2;
}

/* ---------------- Chain parsing & synthetic fallback ---------------- */
function extractDivYield(q){
  if(!q || typeof q !== "object") return 0;
  const ty = fin(q.trailingAnnualDividendYield) ? q.trailingAnnualDividendYield : null;
  if(ty != null && ty > 0 && ty < 0.25) return ty;
  const dy = fin(q.dividendYield) ? q.dividendYield : null;
  if(dy != null && dy > 0){
    const norm = dy > 0.25 ? dy / 100 : dy;
    if(norm > 0 && norm < 0.25) return norm;
  }
  return 0;
}

const QUOTED_SHARE = 0.6;              // a chain is quoted when this part of the contracts that traded in its session have a bid and an ask
const QUOTE_MOVE = 0.04;              // the most a stock moves between its option quotes and its price, as a share of it
const TRADE_DAYS = 7;                  // a last trade older than this many days says nothing about the volatility now
const NEAR_CLOSE_S = 1800;             // without the stock's own bars, only a trade this near its price's time can be placed
const Z_REACH = 0.15;                  // how far past the outermost trade (as a part of the span) the curve is still believed

/** The stock's price that a chain's quotes were made at. Yahoo's option quotes are 15 minutes older than its stock price, and a
    call and a put of one strike have one volatility at one price only: the middle one of the seven strikes nearest `spot`.
    `solve`(price, S, strike, kind) gives a volatility or null. `spot` itself when the quotes do not say. */
function quoteSpot(rows, spot, solve){
  const found = [], both = c => c && c.mid != null && c.ask - c.bid <= 0.35 * c.mid;
  const near = rows.filter(x => both(x.call) && both(x.put) && Math.abs(x.strike / spot - 1) < QUOTE_MOVE)
    .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot)).slice(0, 7);
  for(const { strike, call, put } of near){
    let lo = spot * (1 - QUOTE_MOVE), hi = spot * (1 + QUOTE_MOVE);
    // a call too cheap for S to have a volatility: S is too high; a put too cheap: too low
    const high = S => { const c = solve(call.mid, S, strike, "call"), p = solve(put.mid, S, strike, "put"); return c == null ? true : p == null ? false : p > c; };
    if(high(lo) || !high(hi)) continue;
    for(let n = 0; n < 12; n++){ const S = (lo + hi) / 2; if(high(S)) hi = S; else lo = S; }
    found.push((lo + hi) / 2);
  }
  if(found.length < 3) return spot;
  found.sort((a, b) => a - b);
  return found[found.length >> 1];
}

/** Parse a Yahoo /api/options JSON response into a full Options Lab chain: a price for every contract that can stand beside
    the others (js/optlab-prices.js), its volatility and Greeks. A contract's `src`: "mid" (its live quote), "est" (from the
    chain's volatility curve at the stock's price: a closed market, or a quote that cannot be one), "last" (this session's
    trade, where too few trades make a curve) or "model" (nothing known of it); `ok`: good enough to recommend a trade on.
    `history`: the stock's price at a moment (priceHistory). `refTime` (epoch s): the instant the volatilities are solved at
    (default: the quote's own time), given back as `refTs`. An entry at these prices is worth ~$0 P&L at Now only when Now is
    that same instant: pass the evaluation's nowTs here, or evaluate at the chain's refTs. */
export function parseLabChain(raw, { r = DEFAULT_RATE, defaultIv = DEFAULT_IV, nowMs = Date.now(), keepExpired = false, refTime = null, history = null } = {}){
  const res = raw?.optionChain?.result?.[0];
  if(!res || typeof res !== "object" || !Array.isArray(res.expirationDates)) return null;
  const q = res.quote && typeof res.quote === "object" ? res.quote : {};
  const off = fin(q.gmtOffSetMilliseconds) ? q.gmtOffSetMilliseconds / 1000 : -5 * 3600;
  const spot = pos(q.regularMarketPrice);
  if(spot == null) return null;
  const spotAt = pos(q.regularMarketTime);
  const sessDay = spotAt != null ? dayNo(spotAt, off) : null;
  const allExp = [...new Set(res.expirationDates.filter(e => pos(e) != null))].sort((a, b) => a - b);
  const expiries = keepExpired ? allExp : allExp.filter(e => !expired(e, off, nowMs));
  const o = Array.isArray(res.options) ? res.options[0] : null;
  const expiry = pos(o?.expirationDate);
  const divYield = extractDivYield(q);
  const refTs = pos(refTime) ?? spotAt ?? nowMs / 1000;
  const closeTs = expiry != null ? expiryClose(expiry, off) : null;
  const T = closeTs != null ? Math.max(0, closeTs - refTs) / YEAR_S : 0;
  const mstate = typeof q.marketState === "string" ? q.marketState.toUpperCase() : null;
  const closed = mstate ? mstate !== "REGULAR" : null;

  // Pass 1: parse raw sides
  const byStrike = new Map(), all = [];
  for(const side of ["calls", "puts"]){
    const kind = side === "calls" ? "call" : "put";
    for(const c of Array.isArray(o?.[side]) ? o[side] : []){
      const k = pos(c?.strike);
      if(k == null || (c.contractSize != null && c.contractSize !== "REGULAR")) continue;
      let bid = pos(c.bid), ask = pos(c.ask);
      if(bid != null && ask != null && bid > ask) bid = ask = null;
      const last = pos(c.lastPrice), lastAt = pos(c.lastTradeDate);
      const oi = fin(c.openInterest) && c.openInterest >= 0 ? Math.round(c.openInterest) : null;
      const vol = fin(c.volume) && c.volume >= 0 ? Math.round(c.volume) : null;
      const row = byStrike.get(k) || { strike: k, call: null, put: null };
      if(!row[kind]){
        row[kind] = { strike: k, kind, bid, ask, mid: bid != null && ask != null ? (bid + ask) / 2 : null, last, lastAt,
                      tradedToday: lastAt != null && sessDay != null && dayNo(lastAt, off) >= sessDay, yahooIv: pos(c.impliedVolatility), oi, vol, symbol: c.contractSymbol || "" };
        all.push(row[kind]);
      }
      byStrike.set(k, row);
    }
  }
  const rows = [...byStrike.values()].sort((a, b) => a.strike - b.strike);

  // A closed market's few quotes are left over from other days: they count only while the whole chain still has them
  const traded = all.filter(c => c.tradedToday), quoted = !closed || (traded.length > 0 && traded.filter(c => c.mid != null).length >= QUOTED_SHARE * traded.length);
  for(const c of all){
    if(!quoted || c.mid == null) c.bid = c.ask = c.mid = null;
    if(c.mid == null || !(c.yahooIv >= IV_MIN && c.yahooIv <= IV_HI)) c.yahooIv = null;
  }

  // Pass 2: the chain's volatility curve, from its quotes and, where there are none, from its last trades
  const solveAt = (price, S, k, years, kind) => { const v = years > 1e-6 ? impliedVol(price, S, k, years, r, divYield, kind) : null; return v != null && v >= 0.03 && v <= 4.0 ? v : null; };
  const zAt = (k, S, years) => Math.log(k / S) / Math.sqrt(years);
  // Quotes are held against each other and against the curve at the price they were made at, not at the newer one
  const at = quoted && T > 1e-6 ? quoteSpot(rows, spot, (px, S, k, kind) => solveAt(px, S, k, T, kind)) : spot;
  const zOf = k => zAt(k, at, T);
  const priceAt = (k, iv, kind) => bsPrice(at, k, T, r, divYield, iv, kind);
  const obs = [];
  if(T > 1e-6) for(const c of all){
    let S = at, years = T, px = c.mid, err, aged = 0;
    if(px != null) err = Math.max(0.005, (c.ask - c.bid) / 2);
    else {
      const age = c.last != null && c.lastAt != null && spotAt != null ? spotAt - c.lastAt : null;
      if(age == null || age > TRADE_DAYS * DAY) continue;
      S = history?.(c.lastAt) ?? (Math.abs(age) <= NEAR_CLOSE_S ? spot : null);
      if(S == null) continue;
      const days = Math.max(0, sessDay - dayNo(c.lastAt, off));
      years = (closeTs - c.lastAt) / YEAR_S; px = c.last; err = 0.01 + 0.015 * px;       // a trade is at the bid or the ask
      aged = 0.004 * clamp(age / 3600, 0, 6.5) + 0.03 * days;                              // and the volatility has moved since
    }
    const iv = solveAt(px, S, c.strike, years, c.kind);
    if(iv == null) continue;
    const vega = 100 * bsGreeks(S, c.strike, years, r, divYield, iv, c.kind).vega;
    obs.push({ z: zAt(c.strike, S, years), iv, sd: Math.hypot(err / Math.max(1e-9, vega), 0.01, aged) });
  }
  const curve = fitVolCurve(obs);
  const reach = curve ? Math.max(0.05, Z_REACH * (curve.hi - curve.lo)) : 0;
  const curveIv = k => clamp(curve.at(zOf(k)), 0.03, 4.0);
  if(curve) for(const kind of ["call", "put"]){
    const mine = rows.map(x => x[kind]).filter(Boolean);
    putInOrder(mine.map(c => ({ strike: c.strike, price: priceAt(c.strike, curveIv(c.strike), kind) })), kind, at).forEach((px, i) => { mine[i].curvePx = px; });
  }

  let atmIv = curve ? clamp(curve.atm, 0.03, 4.0) : null;
  if(atmIv == null){                   // too few for a curve: the contracts at the money, their straddle, else defaultIv
    const near = rows.filter(x => x.call && x.put)
      .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.strike - b.strike).slice(0, 3);
    const ivs = near.flatMap(x => [x.call.yahooIv, x.put.yahooIv]).filter(v => v != null), today = c => c.mid ?? (c.tradedToday ? c.last : null);
    if(ivs.length) atmIv = ivs.reduce((a, b) => a + b, 0) / ivs.length;
    else if(T >= 3600 / YEAR_S) for(const x of near){
      const cp = today(x.call), pp = today(x.put), est = cp != null && pp != null ? straddleVol(spot, x.strike, cp + pp, T) : null;
      if(est != null && est >= 0.03 && est <= 4.0){ atmIv = est; break; }
    }
    atmIv = clamp(atmIv ?? defaultIv, 0.03, 4.0);
  }

  // Pass 3: quotes whose middle cannot stand beside the other quotes, the one farthest from the curve first. The curve's
  // price takes its place: within the quote when it lies there, else the quote is refused. Then the curve's prices that
  // cannot stand beside the quotes: the quotes stay, those are not used
  const half = c => Math.max(0.005, (c.ask - c.bid) / 2);
  const quote = c => c.mid != null && !c.refused, offCurve = c => curve ? Math.abs(c.mid - c.curvePx) / half(c) : half(c);
  for(const kind of ["call", "put"]){
    const mine = rows.map(x => x[kind]).filter(Boolean);
    const faulty = (use, may) => {
      const list = mine.filter(use).map(c => ({ strike: c.strike, price: quote(c) ? c.mid : c.curvePx, c }));
      const bad = new Set(chainFaults(list, kind, at, x => quote(x.c) ? half(x.c) : 0));
      return mine.filter(c => may(c) && bad.has(c.strike));
    };
    for(;;){
      const left = faulty(quote, quote);
      if(!left.length) break;
      const worst = left.reduce((b, c) => offCurve(c) > offCurve(b) ? c : b), px = worst.curvePx ?? null;
      if(px != null && !worst.moved && px >= worst.bid && px <= worst.ask){ worst.mid = px; worst.moved = true; }
      else worst.refused = true;
    }
    if(curve && mine.some(quote)) for(;;){
      const left = faulty(c => !c.unfit, c => !quote(c) && !c.unfit);
      if(!left.length) break;
      for(const c of left) c.unfit = true;
    }
  }

  // Pass 4: the price, the volatility that gives it at refTs (so Mid entry yields $0.00 P&L at Now), the Greeks
  for(const c of all){
    let iv = null;
    if(c.mid != null && !c.refused){ c.price = c.mid; c.src = "mid"; iv = solveAt(c.price, spot, c.strike, T, c.kind); }
    else if(curve){ c.price = c.curvePx; c.src = "est"; iv = solveAt(c.price, spot, c.strike, T, c.kind); }
    else if(c.tradedToday && c.last != null && !chainFaults([{ strike: c.strike, price: c.last }], c.kind, spot).length){
      c.price = c.last; c.src = "last"; iv = solveAt(c.price, spot, c.strike, T, c.kind);
    } else { c.price = priceAt(c.strike, atmIv, c.kind); c.src = "model"; }
    if(iv == null) iv = curve ? curveIv(c.strike) : c.yahooIv ?? atmIv;
    if(c.refused){ c.bid = c.ask = c.mid = null; }
    const z = curve ? zOf(c.strike) : 0;
    const own = Math.max(0, c.kind === "call" ? spot - c.strike : c.strike - spot);        // (what exercising it pays now)
    c.ok = !c.unfit && c.price >= own - spot * 1e-6 && (c.src === "mid" || (c.src === "est" && z >= curve.lo - reach && z <= curve.hi + reach));
    const g = bsGreeks(spot, c.strike, T, r, divYield, iv, c.kind);
    Object.assign(c, { iv, curveIv: curve ? curveIv(c.strike) : iv, delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho });
  }

  return {
    symbol: String(res.underlyingSymbol || q.symbol || "").toUpperCase(),
    spot,
    spotAt,
    refTs,
    off,
    closed,
    quoted: quoted && all.some(c => c.mid != null),
    curved: !!curve,
    volAt: curve ? S => clamp(curve.at(zOf(S)), 0.03, 4.0) : () => atmIv,
    sessionDay: sessDay == null ? null : new Date(sessDay * DAY * 1000).toISOString().slice(0, 10),
    divYield,
    rate: r,
    expiries,
    expiry,
    atmIv,
    synthetic: false,
    rows,
  };
}

/** The next moment the stock's own market is open (epoch s): now, during a session. */
export function nextUsOpen(nowTs, off = -5 * 3600){
  const day = dayNo(nowTs, off), sec = nowTs + off - day * DAY;
  for(let d = day; d < day + 12; d++){
    const dow = (d + 4) % 7;
    if(dow === 0 || dow === 6 || isUsMarketHoliday(d * DAY)) continue;
    const open = d * DAY - off + 9.5 * 3600, end = usEarlyCloses(new Date(d * DAY * 1000).getUTCFullYear()).has(d * DAY) ? 13 * 3600 : 16 * 3600;
    if(d > day || sec < 9.5 * 3600) return open;
    if(sec < end) return nowTs;
  }
  return nowTs;
}

/** The Overnight preview of a real chain: every contract again, with the stock at `spot` (its perp's price) at the moment
    `at`, each strike at the volatility it had last. An estimate from end to end: no quote and no trade is left in it. `was`:
    the contract's price at the last close. */
export function overnightChain(ch, spot, at){
  const r = ch.rate ?? DEFAULT_RATE, T = Math.max(0, expiryClose(ch.expiry, ch.off) - at) / YEAR_S, tick = priceDecimals(spot, 4);
  const mid = ch.volAt(spot), price = new Map();
  for(const kind of ["call", "put"]){                         // (at another stock price two of the old volatilities can put far strikes out of order)
    const mine = ch.rows.map(x => x[kind]).filter(Boolean);
    putInOrder(mine.map(c => ({ strike: c.strike, price: bsPrice(spot, c.strike, T, r, ch.divYield, c.curveIv, kind) })), kind, spot).forEach((px, i) => price.set(mine[i], px));
  }
  const re = c => {
    if(!c) return null;
    const g = bsGreeks(spot, c.strike, T, r, ch.divYield, c.curveIv, c.kind), px = price.get(c);
    const iv = Math.abs(px - g.price) < 1e-9 ? c.curveIv : impliedVol(px, spot, c.strike, T, r, ch.divYield, c.kind) ?? c.curveIv;
    return { ...c, bid: null, ask: null, mid: null, src: "est", was: c.price, price: Math.max(+px.toFixed(tick), intrinsicValue(spot, c.strike, c.kind)), iv,
             delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho };
  };
  return { ...ch, spot, spotAt: at, refTs: at, overnight: true, quoted: false, close: { spot: ch.spot, refTs: ch.refTs }, atmIv: mid,
           rows: ch.rows.map(x => ({ strike: x.strike, call: re(x.call), put: re(x.put) })) };
}

/** Auto strike step matching standard exchange conventions; under $2.50, where a 0.50 grid no longer brackets the
    price, a 1-2-5 step of about a twentieth of it. */
export function strikeStepFor(spot){
  if(spot > 0 && spot < 2.5){
    const raw = spot / 20, mag = 10 ** Math.floor(Math.log10(raw)), m = raw / mag;
    return +((m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * mag).toPrecision(1);
  }
  if(spot < 10) return 0.5;
  if(spot < 50) return 1;
  if(spot < 150) return 2.5;
  if(spot < 400) return 5;
  if(spot < 1000) return 10;
  if(spot < 5000) return 25;
  if(spot < 25000) return 100;
  return 500;
}

/** Day number `d`, or the day before it while that is a market holiday. */
const tradingDay = d => { while(isUsMarketHoliday(d * DAY)) d--; return d; };
/** Next N upcoming Friday expiration dates (midnight UTC, seconds); a market holiday's options expire the day before. */
export function upcomingFridays(nowMs = Date.now(), count = 8, off = -5 * 3600){
  const d0 = dayNo(nowMs / 1000, off);
  const out = [];
  for(let d = d0; out.length < count && d < d0 + 400; d++){
    const dow = (d + 4) % 7; // 1970-01-01 was Thursday (4); Friday is 5
    if(dow === 5){
      const e = tradingDay(d) * DAY;
      if(!expired(e, off, nowMs)) out.push(e);
    }
  }
  // Include a couple of further monthly expiries (~60d, ~90d, ~120d)
  const extras = [];
  for(const target of [60, 90, 120]){
    let d = d0 + target;
    while((d + 4) % 7 !== 5) d++;
    const e = tradingDay(d) * DAY;
    if(!out.includes(e) && !extras.includes(e)) extras.push(e);
  }
  return [...out.slice(0, Math.min(count, 6)), ...extras].slice(0, count).sort((a, b) => a - b);
}

/** Generate a realistic theoretical BSM chain for symbols without Yahoo options (crypto, futures, offline). */
export function syntheticChain(symbol, spot, { nowMs = Date.now(), iv = SYNTH_IV, r = DEFAULT_RATE, divYield = 0, off = -5 * 3600, expiry = null, expiries = null } = {}){
  const s = pos(spot) ?? 100;
  const exps = Array.isArray(expiries) && expiries.length ? expiries : upcomingFridays(nowMs, 8, off);
  const exp = expiry != null && exps.includes(expiry) ? expiry : exps[Math.min(2, exps.length - 1)] ?? exps[0];
  const step = strikeStepFor(s);
  const center = Math.round(s / step) * step;
  const half = 17;
  const T = Math.max(1 / 365, (expiryClose(exp, off) - nowMs / 1000) / YEAR_S);
  const baseIv = clamp(iv, 0.05, 3.0);
  const dp = priceDecimals(s, 4), qdp = priceDecimals(s, 2), tick = +(10 ** -qdp).toPrecision(1);
  const rows = [];
  for(let i = -half; i <= half; i++){
    const k = +(center + i * step).toFixed(dp);
    if(k <= 0) continue;
    const skewIv = clamp(baseIv * (1 + 0.12 * (s - k) / s), 0.05, 3.5);
    const cg = bsGreeks(s, k, T, r, divYield, skewIv, "call");
    const pg = bsGreeks(s, k, T, r, divYield, skewIv, "put");
    const spread = Math.max(tick, step * 0.02);
    const mk = (kind, g) => {
      const price = Math.max(tick, +g.price.toFixed(dp));
      const bid = Math.max(tick, +(price - spread / 2).toFixed(qdp));
      const ask = Math.max(bid + tick, +(price + spread / 2).toFixed(qdp));
      return { strike: k, kind, bid, ask, mid: price, last: +price.toFixed(qdp), tradedToday: true,
               yahooIv: null, iv: skewIv, oi: null, vol: null, price, src: "model",
               delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho, symbol: "" };
    };
    rows.push({ strike: k, call: mk("call", cg), put: mk("put", pg) });
  }
  return {
    symbol: String(symbol || "").toUpperCase(),
    spot: s,
    spotAt: Math.round(nowMs / 1000),
    refTs: nowMs / 1000,
    off,
    closed: false,
    sessionDay: new Date(nowMs + off * 1000).toISOString().slice(0, 10),
    divYield,
    expiries: exps,
    expiry: exp,
    atmIv: baseIv,
    synthetic: true,
    rows,
  };
}

/* ---------------- Strategy templates (37 presets across 4 groups) ---------------- */
export const STRATEGY_GROUPS = Object.freeze([
  { id: "bullish", label: "Bullish" },
  { id: "bearish", label: "Bearish" },
  { id: "neutral", label: "Neutral" },
  { id: "volatility", label: "Volatility" },
]);

/** Leg template specs:
    { kind: "call"|"put"|"stock", side: 1|-1, qty: 1, delta?: 0.50 (abs target), offset?: int (steps from ATM), far?: bool } */
export const STRATEGIES = Object.freeze([
  // Bullish (12)
  { id: "long-call", name: "Long Call", group: "bullish", legs: [{ kind: "call", side: 1, qty: 1, delta: 0.50 }] },
  { id: "bull-call-spread", name: "Bull Call Spread", group: "bullish", legs: [{ kind: "call", side: 1, qty: 1, delta: 0.50 }, { kind: "call", side: -1, qty: 1, delta: 0.30 }] },
  { id: "bull-put-spread", name: "Bull Put Spread", group: "bullish", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.30 }, { kind: "put", side: 1, qty: 1, delta: 0.15 }] },
  { id: "covered-call", name: "Covered Call", group: "bullish", legs: [{ kind: "stock", side: 1, qty: 100 }, { kind: "call", side: -1, qty: 1, delta: 0.30 }] },
  { id: "cash-secured-put", name: "Cash-Secured Put", group: "bullish", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.30 }] },
  { id: "pmcc", name: "Poor Man's Covered Call", group: "bullish", multiExpiry: true, legs: [{ kind: "call", side: 1, qty: 1, delta: 0.78, far: true }, { kind: "call", side: -1, qty: 1, delta: 0.30 }] },
  { id: "bull-call-ladder", name: "Bull Call Ladder", group: "bullish", legs: [{ kind: "call", side: 1, qty: 1, offset: 0 }, { kind: "call", side: -1, qty: 1, offset: 1 }, { kind: "call", side: -1, qty: 1, offset: 3 }] },
  { id: "call-ratio-backspread", name: "Call Ratio Backspread", group: "bullish", legs: [{ kind: "call", side: -1, qty: 1, offset: 0 }, { kind: "call", side: 1, qty: 2, offset: 2 }] },
  { id: "synthetic-long", name: "Synthetic Long", group: "bullish", legs: [{ kind: "call", side: 1, qty: 1, offset: 0 }, { kind: "put", side: -1, qty: 1, offset: 0 }] },
  { id: "collar", name: "Collar", group: "bullish", legs: [{ kind: "stock", side: 1, qty: 100 }, { kind: "put", side: 1, qty: 1, delta: 0.25 }, { kind: "call", side: -1, qty: 1, delta: 0.25 }] },
  { id: "risk-reversal", name: "Bullish Risk Reversal", group: "bullish", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.25 }, { kind: "call", side: 1, qty: 1, delta: 0.25 }] },
  { id: "jade-lizard", name: "Jade Lizard", group: "bullish", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.25 }, { kind: "call", side: -1, qty: 1, delta: 0.30 }, { kind: "call", side: 1, qty: 1, delta: 0.15 }] },
  // Bearish (9)
  { id: "long-put", name: "Long Put", group: "bearish", legs: [{ kind: "put", side: 1, qty: 1, delta: 0.50 }] },
  { id: "bear-put-spread", name: "Bear Put Spread", group: "bearish", legs: [{ kind: "put", side: 1, qty: 1, delta: 0.50 }, { kind: "put", side: -1, qty: 1, delta: 0.30 }] },
  { id: "bear-call-spread", name: "Bear Call Spread", group: "bearish", legs: [{ kind: "call", side: -1, qty: 1, delta: 0.30 }, { kind: "call", side: 1, qty: 1, delta: 0.15 }] },
  { id: "protective-put", name: "Protective Put", group: "bearish", legs: [{ kind: "stock", side: 1, qty: 100 }, { kind: "put", side: 1, qty: 1, delta: 0.30 }] },
  { id: "covered-put", name: "Covered Put", group: "bearish", legs: [{ kind: "stock", side: -1, qty: 100 }, { kind: "put", side: -1, qty: 1, delta: 0.30 }] },
  { id: "pmcp", name: "Poor Man's Covered Put", group: "bearish", multiExpiry: true, legs: [{ kind: "put", side: 1, qty: 1, delta: 0.78, far: true }, { kind: "put", side: -1, qty: 1, delta: 0.30 }] },
  { id: "put-ratio-backspread", name: "Put Ratio Backspread", group: "bearish", legs: [{ kind: "put", side: -1, qty: 1, offset: 0 }, { kind: "put", side: 1, qty: 2, offset: -2 }] },
  { id: "synthetic-short", name: "Synthetic Short", group: "bearish", legs: [{ kind: "put", side: 1, qty: 1, offset: 0 }, { kind: "call", side: -1, qty: 1, offset: 0 }] },
  { id: "naked-call", name: "Short Call", group: "bearish", legs: [{ kind: "call", side: -1, qty: 1, delta: 0.30 }] },
  // Neutral (10)
  { id: "iron-condor", name: "Iron Condor", group: "neutral", legs: [{ kind: "put", side: 1, qty: 1, delta: 0.12 }, { kind: "put", side: -1, qty: 1, delta: 0.25 }, { kind: "call", side: -1, qty: 1, delta: 0.25 }, { kind: "call", side: 1, qty: 1, delta: 0.12 }] },
  { id: "iron-butterfly", name: "Iron Butterfly", group: "neutral", legs: [{ kind: "put", side: 1, qty: 1, offset: -2 }, { kind: "put", side: -1, qty: 1, offset: 0 }, { kind: "call", side: -1, qty: 1, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 2 }] },
  { id: "short-straddle", name: "Short Straddle", group: "neutral", legs: [{ kind: "put", side: -1, qty: 1, offset: 0 }, { kind: "call", side: -1, qty: 1, offset: 0 }] },
  { id: "short-strangle", name: "Short Strangle", group: "neutral", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.20 }, { kind: "call", side: -1, qty: 1, delta: 0.20 }] },
  { id: "long-call-butterfly", name: "Call Butterfly", group: "neutral", legs: [{ kind: "call", side: 1, qty: 1, offset: -2 }, { kind: "call", side: -1, qty: 2, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 2 }] },
  { id: "long-put-butterfly", name: "Put Butterfly", group: "neutral", legs: [{ kind: "put", side: 1, qty: 1, offset: -2 }, { kind: "put", side: -1, qty: 2, offset: 0 }, { kind: "put", side: 1, qty: 1, offset: 2 }] },
  { id: "broken-wing-put-fly", name: "Broken-Wing Put Butterfly", group: "neutral", legs: [{ kind: "put", side: 1, qty: 1, offset: -4 }, { kind: "put", side: -1, qty: 2, offset: -1 }, { kind: "put", side: 1, qty: 1, offset: 0 }] },
  { id: "call-calendar", name: "Call Calendar Spread", group: "neutral", multiExpiry: true, legs: [{ kind: "call", side: -1, qty: 1, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 0, far: true }] },
  { id: "put-calendar", name: "Put Calendar Spread", group: "neutral", multiExpiry: true, legs: [{ kind: "put", side: -1, qty: 1, offset: 0 }, { kind: "put", side: 1, qty: 1, offset: 0, far: true }] },
  { id: "double-calendar", name: "Double Calendar Spread", group: "neutral", multiExpiry: true, legs: [{ kind: "put", side: -1, qty: 1, offset: -1 }, { kind: "put", side: 1, qty: 1, offset: -1, far: true }, { kind: "call", side: -1, qty: 1, offset: 1 }, { kind: "call", side: 1, qty: 1, offset: 1, far: true }] },
  // Volatility (6)
  { id: "long-straddle", name: "Long Straddle", group: "volatility", legs: [{ kind: "put", side: 1, qty: 1, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 0 }] },
  { id: "long-strangle", name: "Long Strangle", group: "volatility", legs: [{ kind: "put", side: 1, qty: 1, delta: 0.25 }, { kind: "call", side: 1, qty: 1, delta: 0.25 }] },
  { id: "reverse-iron-condor", name: "Reverse Iron Condor", group: "volatility", legs: [{ kind: "put", side: -1, qty: 1, delta: 0.12 }, { kind: "put", side: 1, qty: 1, delta: 0.25 }, { kind: "call", side: 1, qty: 1, delta: 0.25 }, { kind: "call", side: -1, qty: 1, delta: 0.12 }] },
  { id: "reverse-iron-butterfly", name: "Reverse Iron Butterfly", group: "volatility", legs: [{ kind: "put", side: -1, qty: 1, offset: -2 }, { kind: "put", side: 1, qty: 1, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 0 }, { kind: "call", side: -1, qty: 1, offset: 2 }] },
  { id: "strip", name: "Strip", group: "volatility", legs: [{ kind: "put", side: 1, qty: 2, offset: 0 }, { kind: "call", side: 1, qty: 1, offset: 0 }] },
  { id: "strap", name: "Strap", group: "volatility", legs: [{ kind: "call", side: 1, qty: 2, offset: 0 }, { kind: "put", side: 1, qty: 1, offset: 0 }] },
]);

export const strategyById = id => STRATEGIES.find(s => s.id === id) || null;

/** Entry price for a contract under fillMode: "mid" | "natural" | "last". */
export function legEntryPrice(contract, side, fillMode = "mid"){
  if(!contract) return 0;
  const dp = priceDecimals(contract.strike, 4);
  if(fillMode === "natural"){
    const px = side > 0 ? contract.ask : contract.bid;
    return +(px ?? contract.mid ?? contract.price ?? 0).toFixed(dp);
  }
  if(fillMode === "last"){
    return +((contract.src === "est" ? null : contract.last) ?? contract.mid ?? contract.price ?? 0).toFixed(dp);      // (an estimate stands beside no trade)
  }
  return +(contract.mid ?? contract.price ?? contract.last ?? 0).toFixed(dp);
}

function atmIndex(rows, spot){
  let best = 0, dist = Infinity;
  for(let i = 0; i < rows.length; i++){
    const d = Math.abs(rows[i].strike - spot);
    if(d < dist){ dist = d; best = i; }
  }
  return best;
}

/** Where a leg spec sits on the strike axis among its template's legs, low to high: legs of the same rank share one
    strike (a straddle, a calendar), a higher rank is a strictly higher strike. */
const strikeRank = s => fin(s.delta) ? (s.kind === "put" ? s.delta - 0.5 : 0.5 - s.delta) : (s.offset || 0);

/** The listed strikes nearest a template's option specs ({ delta } or { offset } from the money) that keep the
    template's own order: Map(rank -> strike), or null when the chains cannot satisfy it. */
function pickStrikes(specs, primary, far, spot){
  if(specs.some(s => !(s.far ? far : primary)?.rows?.length)) return null;
  const ranks = [...new Set(specs.map(strikeRank))].sort((a, b) => a - b);
  const rows = primary.rows, ai = rows.length ? atmIndex(rows, spot) : 0;
  let prev = null;                                // the rank before: [{ strike, cost (so far), path }], strikes rising
  for(const rank of ranks){
    const legs = specs.filter(s => strikeRank(s) === rank).map(spec => ({ spec, rows: (spec.far ? far : primary).rows }));
    const next = [];
    let j = 0, low = null;                        // the cheapest way to a strike under the current one
    for(const { strike } of legs[0].rows){
      while(prev && j < prev.length && prev[j].strike < strike){ if(!low || prev[j].cost < low.cost) low = prev[j]; j++; }
      if(prev && !low) continue;
      let cost = low ? low.cost : 0;
      for(const { spec, rows: list } of legs){
        const c = contractAt({ rows: list }, strike, spec.kind);
        cost += !c ? Infinity
          : fin(spec.delta) ? Math.abs(Math.abs(c.delta ?? 0.5) - spec.delta)
          : Math.abs(strike - rows[clamp(ai + (spec.offset || 0), 0, rows.length - 1)].strike);
      }
      if(cost < Infinity) next.push({ strike, cost, path: [...(low ? low.path : []), strike] });
    }
    if(!next.length) return null;
    prev = next;
  }
  const best = prev.reduce((b, c) => c.cost < b.cost ? c : b);
  return new Map(ranks.map((rank, i) => [rank, best.path[i]]));
}

let legSeq = 0;
export const newLegId = () => "l" + (++legSeq).toString(36) + Math.random().toString(36).slice(2, 5);
export const newStrategyId = () => "st-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Build a concrete strategy from a template id and loaded chains map (expiry -> chain). Null when the chains
    cannot make it: too few strikes for the template's order, or a multi-expiry one without a later expiration. */
export function buildTemplate(templateId, chainsByExpiry, { primaryExpiry = null, farExpiry = null, fillMode = "mid", spot = null, rate = DEFAULT_RATE, divYield = null } = {}){
  const tpl = strategyById(templateId) || STRATEGIES[0];
  const entries = chainsByExpiry instanceof Map ? [...chainsByExpiry.entries()] : Object.entries(chainsByExpiry || {}).map(([k, v]) => [+k, v]);
  entries.sort((a, b) => a[0] - b[0]);
  if(!entries.length) return null;
  const pExp = primaryExpiry != null && entries.some(e => e[0] === primaryExpiry) ? primaryExpiry : entries[0][0];
  const primary = entries.find(e => e[0] === pExp)[1];
  const later = entries.filter(e => e[0] > pExp);
  const fExp = farExpiry != null && later.some(e => e[0] === farExpiry) ? farExpiry : later[0]?.[0] ?? pExp;
  if(tpl.multiExpiry && !(fExp > pExp)) return null;
  const far = entries.find(e => e[0] === fExp)[1];
  const S = pos(spot) ?? primary.spot;
  const strikes = pickStrikes(tpl.legs.filter(s => s.kind !== "stock"), primary, far, S);
  if(!strikes) return null;

  const legs = tpl.legs.map(spec => {
    if(spec.kind === "stock"){
      return { id: newLegId(), kind: "stock", side: spec.side, qty: spec.qty, strike: null, expiry: null, price: +S.toFixed(priceDecimals(S)), iv: 0, ivOffset: 0, enabled: true };
    }
    const ch = spec.far ? far : primary;
    const c = contractAt(ch, strikes.get(strikeRank(spec)), spec.kind);
    return {
      id: newLegId(),
      kind: spec.kind,
      side: spec.side,
      qty: spec.qty,
      strike: strikes.get(strikeRank(spec)),
      expiry: spec.far ? fExp : pExp,
      price: legEntryPrice(c, spec.side, fillMode),
      iv: c.iv ?? ch.atmIv ?? DEFAULT_IV,
      ivOffset: 0,
      enabled: true,
    };
  });

  return {
    id: newStrategyId(),
    symbol: primary.symbol,
    name: tpl.name,
    templateId: tpl.id,
    legs,
    fillMode,
    commission: 0,
    rate,
    divYield: divYield != null ? divYield : (primary.divYield ?? 0),
    showOnChart: false,
  };
}

/** Find a contract in a chain by strike and kind. */
export function contractAt(chain, strike, kind){
  if(!chain?.rows || kind === "stock") return null;
  const near = Math.min(1e-6, strike * 1e-6);
  const row = chain.rows.find(r => Math.abs(r.strike - strike) <= near);
  return row ? row[kind] : null;
}

/* ---------------- Multi-leg valuation, risk, POP, EV ---------------- */
/* A leg that has expired carries `settled`: the stock's close on its last day. It is worth what exercising it paid then,
   whatever the stock does later. */
const isSettled = l => fin(l.settled);
/** `legs` (enabled ones) after their expirations: shares that an expired option in the money took away or closed (a covered
    call or put assigned, a protective put exercised) are settled at that day's close too, as legs of their own; with the
    option's exercise value that comes to its strike. The other shares go on with the stock. */
export function afterExpiry(legs){
  if(!legs.some(isSettled) || !legs.some(l => l.kind === "stock")) return legs;
  const moved = new Map();                                  // expiration -> shares its options brought (+) or took (-)
  for(const l of legs) if(l.kind !== "stock" && isSettled(l) && intrinsicValue(l.settled, l.strike, l.kind) > 0){
    const m = moved.get(l.expiry) || { at: l.settled, n: 0 };
    m.n += (l.kind === "call" ? 1 : -1) * (l.side < 0 ? -1 : 1) * l.qty * 100;
    moved.set(l.expiry, m);
  }
  let out = legs;
  for(const [, { at, n }] of [...moved].sort((a, b) => a[0] - b[0])){
    let left = Math.abs(n);
    out = out.flatMap(l => {
      if(l.kind !== "stock" || isSettled(l) || !(left > 0) || (l.side < 0) !== (n > 0)) return [l];
      const gone = Math.min(left, l.qty);
      left -= gone;
      return [{ ...l, qty: gone, settled: at }, ...(l.qty > gone ? [{ ...l, qty: l.qty - gone }] : [])];
    });
  }
  return out;
}
/** Shares of the trade that are still held or short. */
export const sharesOpen = legs => afterExpiry((legs || []).filter(l => l.enabled !== false)).some(l => l.kind === "stock" && !isSettled(l));
/** Earliest expiry among enabled option legs that are still alive (or null without one). */
export function horizonOf(legs){
  let min = null;
  for(const l of legs || []){
    if(l.enabled === false || l.kind === "stock" || isSettled(l) || !pos(l.expiry)) continue;
    if(min == null || l.expiry < min) min = l.expiry;
  }
  return min;
}

/** Evaluate a single leg at spot S and time evalTs (epoch s). Pass priceOnly: true to skip Greeks. */
export function evalLeg(leg, S, evalTs, { r = DEFAULT_RATE, q = 0, ivShift = 0, commission = 0, off = -5 * 3600, priceOnly = false } = {}){
  const qty = pos(leg?.qty) ?? 1;
  const side = leg?.side < 0 ? -1 : 1;
  const entry = fin(leg?.price) ? leg.price : 0;
  if(leg.kind === "stock"){
    const mult = side * qty;
    const value = mult * (isSettled(leg) ? leg.settled : S);
    const cost = mult * entry;
    return { value, cost, pnl: value - cost, delta: priceOnly || isSettled(leg) ? 0 : mult, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  const mult = side * qty * 100;
  const comm = (fin(commission) ? Math.max(0, commission) : 0) * qty;
  const T = Math.max(0, expiryClose(leg.expiry, off) - evalTs) / YEAR_S;
  const baseIv = pos(leg.iv) ?? DEFAULT_IV;
  const sigma = clamp(baseIv * (1 + ivShift) + (fin(leg.ivOffset) ? leg.ivOffset : 0), IV_LO, IV_HI);
  const cost = mult * entry;
  if(isSettled(leg)){
    const value = mult * intrinsicValue(leg.settled, leg.strike, leg.kind);
    return { value, cost, pnl: value - cost - comm, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  if(priceOnly){
    const value = mult * bsPrice(S, leg.strike, T, r, q, sigma, leg.kind);
    return { value, cost, pnl: value - cost - comm, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  const g = bsGreeks(S, leg.strike, T, r, q, sigma, leg.kind);
  const value = mult * g.price;
  return {
    value,
    cost,
    pnl: value - cost - comm,
    delta: mult * g.delta,
    gamma: mult * g.gamma,
    theta: mult * g.theta,
    vega: mult * g.vega,
    rho: mult * g.rho,
  };
}

/** Sum value, cost, P&L, and net Greeks across all enabled legs of a strategy. */
export function evalStrategy(strategy, S, evalTs, opts = {}){
  const out = { value: 0, cost: 0, pnl: 0, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
  const comm = opts.commission ?? strategy?.commission ?? 0;
  const r = opts.r ?? strategy?.rate ?? DEFAULT_RATE;
  const q = opts.q ?? strategy?.divYield ?? 0;
  const ivShift = opts.ivShift ?? 0;
  const off = opts.off ?? -5 * 3600;
  const priceOnly = !!opts.priceOnly;
  for(const l of afterExpiry((strategy?.legs || []).filter(x => x.enabled !== false))){
    const e = evalLeg(l, S, evalTs, { r, q, ivShift, commission: comm, off, priceOnly });
    out.value += e.value;
    out.cost += e.cost;
    out.pnl += e.pnl;
    if(!priceOnly){
      out.delta += e.delta;
      out.gamma += e.gamma;
      out.theta += e.theta;
      out.vega += e.vega;
      out.rho += e.rho;
    }
  }
  return out;
}

/** Reg-T margin ($) of the enabled legs at `spot`. Shares cover short options first; then a long option of the same
    kind that expires no sooner turns a short into a spread, which needs the strike width it can lose at most. The
    calls and the puts cannot both lose: the greater side's requirement counts, plus the premium of the other
    side's uncovered shorts. Stock: half its value. */
export function regTMargin(legs, spot){
  const on = (legs || []).filter(l => l.enabled !== false);
  const shares = side => on.reduce((s, l) => s + (l.kind === "stock" && (l.side < 0) === (side < 0) ? l.qty : 0), 0);
  const sideOf = kind => {
    let covered = Math.floor(shares(kind === "call" ? 1 : -1) / 100), need = 0, premium = 0;
    const longs = on.filter(l => l.kind === kind && !(l.side < 0)).map(l => ({ strike: l.strike, expiry: l.expiry, left: l.qty }));
    const lossWidth = (s, g) => Math.max(0, kind === "call" ? g.strike - s.strike : s.strike - g.strike);
    for(const s of on.filter(l => l.kind === kind && l.side < 0)){
      const px = fin(s.price) ? s.price : 0;
      const otm = Math.max(0, kind === "call" ? s.strike - spot : spot - s.strike);
      const naked = Math.max(0.20 * spot - otm, 0.10 * (kind === "put" ? s.strike : spot)) + px;
      let qty = s.qty;
      const c = Math.min(covered, qty);
      covered -= c; qty -= c;
      for(const g of longs.filter(g => g.expiry >= s.expiry).sort((a, b) => lossWidth(s, a) - lossWidth(s, b))){
        const n = Math.min(g.left, qty);
        if(!(n > 0) || lossWidth(s, g) >= naked) continue;
        g.left -= n; qty -= n;
        need += lossWidth(s, g) * 100 * n;
      }
      need += naked * 100 * qty;
      premium += px * 100 * qty;
    }
    return { need, premium };
  };
  const call = sideOf("call"), put = sideOf("put");
  const options = call.need >= put.need ? call.need + put.premium : put.need + call.premium;
  return options + (shares(1) + shares(-1)) * spot * 0.5;
}

/** Estimate capital/collateral required: a defined risk is |maxLoss|, an undefined one the Reg-T margin (regTMargin),
    and so is a strategy held on margin (`strategy.margin`: a short put that is not cash-secured). */
export function estimateCollateral(strategy, spot, maxLoss, netCost = 0){
  const legs = afterExpiry((strategy?.legs || []).filter(l => l.enabled !== false)).filter(l => !isSettled(l));
  const hasStock = legs.some(l => l.kind === "stock");
  const unit = moneyUnit(spot);
  if(fin(maxLoss) && maxLoss < 0 && strategy?.margin !== true){
    const risk = Math.abs(maxLoss);
    if(hasStock) return Math.max(risk, Math.abs(netCost), 100 * unit);
    return Math.max(risk, unit);
  }
  if(fin(maxLoss) && maxLoss >= 0){
    return Math.max(Math.abs(netCost), 100 * unit);
  }
  return Math.max(regTMargin(legs, spot), Math.abs(netCost), 100 * unit);
}

/** Log-normal CDF: P(S_T <= x) given spot S0, horizon T (years), rate r, div q, volatility sigma. */
export function logNormalCdf(x, S0, T, r, q, sigma){
  if(x <= 0) return 0;
  if(!(S0 > 0 && T > 0 && sigma > 0)) return x >= S0 ? 1 : 0;
  const mu = Math.log(S0) + (r - q - 0.5 * sigma * sigma) * T;
  const s = sigma * Math.sqrt(T);
  return ncdf((Math.log(x) - mu) / s);
}

/** Log-normal PDF (density w.r.t. price S). */
export function logNormalPdf(x, S0, T, r, q, sigma){
  if(!(x > 0 && S0 > 0 && T > 0 && sigma > 0)) return 0;
  const mu = Math.log(S0) + (r - q - 0.5 * sigma * sigma) * T;
  const s = sigma * Math.sqrt(T);
  const z = (Math.log(x) - mu) / s;
  return npdf(z) / (x * s);
}

/** Comprehensive strategy summary: cost, commissions, maxProfit, maxLoss, breakevens, POP, EV,
    collateral, and live Greeks snapshot at (spot, evalTs). `chanceIv`: the volatility of the expiration itself (its chain's
    atmIv), which POP and EV are worked out from, so that two trades of one expiration never disagree about where the stock
    may end; without it (no chain) the legs' average stands in. */
export function strategySummary(strategy, { spot, chanceIv = null, evalTs = null, nowTs = null, ivShift = 0, r = null, q = null, off = -5 * 3600 } = {}){
  const S = pos(spot) ?? 100;
  const legs = afterExpiry((strategy?.legs || []).filter(l => l.enabled !== false));
  const rate = r ?? strategy?.rate ?? DEFAULT_RATE;
  const div = q ?? strategy?.divYield ?? 0;
  const comm = strategy?.commission ?? 0;
  const refNow = nowTs ?? evalTs ?? Math.floor(Date.now() / 1000);
  const evTs = evalTs ?? refNow;

  let netCost = 0, commissions = 0;
  const optLegs = legs.filter(l => l.kind !== "stock" && !isSettled(l));
  for(const l of legs){
    const mult = (l.side < 0 ? -1 : 1) * l.qty * (l.kind === "stock" ? 1 : 100);
    netCost += mult * (fin(l.price) ? l.price : 0);
    if(l.kind !== "stock") commissions += Math.max(0, comm) * l.qty;
  }

  const horizonExpiry = horizonOf(legs);
  const horizonTs = horizonExpiry != null ? expiryClose(horizonExpiry, off) : refNow + 30 * DAY;
  const T = Math.max(0, horizonTs - refNow) / YEAR_S;
  const avgIv = optLegs.length
    ? clamp(optLegs.reduce((s, l) => s + (pos(l.iv) ?? DEFAULT_IV) * (1 + ivShift) + (fin(l.ivOffset) ? l.ivOffset : 0), 0) / optLegs.length, IV_LO, IV_HI)
    : DEFAULT_IV;
  const oddsIv = pos(chanceIv) ? clamp(chanceIv * (1 + ivShift), IV_LO, IV_HI) : avgIv;
  const impliedMove = T > 0 ? S * avgIv * Math.sqrt(T) : 0;

  // Dense price grid covering near 0, all strikes ± tiny offsets, and far upside
  const strikes = optLegs.map(l => l.strike).filter(k => k > 0);
  const maxK = strikes.length ? Math.max(...strikes, S) : S;
  const hiEdge = Math.max(5 * S, 3 * maxK);
  const loEdge = Math.min(1e-4, S * 1e-4), tick = Math.min(0.01, S * 1e-3);
  const pts = new Set([loEdge, 0.01 * S, 0.05 * S, 0.1 * S, S, hiEdge]);
  for(const k of strikes){
    pts.add(Math.max(loEdge, k - tick));
    pts.add(k);
    pts.add(k + tick);
  }
  const N_GRID = 300;
  for(let i = 1; i < N_GRID; i++){
    const frac = i / N_GRID;
    // Denser around S (0..2.5*S), sparser out to hiEdge
    const p = frac < 0.8 ? (frac / 0.8) * (2.5 * S) : (2.5 * S) + ((frac - 0.8) / 0.2) * (hiEdge - 2.5 * S);
    if(p > loEdge) pts.add(p);
  }
  const grid = [...pts].sort((a, b) => a - b);
  const pnlAt = p => evalStrategy(strategy, p, horizonTs, { r: rate, q: div, ivShift, commission: comm, off, priceOnly: true }).pnl;

  const vals = grid.map(pnlAt);
  let maxProfit = -Infinity, maxLoss = Infinity;
  for(const v of vals){
    if(v > maxProfit) maxProfit = v;
    if(v < maxLoss) maxLoss = v;
  }

  // Asymptotic slope as S -> infinity (stock + calls dominate)
  const slopeInf = legs.reduce((s, l) => s + (isSettled(l) ? 0 : l.kind === "stock" ? l.side * l.qty : l.kind === "call" ? l.side * l.qty * 100 : 0), 0);
  if(slopeInf > 1e-9) maxProfit = Infinity;
  if(slopeInf < -1e-9) maxLoss = -Infinity;

  // Find all breakevens: sign changes by 40-step bisection, and the edges of a stretch where the P&L is flat at
  // zero (one edge when it runs on to the end of the prices, none when nothing is ever made or lost)
  const breakevens = [];
  const zTol = zeroPnl(S), flat = v => Math.abs(v) <= zTol, bePrec = priceDecimals(S, 4);
  const addBe = p => {
    if(!breakevens.length || Math.abs(breakevens[breakevens.length - 1] - p) > 2 * tick) breakevens.push(+p.toFixed(bePrec));
  };
  const crossing = (lo, hi, yLo) => {
    for(let j = 0; j < 40; j++){
      const mid = (lo + hi) / 2, fm = pnlAt(mid);
      if(flat(fm)) return mid;
      if((yLo < 0) === (fm < 0)) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  for(let i = 0; i < grid.length; i++){
    if(flat(vals[i])){
      let j = i;
      while(j + 1 < grid.length && flat(vals[j + 1])) j++;
      if(i > 0) addBe(grid[i]);
      if(j < grid.length - 1) addBe(grid[j]);
      i = j;
    } else if(i > 0 && !flat(vals[i - 1]) && (vals[i - 1] < 0) !== (vals[i] < 0)){
      addBe(crossing(grid[i - 1], grid[i], vals[i - 1]));
    }
  }
  // Check if a far-right breakeven exists above hiEdge when asymptotic slope pushes opposite
  const yEnd = vals[vals.length - 1];
  if(!flat(yEnd) && ((slopeInf > 0 && yEnd < 0) || (slopeInf < 0 && yEnd > 0))){
    let hi = hiEdge;
    for(let k = 0; k < 20; k++){
      hi *= 2;
      const y = pnlAt(hi);
      if((yEnd < 0 && y > 0) || (yEnd > 0 && y < 0)) break;
    }
    breakevens.push(+crossing(hiEdge, hi, yEnd).toFixed(bePrec));
  }

  // Exact Chance of Profit (POP) over log-normal intervals between breakevens
  let pop = null;
  if(legs.length){
    if(T <= 1e-6){
      pop = pnlAt(S) > zTol ? 1 : 0;
    } else {
      const cuts = [0, ...breakevens.filter(b => b > 0), Infinity];
      let prob = 0;
      for(let i = 0; i < cuts.length - 1; i++){
        const a = cuts[i], b = cuts[i + 1];
        const test = b === Infinity ? Math.max(a * 1.25, a + 10) : (a + b) / 2;
        if(pnlAt(test) > zTol){
          const ca = a <= 0 ? 0 : logNormalCdf(a, S, T, rate, div, oddsIv);
          const cb = b === Infinity ? 1 : logNormalCdf(b, S, T, rate, div, oddsIv);
          prob += Math.max(0, cb - ca);
        }
      }
      pop = clamp(prob, 0, 1);
    }
  }

  // 81-point log-normal quadrature for Expected Value (EV)
  let ev = null;
  if(legs.length){
    if(T <= 1e-6) ev = pnlAt(S);
    else {
      const zMin = -4.5, zMax = 4.5, steps = 80, dz = (zMax - zMin) / steps;
      const mu = Math.log(S) + (rate - div - 0.5 * oddsIv * oddsIv) * T;
      const sd = oddsIv * Math.sqrt(T);
      let num = 0, den = 0;
      for(let i = 0; i <= steps; i++){
        const z = zMin + i * dz;
        const w = (i === 0 || i === steps) ? 0.5 : (i % 2 === 1 ? 4 / 3 : 2 / 3);
        const pdf = npdf(z);
        const p = Math.exp(mu + z * sd);
        num += w * pdf * pnlAt(p);
        den += w * pdf;
      }
      ev = den > 0 ? num / den : null;
    }
  }

  const collateral = estimateCollateral(strategy, S, maxLoss, netCost);
  const nowEval = evalStrategy(strategy, S, evTs, { r: rate, q: div, ivShift, commission: comm, off });
  const costBase = Math.max(moneyUnit(S), Math.abs(netCost));

  return {
    netCost,
    commissions,
    horizonExpiry,
    horizonTs,
    T,
    avgIv,
    oddsIv,
    impliedMove,
    maxProfit: legs.length ? maxProfit : 0,
    maxLoss: legs.length ? maxLoss : 0,
    breakevens,
    pop,
    ev,
    collateral,
    now: {
      ...nowEval,
      roiRisk: collateral > 0 ? (nowEval.pnl / collateral) * 100 : 0,
      roiCost: (nowEval.pnl / costBase) * 100,
    },
  };
}

/* ---------------- Axes, heatmap matrix, payoff curves ---------------- */
/** Smart default price range percentage (+/- from spot). */
export function autoRangePct(strategy, spot, summary = null){
  const S = pos(spot) ?? 100;
  const movePct = summary?.impliedMove ? (summary.impliedMove / S) * 2.2 : 0.14;
  let maxStrikeDist = 0;
  for(const l of strategy?.legs || []){
    if(l.enabled === false || l.kind === "stock" || isSettled(l) || !pos(l.strike)) continue;
    maxStrikeDist = Math.max(maxStrikeDist, Math.abs(l.strike - S) / S + 0.08);
  }
  return clamp(Math.max(0.12, movePct, maxStrikeDist), 0.06, 0.60);
}

/** Descending array of nice price rows centered around spot. */
export function buildPriceAxis(spot, rangePct = 0.15, rows = 25){
  const S = pos(spot) ?? 100;
  const r = clamp(rangePct, 0.03, 0.80);
  const lo = S * (1 - r), hi = S * (1 + r);
  const n = Math.max(5, rows | 0);
  const out = [];
  for(let i = 0; i < n; i++){
    const frac = i / (n - 1);
    const p = hi - frac * (hi - lo);
    out.push(+p.toFixed(S >= 10 ? 2 : priceDecimals(S, 3)));
  }
  return out;
}

/** Extract underlying equity ticker from a stock perpetual symbol (e.g. SNDKUSDC.P -> SNDK), else null. */
export function baseEquitySymbol(sym){
  const m = String(sym || "").trim().toUpperCase().match(/^([A-Z0-9.\-]{1,12}?)(?:USDC|USDT|USDH|USDE|USD)\.P$/);
  return m && m[1] ? m[1] : null;
}

/** Days to expiry by the exchange's calendar, as Flow counts them: tomorrow's is 1 at any hour of today, after the
    close too. */
export const expiryDte = (expiry, off = -5 * 3600, nowMs = Date.now()) => Math.max(0, daysTo(expiry, off, nowMs));

/** Group midnight-UTC expiration timestamps by calendar month for the OptionStrat calendar bar.
    Shows 'YY on January or any year different from the current year. */
export function groupExpiriesByMonth(expiries, off = -5 * 3600, nowMs = Date.now()){
  const curYear = new Date(nowMs + off * 1000).getUTCFullYear();
  const sorted = [...new Set((expiries || []).filter(e => pos(e) != null))].sort((a, b) => a - b);
  const groups = [];
  let lastKey = null;
  for(const exp of sorted){
    const dt = new Date(exp * 1000);
    const yr = dt.getUTCFullYear();
    const mo = dt.getUTCMonth();
    const day = dt.getUTCDate();
    const key = `${yr}-${String(mo + 1).padStart(2, "0")}`;
    const showYr = mo === 0 || yr !== curYear;
    const label = showYr ? `${MONTHS_SHORT[mo]} '${String(yr).slice(-2)}` : MONTHS_SHORT[mo];
    const dte = expiryDte(exp, off, nowMs);
    if(key !== lastKey){
      lastKey = key;
      groups.push({ key, label, days: [] });
    }
    groups[groups.length - 1].days.push({ expiry: exp, day, dte });
  }
  return groups;
}

/** Date columns from nowTs up to horizonExpiry close (col 0 = Now, or `nowLabel` when that instant is another; last = Exp, always two columns: on a weekend
    before a Monday expiry there is nothing between them).
    Skips weekends and market holidays to produce crisp trading-day columns with month grouping & short day labels. */
export function buildDateAxis(nowTs, horizonExpiry, off = -5 * 3600, maxCols = 18, nowLabel = "Now"){
  const endTs = horizonExpiry != null ? expiryClose(horizonExpiry, off) : nowTs + 30 * DAY;
  const left = Math.max(0, endTs - nowTs);
  const startDay = dayNo(nowTs, off), endDay = dayNo(endTs, off);
  const mkMeta = (ts, isExp = false) => {
    const dt = new Date((ts + off) * 1000);
    const yr = dt.getUTCFullYear();
    const mo = dt.getUTCMonth();
    const day = dt.getUTCDate();
    const dow = dt.getUTCDay();
    const curYr = new Date((nowTs + off) * 1000).getUTCFullYear();
    const monthKey = `${yr}-${String(mo + 1).padStart(2, "0")}`;
    const monthLabel = (mo === 0 || yr !== curYr) ? `${MONTHS_SHORT[mo]} '${String(yr).slice(-2)}` : MONTHS_SHORT[mo];
    const dayLabel = `${day} ${DOW_SHORT[dow]}`;
    const dte = Math.max(0, endDay - dayNo(ts, off));
    return { monthKey, monthLabel, dayLabel, dow, dte, sub: isExp ? "Exp" : `${dte}d` };
  };
  if(left <= 3600){
    const m0 = mkMeta(nowTs, false);
    const m1 = mkMeta(endTs, true);
    return [
      { ts: nowTs, label: nowLabel, sub: "0h", isExp: false, monthKey: m0.monthKey, monthLabel: m0.monthLabel, dayLabel: m0.dayLabel },
      { ts: endTs, label: "Exp", sub: "Exp", isExp: true, monthKey: m1.monthKey, monthLabel: m1.monthLabel, dayLabel: m1.dayLabel },
    ];
  }
  const dLeft = left / DAY;
  if(dLeft <= 1.1){
    // Hourly columns today
    const steps = clamp(Math.ceil(left / 3600), 2, maxCols - 1);
    const mBase = mkMeta(nowTs, false);
    const cols = [];
    for(let i = 0; i <= steps; i++){
      const ts = Math.round(nowTs + (left * i) / steps);
      const isExp = i === steps;
      const hrs = Math.max(0, (endTs - ts) / 3600);
      cols.push({
        ts,
        label: i === 0 ? nowLabel : isExp ? "Exp" : `${Math.round(hrs)}h`,
        sub: isExp ? "Close" : `${hrs.toFixed(hrs < 1 ? 1 : 0)}h`,
        isExp,
        monthKey: mBase.monthKey,
        monthLabel: mBase.monthLabel,
        dayLabel: i === 0 ? nowLabel : isExp ? "Exp" : `${Math.round(hrs)}h`,
      });
    }
    return cols;
  }
  // Exchange-local trading days (Mon-Fri) after today and before the expiry's own, thinned out to fit between Now and Exp
  const between = [];
  for(let d = startDay + 1; d < endDay; d++){
    const dow = (d + 4) % 7; // 1970-01-01 was Thu (4); Mon=1..Fri=5
    if(dow >= 1 && dow <= 5 && !isUsMarketHoliday(d * DAY)) between.push(d);
  }
  const room = Math.max(3, maxCols) - 2;
  const mids = between.length <= room ? between
    : Array.from({ length: room }, (_, i) => between[Math.round(((i + 1) * (between.length + 1)) / (room + 1)) - 1]);
  const chosen = [startDay, ...mids, endDay];
  const middayLocal = d => d * DAY + 12 * 3600 - off;
  return chosen.map((d, i) => {
    const isNow = i === 0;
    const isExp = i === chosen.length - 1;
    const ts = isNow ? nowTs : isExp ? endTs : clamp(middayLocal(d), nowTs + 60, endTs - 60);
    const meta = mkMeta(ts, isExp);
    return {
      ts,
      label: isNow ? nowLabel : fmtDay(ts),
      sub: meta.sub,
      isExp,
      monthKey: meta.monthKey,
      monthLabel: meta.monthLabel,
      dayLabel: meta.dayLabel,
    };
  });
}

/** Build the heatmap matrix of (prices x dates) with values and normalized color intensities [-1, 1]. */
export function buildMatrix(strategy, { spot, nowTs = Math.floor(Date.now() / 1000), rangePct = null, rowCount = 25, colCount = 18, ivShift = 0, r = null, q = null, off = -5 * 3600, mode = "pnl", summary = null, nowLabel = "Now" } = {}){
  const S = pos(spot) ?? 100;
  const sum = summary || strategySummary(strategy, { spot: S, nowTs, ivShift, r, q, off });
  const rPct = rangePct != null ? rangePct : autoRangePct(strategy, S, sum);
  const prices = buildPriceAxis(S, rPct, rowCount);
  const dates = buildDateAxis(nowTs, sum.horizonExpiry, off, colCount, nowLabel);
  const rate = r ?? strategy?.rate ?? DEFAULT_RATE;
  const div = q ?? strategy?.divYield ?? 0;
  const comm = strategy?.commission ?? 0;
  const costBase = Math.max(moneyUnit(S), Math.abs(sum.netCost));
  const riskBase = Math.max(moneyUnit(S), sum.collateral);

  const cells = [];
  let maxAbs = 0;
  for(let ri = 0; ri < prices.length; ri++){
    const p = prices[ri];
    const row = [];
    for(let ci = 0; ci < dates.length; ci++){
      const d = dates[ci];
      const e = evalStrategy(strategy, p, d.ts, { r: rate, q: div, ivShift, commission: comm, off });
      const val = mode === "pctRisk" ? (e.pnl / riskBase) * 100
        : mode === "pctCost" ? (e.pnl / costBase) * 100
        : mode === "value" ? e.value
        : e.pnl;
      const cmp = mode === "value" ? e.pnl : val;
      maxAbs = Math.max(maxAbs, Math.abs(cmp));
      row.push({ price: p, ts: d.ts, col: ci, pnl: e.pnl, value: e.value, displayVal: val, pctRisk: (e.pnl / riskBase) * 100, pctCost: (e.pnl / costBase) * 100,
                 delta: e.delta, gamma: e.gamma, theta: e.theta, vega: e.vega, rho: e.rho, intensity: 0 });
    }
    cells.push(row);
  }
  const scale = maxAbs > 0 ? maxAbs : 1;
  for(const row of cells){
    for(const c of row){
      const raw = mode === "value" ? c.pnl : c.displayVal;
      c.intensity = raw === 0 ? 0 : Math.sign(raw) * Math.sqrt(Math.min(1, Math.abs(raw) / scale));
    }
  }
  return { spot: S, prices, dates, cells, mode, rangePct: rPct, maxAbs };
}

/** Build smooth payoff curve points across price range (expiration, T+N, Greeks, probability density). */
export function buildCurves(strategy, { spot, evalTs = null, nowTs = Math.floor(Date.now() / 1000), rangePct = null, ivShift = 0, r = null, q = null, off = -5 * 3600, samples = 140, summary = null } = {}){
  const S = pos(spot) ?? 100;
  const sum = summary || strategySummary(strategy, { spot: S, nowTs, evalTs: evalTs ?? nowTs, ivShift, r, q, off });
  const rPct = rangePct != null ? rangePct : autoRangePct(strategy, S, sum);
  const lo = Math.max(Math.min(0.01, S * 0.01), S * (1 - rPct)), hi = S * (1 + rPct);
  const evTs = evalTs ?? nowTs;
  const rate = r ?? strategy?.rate ?? DEFAULT_RATE;
  const div = q ?? strategy?.divYield ?? 0;
  const comm = strategy?.commission ?? 0;
  const costBase = Math.max(moneyUnit(S), Math.abs(sum.netCost));
  const riskBase = Math.max(moneyUnit(S), sum.collateral);

  const pSet = new Set([lo, hi, S]);
  for(let i = 1; i < samples; i++) pSet.add(lo + ((hi - lo) * i) / samples);
  for(const l of strategy?.legs || []) if(l.enabled !== false && pos(l.strike) && l.strike >= lo && l.strike <= hi) pSet.add(l.strike);
  for(const be of sum.breakevens) if(be >= lo && be <= hi) pSet.add(be);

  const prices = [...pSet].sort((a, b) => a - b);
  let maxPdf = 0;
  const T = Math.max(1e-5, sum.T);
  const points = prices.map(price => {
    const exp = evalStrategy(strategy, price, sum.horizonTs, { r: rate, q: div, ivShift, commission: comm, off, priceOnly: true });
    const cur = evalStrategy(strategy, price, evTs, { r: rate, q: div, ivShift, commission: comm, off });
    const pdf = sum.T > 1e-6 ? logNormalPdf(price, S, T, rate, div, sum.oddsIv ?? sum.avgIv) : 0;
    if(pdf > maxPdf) maxPdf = pdf;
    return {
      price,
      expPnl: exp.pnl,
      curPnl: cur.pnl,
      expPctRisk: (exp.pnl / riskBase) * 100,
      curPctRisk: (cur.pnl / riskBase) * 100,
      expPctCost: (exp.pnl / costBase) * 100,
      curPctCost: (cur.pnl / costBase) * 100,
      expVal: exp.value,
      curVal: cur.value,
      delta: cur.delta,
      gamma: cur.gamma,
      theta: cur.theta,
      vega: cur.vega,
      pdf,
      probDensity: 0,
    };
  });
  if(maxPdf > 0) for(const pt of points) pt.probDensity = pt.pdf / maxPdf;
  return { spot: S, lo, hi, rangePct: rPct, evalTs: evTs, horizonTs: sum.horizonTs, points };
}

/** Price lines for the main candlestick chart (via insights.js chartLevelsNow). */
export function strategyChartLevels(strategy, summary){
  if(!strategy?.showOnChart || !strategy?.legs?.some(l => l.enabled !== false)) return [];
  const out = [];
  for(const [i, be] of (summary?.breakevens || []).entries()){
    if(!pos(be)) continue;
    out.push({ key: `optlab-be-${i}`, price: be, title: `BE ${fmtPrice(be, 2)}`, group: "optlab", fit: true });
  }
  const byStrike = new Map(), live = strategy.legs.filter(l => l.enabled !== false && l.kind !== "stock" && !isSettled(l) && pos(l.strike));
  const dated = new Set(live.map(l => l.expiry)).size > 1;   // (a calendar: the same strike twice, told apart by its date)
  for(const l of live){
    const arr = byStrike.get(l.strike) || [];
    arr.push(`${l.side > 0 ? "+" : "−"}${l.qty} ${l.strike}${l.kind === "call" ? "C" : "P"}${dated ? ` ${fmtDay(l.expiry)}` : ""}`);
    byStrike.set(l.strike, arr);
  }
  for(const [k, labels] of byStrike){
    out.push({ key: `optlab-k-${k}`, price: k, title: labels.join(" / "), group: "optlab", fit: false });
  }
  return out;
}

/* ---------------- Formatting, sanitization & CSV export ---------------- */
export function fmtSignedMoney(v, digits = 0){
  if(v === Infinity) return "Unlimited";
  if(v === -Infinity) return "Unlimited";
  if(!fin(v)) return DASH;
  const abs = Math.abs(v);
  const str = abs >= 1000 ? Math.round(abs).toLocaleString("en-US") : abs.toFixed(digits);
  if(Math.abs(v) < 0.005) return `$${digits ? (0).toFixed(digits) : "0"}`;
  return `${v < 0 ? "−" : "+"}$${str}`;
}
export function fmtMoneyAbs(v, digits = 0){
  if(v === Infinity || v === -Infinity) return "Unlimited";
  if(!fin(v)) return DASH;
  const abs = Math.abs(v);
  const str = abs >= 1000 ? Math.round(abs).toLocaleString("en-US") : abs.toFixed(digits);
  return `${v < 0 ? "−" : ""}$${str}`;
}
export function fmtMatrixVal(v, mode){
  if(!fin(v)) return DASH;
  if(mode === "pctRisk" || mode === "pctCost"){
    const a = Math.abs(v);
    if(a < 0.05) return "0%";
    return `${v < 0 ? "−" : "+"}${a >= 100 ? Math.round(a) : a.toFixed(1)}%`;
  }
  if(mode === "value"){
    const a = Math.abs(v);
    return `${v < 0 ? "−" : ""}$${a >= 1000 ? Math.round(a).toLocaleString("en-US") : a.toFixed(0)}`;
  }
  const a = Math.abs(v);
  if(a < 0.5) return "$0";
  return `${v < 0 ? "−" : "+"}$${a >= 1000 ? Math.round(a).toLocaleString("en-US") : Math.round(a)}`;
}
/** A strike with the decimals it has, as the Details tab writes it (strikeText: 355, 352.5, 17.25); the strikes of a
    simulated chain under a cent apart keep theirs (0.055, 0.0000125). */
export const strikeLabel = k => k >= 0.01 && Math.abs(k * 100 - Math.round(k * 100)) < 1e-6 ? strikeText(k)
  : k.toFixed(priceDecimals(k, 4)).replace(/\.?0+$/, "");
export function fmtLegShort(l){
  if(!l) return "";
  const sign = l.side > 0 ? "+" : "−";
  if(l.kind === "stock") return `${sign}${l.qty} sh`;
  return `${sign}${l.qty} ${strikeLabel(l.strike)}${l.kind === "call" ? "C" : "P"}`;
}
export function fmtLegsSummary(legs){
  const active = (legs || []).filter(l => l.enabled !== false);
  if(!active.length) return "No active legs";
  const exps = new Set(active.filter(l => l.kind !== "stock" && l.expiry).map(l => l.expiry));
  return active.map(l => {
    const base = fmtLegShort(l);
    return exps.size > 1 && l.expiry ? `${base} (${fmtDay(l.expiry)})` : base;
  }).join(" / ");
}

/** Plain-English leg description matching OptionStrat cards (e.g. "Buy 80C, Sell 105C"). */
export function fmtLegsEnglish(legs, { templateId = "" } = {}){
  const active = (legs || []).filter(l => l.enabled !== false);
  if(!active.length) return "No active legs";
  const exps = new Set(active.filter(l => l.kind !== "stock" && l.expiry).map(l => l.expiry));
  if(templateId === "cash-secured-put" && active.length === 1 && active[0].kind === "put" && active[0].side < 0){
    return `Sell ${strikeLabel(active[0].strike)}P, Have cash to buy shares if assigned`;
  }
  return active.map(l => {
    if(l.kind === "stock"){
      const verb = l.side > 0 ? "Own" : "Short";
      return `${verb} ${l.qty} shares`;
    }
    const verb = l.side > 0 ? "Buy" : "Sell";
    const qtyWord = l.qty === 1 ? "" : (NUM_WORDS[l.qty] ? `${NUM_WORDS[l.qty]} ` : `${l.qty} `);
    const base = `${verb} ${qtyWord}${strikeLabel(l.strike)}${l.kind === "call" ? "C" : "P"}`;
    return exps.size > 1 && l.expiry ? `${base} (${fmtDay(l.expiry)})` : base;
  }).join(", ");
}

/** Plain-English breakeven phrase matching OptionStrat ("Above $90.50 (+3.5%)", "Between $82 & $96"). */
export function formatBreakevenText(strategy, summary, spot, prec = 2, opts = {}){
  const bes = (summary?.breakevens || []).filter(b => pos(b) != null).sort((a, b) => a - b);
  if(!bes.length) return DASH;
  const S = pos(spot) ?? 100;
  const off = opts.off ?? -5 * 3600;
  const hTs = summary?.horizonTs;
  const pnlAt = p => evalStrategy(strategy, p, hTs, {
    r: opts.r ?? strategy?.rate ?? DEFAULT_RATE,
    q: opts.q ?? strategy?.divYield ?? 0,
    ivShift: opts.ivShift ?? 0,
    commission: opts.commission ?? strategy?.commission ?? 0,
    off,
  }).pnl;
  const fmtOne = b => fmtPrice(b, prec);
  const oneSide = (word, b) => `${word} ${fmtOne(b)} (${fmtPct((b - S) / S, { sign: true, digits: 1 })})`;
  const under = b => pnlAt(b * 0.98 - Math.min(0.05, b * 0.02)), over = b => pnlAt(b * 1.02 + Math.min(0.05, b * 0.02));
  if(bes.length === 1){
    const b = bes[0];
    return oneSide(!hTs || over(b) > under(b) ? "Above" : "Below", b);
  }
  if(bes.length === 2){
    const [b0, b1] = bes;
    const mid = hTs ? pnlAt((b0 + b1) / 2) : 0, z = zeroPnl(S);
    // Nothing made or lost between the two (a zero-cost risk reversal): the profit starts past one of them
    if(hTs && Math.abs(mid) <= z && (under(b0) > z) !== (over(b1) > z)) return over(b1) > z ? oneSide("Above", b1) : oneSide("Below", b0);
    return `${mid > z ? "Between" : "Outside"} ${fmtOne(b0)} & ${fmtOne(b1)}`;
  }
  return bes.map(fmtOne).join(", ");
}

/** Conditional liquidity warning for the floating Leg Inspector popover. */
export function contractLiquidityNote(c){
  if(!c || c.src === "model") return null;
  const notes = [];
  if(c.vol === 0) notes.push("No volume today");
  if(c.bid != null && c.ask != null && c.mid > 0){
    const sp = (c.ask - c.bid) / c.mid;
    if(sp >= 0.08) notes.push(`Wide bid/ask spread (${Math.round(sp * 100)}%)`);
  }
  return notes.length ? notes.join(", ") : null;
}

/** Short label for an expiry relative to nowMs ("14d", "0d"). */
export function dteLabel(expiry, off = -5 * 3600, nowMs = Date.now()){
  return `${expiryDte(expiry, off, nowMs)}d`;
}

/** Validate & sanitize a leg object for persistence. */
export function cleanLeg(raw){
  if(!raw || typeof raw !== "object") return null;
  const kind = raw.kind === "call" || raw.kind === "put" || raw.kind === "stock" ? raw.kind : null;
  if(!kind) return null;
  const side = raw.side < 0 ? -1 : 1;
  const qty = clamp(Math.round(pos(raw.qty) ?? 1), 1, MAX_LEG_QTY);
  const strike = kind === "stock" ? null : pos(raw.strike);
  const expiry = kind === "stock" ? null : pos(raw.expiry);
  if(kind !== "stock" && (strike == null || expiry == null)) return null;
  const price = fin(raw.price) && raw.price >= 0 ? +raw.price.toFixed(priceDecimals(strike ?? raw.price, 4)) : 0;
  const iv = kind === "stock" ? 0 : clamp(pos(raw.iv) ?? DEFAULT_IV, IV_LO, IV_HI);
  const ivOffset = fin(raw.ivOffset) ? clamp(raw.ivOffset, -2, 2) : 0;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 32) : newLegId(),
    kind, side, qty, strike, expiry, price, iv, ivOffset, enabled: raw.enabled !== false,
  };
}

/** Validate & sanitize a saved strategy object for persistence (`doc.optStrategies[id]`). */
export function cleanStrategy(raw){
  if(!raw || typeof raw !== "object") return null;
  const symbol = typeof raw.symbol === "string" ? raw.symbol.trim().toUpperCase().slice(0, 20) : "";
  if(!symbol) return null;
  const legs = (Array.isArray(raw.legs) ? raw.legs : []).map(cleanLeg).filter(Boolean).slice(0, MAX_LEGS);
  if(!legs.length) return null;
  const fillMode = raw.fillMode === "natural" || raw.fillMode === "last" ? raw.fillMode : "mid";
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 48) : newStrategyId(),
    symbol,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : "Custom Strategy",
    templateId: typeof raw.templateId === "string" ? raw.templateId.slice(0, 40) : "custom",
    legs,
    fillMode,
    commission: fin(raw.commission) && raw.commission >= 0 ? Math.min(25, +raw.commission.toFixed(2)) : 0,
    rate: fin(raw.rate) ? clamp(raw.rate, 0, 0.25) : DEFAULT_RATE,
    divYield: fin(raw.divYield) ? clamp(raw.divYield, 0, 0.25) : 0,
    showOnChart: raw.showOnChart === true,
    ...(raw.margin === true ? { margin: true } : {}),
    savedAt: fin(raw.savedAt) ? raw.savedAt : Date.now(),
  };
}

export function cleanOptLabPrefs(raw){
  const o = raw && typeof raw === "object" ? raw : {};
  const rc = o.rowCount === 15 || o.rowCount === 41 ? o.rowCount : 25;
  const vh = fin(o.visHeight) && o.visHeight >= 220 ? Math.min(1600, Math.round(o.visHeight)) : null;
  const sr = fin(o.splitRatio) ? clamp(o.splitRatio, 0.30, 0.75) : 0.54;
  return {
    view: o.view === "chart" || o.view === "split" ? o.view : "table",
    mode: ["pnl", "pctRisk", "pctCost", "value"].includes(o.mode) ? o.mode : "pnl",
    showProb: o.showProb !== false,
    greekOverlay: ["none", "delta", "gamma", "theta", "vega"].includes(o.greekOverlay) ? o.greekOverlay : "none",
    legsOpen: o.legsOpen === true,
    chainOpen: o.chainOpen === true,
    rowCount: rc,
    visHeight: vh,
    splitRatio: sr,
  };
}

/** Export the payoff matrix as CSV (spreadsheet-ready, RFC 4180 escaping). */
export function exportMatrixCsv(matrix, strategy = null){
  if(!matrix?.prices?.length || !matrix?.dates?.length) return "";
  const esc = s => {
    const t = String(s ?? "");
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const header = ["Price", "% vs Spot", ...matrix.dates.map(d => `${d.label} (${d.sub})`)];
  const lines = [header.map(esc).join(",")];
  if(strategy?.name){
    lines.unshift(esc(`${strategy.symbol || ""} ${strategy.name} — ${fmtLegsSummary(strategy.legs)} (${matrix.mode})`));
  }
  for(let ri = 0; ri < matrix.prices.length; ri++){
    const p = matrix.prices[ri];
    const pct = matrix.spot > 0 ? fmtPct((p - matrix.spot) / matrix.spot, { sign: true, digits: 1 }) : "";
    const row = [p.toFixed(priceDecimals(matrix.spot)), pct, ...matrix.cells[ri].map(c => c.displayVal.toFixed(2))];
    lines.push(row.map(esc).join(","));
  }
  return lines.join("\r\n");
}

export { expiryDay, expiryClose };
