/* ---------------- final audit TVSYM: Yahoo's symbols in TradingView's spellings, and back (pure, no DOM) ----------------
   The owner's answer (2026-12-03) to part NEWS's Deferred piece "TradingView may not find Yahoo's spellings in the
   exported text": "yes it should convert yahoos spelling". The list menu's "Export list as text" and "Copy symbols"
   (TradingView's plain-text watchlist, watch-export-model.js listText) write each symbol as TradingView spells it
   (toTradingView); the paste path (watchlists-model.js parseTickers / looksLikeList) reads those spellings back into
   Yahoo's (fromTradingView), with or without the EXCHANGE: prefix, so that text pasted into "Add symbol" adds the same
   symbols. Every TradingView name and prefix below was read on its own public tradingview.com/symbols/... page on
   2026-12-03 (docs/IMPLEMENTATION_LOG.md, part TVSYM, says which and how).
   - US stocks and ETFs: the plain ticker (AAPL, SPY: TradingView finds the US listing); a share class's dash is
     TradingView's dot (BRK-B -> BRK.B, BF-B -> BF.B: NYSE:BRK.B, NYSE:BF.B). A class letter A to E is written bare
     (it reads back bare); any other letter with NYSE's prefix (MKC-V -> NYSE:MKC.V), because bare it would read back
     as Yahoo's one-letter suffix (.F .L .T .V: MKC.V is a TSX Venture spelling), and Yahoo's dashed class form is
     the NYSE family's (Nasdaq's classes have no separator: GOOGL).
   - Indices and rates, futures: the table TV_NAMES (^GSPC -> SP:SPX, ^TNX -> TVC:TNX, DX-Y.NYB -> TVC:DXY; Yahoo's
     continuous "=F" -> TradingView's continuous "1!" on its exchange: GC=F -> COMEX:GC1!, BZ=F -> NYMEX:BZ1!, the
     Brent Last Day Financial contract Yahoo's BZ=F is; NYMEX:BB1! is another, untraded Brent contract).
     TradingView has no page for CBOE's 5-year and 13-week yields (TVC:FVX, CBOE:FVX, TVC:IRX, CBOE:IRX: none), so
     ^FVX and ^IRX are written as TradingView's own 5-year and 3-month Treasury yields (TVC:US05Y, TVC:US03MY).
   - FX: ICE's feed, the one TradingView's own pair pages show (EURUSD=X -> FX_IDC:EURUSD; Yahoo's USD-base form
     JPY=X is USD/JPY -> FX_IDC:USDJPY).
   - Crypto: TradingView's own crypto index, which carries every coin, as Yahoo's XXX-USD does (BTC-USD ->
     CRYPTO:BTCUSD). A coin Yahoo tells apart by a number (UNI7083-USD) is not known.
   - Foreign listings by Yahoo's suffix: the exchange's prefix (VOD.L -> LSE:VOD, 0700.HK -> HKEX:700, 7203.T ->
     TSE:7203, RCI-B.TO -> TSX:RCI.B, ERIC-B.ST -> OMXSTO:ERIC_B). London's codes of one or two characters carry
     TradingView's trailing dot (BP.L -> LSE:BP., RR.L -> LSE:RR.; LSE:BP is not a TradingView symbol). Best effort: a
     few exchanges only.
   - Anything else (an index, a future or a suffix not here, a preferred share, a coin in another currency) is not
     known: written in Yahoo's spelling, unchanged, never dropped (toTradingView's `known` is false).
   Back (fromTradingView): the exact inverse of each rule, plus TradingView's other prefixes for the same kinds (any
   US exchange, any FX or crypto source, any futures exchange's "1!", the table's index names that read bare, on any
   prefix but a foreign exchange's: TVC:VIX -> ^VIX, CBOE:SPX -> ^GSPC). Without a prefix only the spellings that cannot
   be another ticker are read: the US index names of the table, the "1!" futures, a pair of two currencies, a coin
   against USD, a dotted share class A to E (BRK.B; never Yahoo's one-letter suffixes .F .L .T .V: SIG.V stays
   SIG.V). Two cannot come back exactly (the prefix does not say which): EURONEXT is
   Paris and Amsterdam (read as Paris: ASML.AS comes back ASML.PA), and Yahoo's USDJPY=X comes back as its own
   JPY=X. Anything not recognised is returned unchanged (the paste then reports a piece with ":" as "not a symbol"),
   and a Yahoo spelling is never changed (fromTradingView("^GSPC") is "^GSPC"). */

const up = s => String(s ?? "").trim().toUpperCase();

/** Live-verified Yahoo continuous futures contracts mapped to TradingView "1!" notation.
    Every contract below was probed against Yahoo Finance and returned HTTP 200 with a finite
    regularMarketPrice and daily bars. Yahoo's "=F" spelling stays internal for data, storage,
    and API requests; TradingView's "1!" spelling (e.g. ES1!) is shown and accepted across the UI. */
export const FUTURES_CATALOG = Object.freeze([
  // Equity Index
  { yahoo: "ES=F", tv: "CME_MINI:ES1!", name: "E-Mini S&P 500 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "NQ=F", tv: "CME_MINI:NQ1!", name: "E-Mini Nasdaq-100 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "YM=F", tv: "CBOT_MINI:YM1!", name: "E-Mini Dow Futures", exch: "CBOT", group: "Equity Index" },
  { yahoo: "RTY=F", tv: "CME_MINI:RTY1!", name: "E-Mini Russell 2000 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "MES=F", tv: "CME_MINI:MES1!", name: "Micro E-Mini S&P 500 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "MNQ=F", tv: "CME_MINI:MNQ1!", name: "Micro E-Mini Nasdaq-100 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "MYM=F", tv: "CBOT_MINI:MYM1!", name: "Micro E-Mini Dow Futures", exch: "CBOT", group: "Equity Index" },
  { yahoo: "M2K=F", tv: "CME_MINI:M2K1!", name: "Micro E-Mini Russell 2000 Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "NKD=F", tv: "CME:NKD1!", name: "Nikkei 225 (USD) Futures", exch: "CME", group: "Equity Index" },
  { yahoo: "NIY=F", tv: "CME:NIY1!", name: "Nikkei 225 (Yen) Futures", exch: "CME", group: "Equity Index" },
  // Rates / Treasuries
  { yahoo: "ZB=F", tv: "CBOT:ZB1!", name: "30-Year U.S. Treasury Bond Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "ZN=F", tv: "CBOT:ZN1!", name: "10-Year T-Note Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "ZF=F", tv: "CBOT:ZF1!", name: "5-Year T-Note Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "ZT=F", tv: "CBOT:ZT1!", name: "2-Year T-Note Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "Z3N=F", tv: "CBOT:Z3N1!", name: "3-Year T-Note Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "UB=F", tv: "CBOT:UB1!", name: "Ultra U.S. Treasury Bond Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "TN=F", tv: "CBOT:TN1!", name: "Ultra 10-Year T-Note Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "ZQ=F", tv: "CBOT:ZQ1!", name: "30-Day Fed Funds Futures", exch: "CBOT", group: "Rates" },
  { yahoo: "SR3=F", tv: "CME:SR31!", name: "3-Month SOFR Futures", exch: "CME", group: "Rates" },
  { yahoo: "10Y=F", tv: "CBOT:10Y1!", name: "Micro 10-Year Yield Futures", exch: "CBOT", group: "Rates" },
  // Energy
  { yahoo: "CL=F", tv: "NYMEX:CL1!", name: "WTI Crude Oil Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "NG=F", tv: "NYMEX:NG1!", name: "Natural Gas Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "BZ=F", tv: "NYMEX:BZ1!", name: "Brent Crude Oil Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "RB=F", tv: "NYMEX:RB1!", name: "RBOB Gasoline Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "HO=F", tv: "NYMEX:HO1!", name: "Heating Oil Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "MCL=F", tv: "NYMEX:MCL1!", name: "Micro WTI Crude Oil Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "MNG=F", tv: "NYMEX:MNG1!", name: "Micro Natural Gas Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "QM=F", tv: "NYMEX:QM1!", name: "E-Mini Crude Oil Futures", exch: "NYMEX", group: "Energy" },
  { yahoo: "QG=F", tv: "NYMEX:QG1!", name: "E-Mini Natural Gas Futures", exch: "NYMEX", group: "Energy" },
  // Metals
  { yahoo: "GC=F", tv: "COMEX:GC1!", name: "Gold Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "SI=F", tv: "COMEX:SI1!", name: "Silver Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "HG=F", tv: "COMEX:HG1!", name: "Copper Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "PL=F", tv: "NYMEX:PL1!", name: "Platinum Futures", exch: "NYMEX", group: "Metals" },
  { yahoo: "PA=F", tv: "NYMEX:PA1!", name: "Palladium Futures", exch: "NYMEX", group: "Metals" },
  { yahoo: "MGC=F", tv: "COMEX:MGC1!", name: "Micro Gold Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "SIL=F", tv: "COMEX:SIL1!", name: "Micro Silver Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "MHG=F", tv: "COMEX:MHG1!", name: "Micro Copper Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "QO=F", tv: "COMEX:QO1!", name: "E-Mini Gold Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "QI=F", tv: "COMEX:QI1!", name: "E-Mini Silver Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "ALI=F", tv: "COMEX:ALI1!", name: "Aluminum Futures", exch: "COMEX", group: "Metals" },
  { yahoo: "HRC=F", tv: "COMEX:HRC1!", name: "U.S. Midwest Steel Futures", exch: "COMEX", group: "Metals" },
  // Agriculture (Grains & Oilseeds)
  { yahoo: "ZC=F", tv: "CBOT:ZC1!", name: "Corn Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZS=F", tv: "CBOT:ZS1!", name: "Soybean Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZW=F", tv: "CBOT:ZW1!", name: "Chicago SRW Wheat Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "KE=F", tv: "CBOT:KE1!", name: "KC HRW Wheat Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZM=F", tv: "CBOT:ZM1!", name: "Soybean Meal Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZL=F", tv: "CBOT:ZL1!", name: "Soybean Oil Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZO=F", tv: "CBOT:ZO1!", name: "Oat Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "ZR=F", tv: "CBOT:ZR1!", name: "Rough Rice Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "XC=F", tv: "CBOT:XC1!", name: "Mini Corn Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "XK=F", tv: "CBOT:XK1!", name: "Mini Soybean Futures", exch: "CBOT", group: "Agriculture" },
  { yahoo: "XW=F", tv: "CBOT:XW1!", name: "Mini Wheat Futures", exch: "CBOT", group: "Agriculture" },
  // Livestock & Dairy
  { yahoo: "LE=F", tv: "CME:LE1!", name: "Live Cattle Futures", exch: "CME", group: "Livestock" },
  { yahoo: "HE=F", tv: "CME:HE1!", name: "Lean Hog Futures", exch: "CME", group: "Livestock" },
  { yahoo: "GF=F", tv: "CME:GF1!", name: "Feeder Cattle Futures", exch: "CME", group: "Livestock" },
  { yahoo: "DC=F", tv: "CME:DC1!", name: "Class III Milk Futures", exch: "CME", group: "Livestock" },
  // Softs & Lumber
  { yahoo: "KC=F", tv: "ICEUS:KC1!", name: "Coffee Futures", exch: "ICE", group: "Softs" },
  { yahoo: "SB=F", tv: "ICEUS:SB1!", name: "Sugar #11 Futures", exch: "ICE", group: "Softs" },
  { yahoo: "CT=F", tv: "ICEUS:CT1!", name: "Cotton Futures", exch: "ICE", group: "Softs" },
  { yahoo: "CC=F", tv: "ICEUS:CC1!", name: "Cocoa Futures", exch: "ICE", group: "Softs" },
  { yahoo: "OJ=F", tv: "ICEUS:OJ1!", name: "Orange Juice Futures", exch: "ICE", group: "Softs" },
  { yahoo: "LBR=F", tv: "CME:LBR1!", name: "Lumber Futures", exch: "CME", group: "Softs" },
  // FX / Currency Futures
  { yahoo: "6E=F", tv: "CME:6E1!", name: "Euro FX Futures", exch: "CME", group: "FX" },
  { yahoo: "6J=F", tv: "CME:6J1!", name: "Japanese Yen Futures", exch: "CME", group: "FX" },
  { yahoo: "6B=F", tv: "CME:6B1!", name: "British Pound Futures", exch: "CME", group: "FX" },
  { yahoo: "6A=F", tv: "CME:6A1!", name: "Australian Dollar Futures", exch: "CME", group: "FX" },
  { yahoo: "6C=F", tv: "CME:6C1!", name: "Canadian Dollar Futures", exch: "CME", group: "FX" },
  { yahoo: "6S=F", tv: "CME:6S1!", name: "Swiss Franc Futures", exch: "CME", group: "FX" },
  { yahoo: "6N=F", tv: "CME:6N1!", name: "New Zealand Dollar Futures", exch: "CME", group: "FX" },
  { yahoo: "6M=F", tv: "CME:6M1!", name: "Mexican Peso Futures", exch: "CME", group: "FX" },
  { yahoo: "M6E=F", tv: "CME:M6E1!", name: "Micro Euro FX Futures", exch: "CME", group: "FX" },
  { yahoo: "M6B=F", tv: "CME:M6B1!", name: "Micro British Pound Futures", exch: "CME", group: "FX" },
  { yahoo: "M6A=F", tv: "CME:M6A1!", name: "Micro Australian Dollar Futures", exch: "CME", group: "FX" },
  { yahoo: "E7=F", tv: "CME:E71!", name: "E-Mini Euro FX Futures", exch: "CME", group: "FX" },
  { yahoo: "J7=F", tv: "CME:J71!", name: "E-Mini Japanese Yen Futures", exch: "CME", group: "FX" },
  // Crypto Futures (CME)
  { yahoo: "BTC=F", tv: "CME:BTC1!", name: "CME Bitcoin Futures", exch: "CME", group: "Crypto" },
  { yahoo: "MBT=F", tv: "CME:MBT1!", name: "CME Micro Bitcoin Futures", exch: "CME", group: "Crypto" },
  { yahoo: "ETH=F", tv: "CME:ETH1!", name: "CME Ether Futures", exch: "CME", group: "Crypto" },
  { yahoo: "MET=F", tv: "CME:MET1!", name: "CME Micro Ether Futures", exch: "CME", group: "Crypto" },
  { yahoo: "SOL=F", tv: "CME:SOL1!", name: "CME Solana Futures", exch: "CME", group: "Crypto" },
  { yahoo: "XRP=F", tv: "CME:XRP1!", name: "CME XRP Futures", exch: "CME", group: "Crypto" },
].map(f => Object.freeze({ ...f, label: f.tv.slice(f.tv.indexOf(":") + 1), root: f.yahoo.slice(0, -2) })));

const FUTURE_BY_YAHOO = new Map(FUTURES_CATALOG.map(f => [f.yahoo, f]));
const FUTURE_BY_LABEL = new Map(FUTURES_CATALOG.map(f => [f.label, f]));
const FUTURE_BY_ROOT = new Map(FUTURES_CATALOG.map(f => [f.root, f]));
/** Roots that are a coin's own name: typed alone they mean the coin. */
const COIN_ROOTS = new Set(["BTC", "ETH", "SOL", "XRP"]);

/** Yahoo -> TradingView for the symbols no rule can spell: indices, rates and the continuous futures. */
export const TV_NAMES = Object.freeze({
  // US indices and rates (the default list's ^TNX; the market strip's ^GSPC, ^IXIC, ^DJI, ^RUT, ^VIX, DX-Y.NYB)
  "^GSPC": "SP:SPX", "^DJI": "DJ:DJI", "^IXIC": "NASDAQ:IXIC", "^NDX": "NASDAQ:NDX", "^RUT": "TVC:RUT", "^VIX": "CBOE:VIX",
  "^TNX": "TVC:TNX", "^TYX": "TVC:TYX", "^FVX": "TVC:US05Y", "^IRX": "TVC:US03MY", "DX-Y.NYB": "TVC:DXY",
  // the market strip's other indices (markets-model.js SHORT_NAMES)
  "^FTSE": "TVC:UKX", "^GDAXI": "XETR:DAX", "^FCHI": "EURONEXT:PX1", "^STOXX50E": "TVC:SX5E", "^N225": "TVC:NI225", "^HSI": "TVC:HSI",
  // futures: Yahoo's continuous contract -> TradingView's "1!" (the front month, rolled) on its exchange
  ...Object.fromEntries(FUTURES_CATALOG.map(f => [f.yahoo, f.tv])),
});
/** The TradingView names of TV_NAMES that are read back without their prefix: names no listed ticker has (the
    futures' "1!", the US index names, names with a digit). DAX (a Nasdaq ETF's ticker), UKX and HSI need theirs. */
const BARE_OK = new Set(["SPX", "DJI", "IXIC", "NDX", "RUT", "VIX", "TNX", "TYX", "US05Y", "US03MY", "DXY", "NI225", "SX5E", "PX1"]);
const FROM_FULL = new Map(), FROM_BARE = new Map();
for(const [y, tv] of Object.entries(TV_NAMES)){
  FROM_FULL.set(tv, y);
  const bare = tv.slice(tv.indexOf(":") + 1);
  if(bare.endsWith("1!") || BARE_OK.has(bare)) FROM_BARE.set(bare, y);
}

/** Yahoo's suffix -> TradingView's exchange prefix (and the share-class separator TradingView uses there). */
export const TV_SUFFIX = Object.freeze({
  L: "LSE", TO: "TSX", V: "TSXV", HK: "HKEX", T: "TSE", DE: "XETR", PA: "EURONEXT", AS: "EURONEXT", SW: "SIX", AX: "ASX",
  MI: "MIL", MC: "BME", NS: "NSE", KS: "KRX", TW: "TWSE", OL: "OSL", ST: "OMXSTO",
});
const CLASS_SEP = { OMXSTO: "_" };
/** TradingView's exchange prefix -> Yahoo's suffix (EURONEXT: Paris, the larger of the two). */
const SUFFIX_OF = new Map();
for(const [sfx, ex] of Object.entries(TV_SUFFIX)) if(!SUFFIX_OF.has(ex)) SUFFIX_OF.set(ex, sfx);

/** TradingView's prefixes read back by kind (TradingView's other sources for the same instruments). */
const US_EXCH = new Set(["NASDAQ", "NYSE", "AMEX", "NYSEARCA", "ARCA", "BATS", "CBOE", "OTC", "NYSEMKT"]);
const FX_EXCH = new Set(["FX_IDC", "FX", "OANDA", "FOREXCOM", "FXCM", "SAXO", "PEPPERSTONE", "ICMARKETS", "CAPITALCOM"]);
const CRYPTO_EXCH = new Set(["CRYPTO", "COINBASE", "BITSTAMP", "BINANCE", "BINANCEUS", "KRAKEN", "GEMINI", "BITFINEX", "BYBIT", "OKX", "KUCOIN"]);
const ISO = new Set(("USD EUR JPY GBP AUD NZD CAD CHF CNY CNH HKD SGD SEK NOK DKK MXN ZAR TRY INR KRW BRL RUB PLN HUF CZK " +
                     "ILS THB TWD IDR MYR PHP SAR AED").split(" "));

const FX_PAIR = /^([A-Z]{3})([A-Z]{3})=X$/, FX_USD = /^([A-Z]{3})=X$/;
const COIN = /^([A-Z0-9]{2,10})-USD$/, COIN_ID = /\d{3,}$/;          // Yahoo's numbered coins: UNI7083-USD
const CLASS = /^([A-Z]{1,5})-([A-Z])$/, PLAIN = /^[A-Z0-9]{1,6}$/;
const BARE_CLASS = /^[A-E]$/;                                        // the class letters read back without a prefix
const FOREIGN = /^([A-Z0-9][A-Z0-9-]*)\.([A-Z]{1,2})$/;
const CONT = /^([A-Z0-9]{1,5})1!$/;

/** `sym` (Yahoo's spelling) as TradingView spells it: {symbol, known}. `known` false: no rule knows it, and
    `symbol` is Yahoo's spelling, unchanged. A spelling that is already TradingView's (it has ":" or "!") stays. */
export function toTradingView(sym){
  const s = up(sym);
  if(!s) return { symbol: s, known: false };
  if(/[:!]/.test(s)) return { symbol: s, known: true };
  if(TV_NAMES[s]) return { symbol: TV_NAMES[s], known: true };
  let m;
  if((m = FX_PAIR.exec(s))) return { symbol: `FX_IDC:${m[1]}${m[2]}`, known: true };
  if((m = FX_USD.exec(s))) return { symbol: `FX_IDC:USD${m[1]}`, known: true };
  if((m = COIN.exec(s)) && !COIN_ID.test(m[1])) return { symbol: `CRYPTO:${m[1]}USD`, known: true };
  if((m = CLASS.exec(s))) return { symbol: `${BARE_CLASS.test(m[2]) ? "" : "NYSE:"}${m[1]}.${m[2]}`, known: true };
  if((m = FOREIGN.exec(s)) && TV_SUFFIX[m[2]]){
    const ex = TV_SUFFIX[m[2]];
    let base = m[1].replace(/-/g, CLASS_SEP[ex] || ".");
    if(ex === "HKEX") base = base.replace(/^0+(?=\d)/, "");          // 0700.HK -> HKEX:700
    if(ex === "LSE" && base.length <= 2) base += ".";                // BP.L -> LSE:BP. (TradingView's spelling)
    return { symbol: `${ex}:${base}`, known: true };
  }
  if(PLAIN.test(s)) return { symbol: s, known: true };               // a US stock or ETF: TradingView's spelling too
  return { symbol: s, known: false };
}
/** TradingView's spelling of `sym` (Yahoo's when no rule knows it). */
export const tvSymbol = sym => toTradingView(sym).symbol;

const fxYahoo = pair => pair.startsWith("USD") ? `${pair.slice(3)}=X` : `${pair}=X`;   // USDJPY -> JPY=X (Yahoo's form)
const classYahoo = t => t.replace(/^([A-Z]{1,5})\.([A-Z])$/, "$1-$2");

/** A pasted piece in TradingView's spelling -> Yahoo's symbol; anything else (Yahoo's own spellings included) is
    returned unchanged, upper case. */
export function fromTradingView(text){
  const s = up(text);
  if(!s) return s;
  let m;
  const colon = s.indexOf(":");
  if(colon >= 0){
    if(FROM_FULL.has(s)) return FROM_FULL.get(s);
    const ex = s.slice(0, colon), name = s.slice(colon + 1);
    if(!ex || !name || name.includes(":")) return s;
    if((m = CONT.exec(name))) return `${m[1]}=F`;                     // any exchange's continuous future
    if(FX_EXCH.has(ex) && /^[A-Z]{6}$/.test(name)) return fxYahoo(name);
    if(CRYPTO_EXCH.has(ex) && (m = /^([A-Z0-9]{2,10})USD$/.exec(name))) return `${m[1]}-USD`;
    const sfx = SUFFIX_OF.get(ex);
    // the table's index names that read bare, on TradingView's other sources (TVC:VIX, TVC:DJI, CBOE:SPX); a
    // foreign exchange's name is that exchange's listing (below)
    if(!sfx && FROM_BARE.has(name)) return FROM_BARE.get(name);
    if(US_EXCH.has(ex)){
      if(/^[A-Z]{1,5}\.[A-Z]$/.test(name)) return classYahoo(name);
      return PLAIN.test(name) ? name : s;
    }
    if(sfx && /^[A-Z0-9][A-Z0-9._]*$/.test(name)){
      let base = (ex === "LSE" ? name.replace(/\.$/, "") : name).replace(/[._]/g, "-");   // LSE:BP. -> BP.L
      if(ex === "HKEX" && /^\d{1,3}$/.test(base)) base = base.padStart(4, "0");   // HKEX:700 -> 0700.HK
      return `${base}.${sfx}`;
    }
    return s;
  }
  if(FROM_BARE.has(s)) return FROM_BARE.get(s);
  if((m = CONT.exec(s))) return `${m[1]}=F`;
  if((m = /^([A-Z]{3})([A-Z]{3})$/.exec(s)) && ISO.has(m[1]) && ISO.has(m[2])) return fxYahoo(s);
  if((m = /^([A-Z][A-Z0-9]{2,9})USD$/.exec(s))) return `${m[1]}-USD`;  // a coin (no US ticker has 6 characters)
  if(/^[A-Z]{1,5}\.[A-E]$/.test(s)) return classYahoo(s);              // BRK.B; never Yahoo's .F .L .T .V suffixes
  return s;
}
/** Whether `text` is a TradingView spelling this module reads back (it maps to something else). */
export const isTradingViewSpelling = text => { const s = up(text); return !!s && fromTradingView(s) !== s; };

const YAHOO_FUTURE = /^([A-Z0-9]{1,5})=F$/;
/** The user-facing symbol label: continuous Yahoo futures (=F) render as TradingView "1!" names
    (ES=F -> ES1!, NQ=F -> NQ1!, YM=F -> YM1!, ratios leg-by-leg); every other symbol is unchanged. */
export function displaySymbol(sym){
  if(sym == null || sym === "") return "";
  const raw = String(sym), t = raw.trim();
  if(!t) return "";
  if(t.includes("/")) return t.split("/").map(part => displaySymbol(part)).join("/");
  const u = t.toUpperCase();
  const m = YAHOO_FUTURE.exec(u);
  if(m){
    const tv = TV_NAMES[u];
    return tv ? tv.slice(tv.indexOf(":") + 1) : `${m[1]}1!`;
  }
  return raw;
}
/** If `text` is a continuous future in TradingView's "1!" form (with or without EXCHANGE:),
    return its Yahoo "=F" symbol; otherwise null. */
export function resolveFutureInput(text){
  const s = up(text);
  if(!s) return null;
  const colon = s.indexOf(":");
  const body = colon >= 0 ? s.slice(colon + 1) : s;
  if(!CONT.test(body)) return null;
  const y = fromTradingView(s);
  return YAHOO_FUTURE.test(y) ? y : null;
}
/** A Yahoo-search-shaped result item for a continuous future symbol (Yahoo "=F"). */
export function futureSearchItem(yahooSym){
  const y = up(yahooSym), f = FUTURE_BY_YAHOO.get(y);
  if(f){
    return { symbol: f.yahoo, display: f.label, shortname: f.name, longname: f.name,
             exchange: f.exch, exchDisp: f.exch, quoteType: "FUTURE", typeDisp: "Futures" };
  }
  const disp = displaySymbol(y);
  return { symbol: y, display: disp, shortname: `${disp} Futures`, longname: `${disp} Futures`,
           exchange: "", exchDisp: "", quoteType: "FUTURE", typeDisp: "Futures" };
}
function wordStart(text, qLower){
  const s = text.toLowerCase();
  let pos = s.indexOf(qLower);
  while(pos >= 0){
    if(pos === 0 || !/[a-z0-9]/.test(s[pos - 1])) return true;
    pos = s.indexOf(qLower, pos + 1);
  }
  return false;
}
/** Classify whether `query` is clearly a future:
    - "explicit": exact 1! label, =F symbol, TV symbol, query ending in 1 or 1! matching a catalog
      label prefix, or a query containing "future".
    - "root": bare catalog root (ES, NQ, YM, CL, GC, SOL, ...).
    - null: ordinary word or ticker prefix. */
export function futureQueryKind(query){
  const q = up(query);
  if(!q) return null;
  const qColon = q.indexOf(":");
  const qBody = qColon >= 0 ? q.slice(qColon + 1) : q;
  if(resolveFutureInput(q) || YAHOO_FUTURE.test(q) || FUTURE_BY_LABEL.has(qBody) || FUTURE_BY_YAHOO.has(q)) return "explicit";
  if(/^[A-Z0-9]+1!?$/.test(qBody) && FUTURES_CATALOG.some(f => f.label.startsWith(qBody))) return "explicit";
  if(/FUTURE/i.test(q)) return "explicit";
  if(FUTURE_BY_ROOT.has(q)) return "root";
  return null;
}
/** Search FUTURES_CATALOG for entries matching `query` (label, root, Yahoo symbol, TV symbol,
    or word starts in name/group), ranked best-first. */
export function searchFutures(query, limit = 12){
  const q = up(query);
  if(!q) return [];
  const lower = q.toLowerCase();
  const tokens = lower.split(/\s+/).filter(Boolean);
  const qColon = q.indexOf(":");
  const qBody = qColon >= 0 ? q.slice(qColon + 1) : q;
  const scored = [];
  for(let i = 0; i < FUTURES_CATALOG.length; i++){
    const f = FUTURES_CATALOG[i];
    let rank = -1;
    if(f.label === q || f.yahoo === q || f.tv === q || (qColon >= 0 && f.label === qBody)) rank = 0;
    else if(f.root === q || (/(?:1!?|=)$/.test(q) && (f.label.startsWith(q) || f.yahoo.startsWith(q)))) rank = 1;
    else if((q.length >= 2 || /^\d/.test(q)) && (f.label.startsWith(q) || f.root.startsWith(q))) rank = 2;
    else if(tokens.length > 1 && tokens.every(tok => wordStart(f.name, tok) || wordStart(f.group, tok) || f.label.toLowerCase().startsWith(tok) || f.root.toLowerCase() === tok)) rank = 3;
    else if(q.length >= 3 && (wordStart(f.name, lower) || wordStart(f.group, lower))) rank = 3;
    if(rank >= 0) scored.push({ f, rank, i });
  }
  scored.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return scored.slice(0, limit).map(x => futureSearchItem(x.f.yahoo));
}
/** Offline fallback futures: only when `query` is clearly a future (explicit or bare root, not a coin's name). */
export function offlineFutures(query, limit = 12){
  const kind = futureQueryKind(query);
  if(!kind) return [];
  const q = up(query);
  if(kind === "root") return COIN_ROOTS.has(q) ? [] : [futureSearchItem(FUTURE_BY_ROOT.get(q).yahoo)];
  const hits = searchFutures(query, limit);
  if(hits.length) return hits;
  const y = resolveFutureInput(q) || (YAHOO_FUTURE.test(q) ? q : null);
  return y ? [futureSearchItem(y)] : [];
}
/** Merge matching FUTURES_CATALOG entries into Yahoo's search `quotes`, deduplicating by symbol
    and enriching catalog futures with `display: "XX1!"`. Futures go first only when the query is
    clearly a future (exact label, root or =F symbol, ending in 1 or 1!, or containing "future");
    an exact stock match from Yahoo, or the coin of that name, still stays above a bare root. For every other query, Yahoo's
    order is preserved and missing futures are appended after. */
export function mergeFutureResults(query, quotes, limit = 25){
  const list = Array.isArray(quotes) ? quotes : [];
  const enriched = [];
  const seen = new Set();
  for(const r of list){
    if(!r || !r.symbol) continue;
    const key = up(r.symbol);
    if(seen.has(key)) continue;
    seen.add(key);
    const f = FUTURE_BY_YAHOO.get(key);
    enriched.push(f ? { ...r, display: f.label } : r);
  }
  const futs = searchFutures(query);
  if(!futs.length) return enriched.slice(0, limit);
  const q = up(query);
  const kind = futureQueryKind(q);
  if(kind === "explicit"){
    const futSet = new Set(futs.map(f => up(f.symbol)));
    const rest = enriched.filter(r => !futSet.has(up(r.symbol)));
    return [...futs, ...rest].slice(0, limit);
  }
  if(kind === "root"){
    const rootSym = FUTURE_BY_ROOT.get(q).yahoo;
    const rootItem = enriched.find(r => up(r.symbol) === rootSym) || futureSearchItem(rootSym);
    const rest = enriched.filter(r => up(r.symbol) !== rootSym);
    const extra = futs.filter(f => up(f.symbol) !== rootSym && !seen.has(up(f.symbol)));
    const exactIdx = rest.findIndex(r => up(r.symbol) === q && !YAHOO_FUTURE.test(up(r.symbol)));
    if(exactIdx >= 0){
      const rootWasBefore = enriched.findIndex(r => up(r.symbol) === rootSym);
      if(rootWasBefore >= 0 && rootWasBefore < enriched.findIndex(r => up(r.symbol) === q))
        return [...enriched, ...extra].slice(0, limit);
      return [...rest.slice(0, exactIdx + 1), rootItem, ...rest.slice(exactIdx + 1), ...extra].slice(0, limit);
    }
    const coin = COIN_ROOTS.has(q) ? rest.filter(r => up(r.symbol) === q + "-USD") : [];
    return [...coin, rootItem, ...rest.filter(r => !coin.includes(r)), ...extra].slice(0, limit);
  }
  const fresh = futs.filter(f => !seen.has(up(f.symbol)));
  return [...enriched, ...fresh].slice(0, limit);
}
