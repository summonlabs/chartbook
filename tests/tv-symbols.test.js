/* Final audit TVSYM: Yahoo's symbols in TradingView's spellings and back (js/tv-symbols.js). The table holds the
   spellings read on tradingview.com/symbols/... on 2026-12-03 (docs/IMPLEMENTATION_LOG.md, part TVSYM); these cases
   pin each kind, the fallback (a symbol no rule knows is written in Yahoo's spelling, unchanged), the reverse map
   (with and without the EXCHANGE: prefix, TradingView's other sources), that a Yahoo spelling is never changed by the
   reverse map, idempotence both ways, and the round trip. Fixed data, no clock, no network. */
import { toTradingView, tvSymbol, fromTradingView, isTradingViewSpelling, displaySymbol, resolveFutureInput,
         searchFutures, offlineFutures, mergeFutureResults, futureSearchItem, FUTURES_CATALOG, TV_NAMES, TV_SUFFIX } from "../js/tv-symbols.js";
import { DEFAULT_WATCH } from "../js/state.js";
import { STRIP_DEFAULT, SHORT_NAMES } from "../js/markets-model.js";

/** Yahoo -> TradingView, each kind (the verified spellings). */
const KINDS = {
  "US stocks and ETFs": { SPY: "SPY", QQQ: "QQQ", DIA: "DIA", IWM: "IWM", AAPL: "AAPL", MSFT: "MSFT", NVDA: "NVDA", AMZN: "AMZN",
                          GOOGL: "GOOGL", META: "META", TSLA: "TSLA", VTSAX: "VTSAX" },
  "share classes": { "BRK-B": "BRK.B", "BF-B": "BF.B", "BRK-A": "BRK.A", "HEI-A": "HEI.A",
                     // a class letter that is also one of Yahoo's suffixes (.F .L .T .V) carries NYSE's prefix
                     "MKC-V": "NYSE:MKC.V" },
  "indices and rates": { "^GSPC": "SP:SPX", "^DJI": "DJ:DJI", "^IXIC": "NASDAQ:IXIC", "^NDX": "NASDAQ:NDX", "^RUT": "TVC:RUT",
                         "^VIX": "CBOE:VIX", "^TNX": "TVC:TNX", "^TYX": "TVC:TYX", "^FVX": "TVC:US05Y", "^IRX": "TVC:US03MY",
                         "DX-Y.NYB": "TVC:DXY", "^FTSE": "TVC:UKX", "^GDAXI": "XETR:DAX", "^FCHI": "EURONEXT:PX1",
                         "^STOXX50E": "TVC:SX5E", "^N225": "TVC:NI225", "^HSI": "TVC:HSI" },
  "futures": Object.fromEntries(FUTURES_CATALOG.map(f => [f.yahoo, f.tv])),
  "FX": { "EURUSD=X": "FX_IDC:EURUSD", "GBPUSD=X": "FX_IDC:GBPUSD", "EURJPY=X": "FX_IDC:EURJPY", "JPY=X": "FX_IDC:USDJPY",
          "CAD=X": "FX_IDC:USDCAD" },
  "crypto": { "BTC-USD": "CRYPTO:BTCUSD", "ETH-USD": "CRYPTO:ETHUSD", "SOL-USD": "CRYPTO:SOLUSD", "DOGE-USD": "CRYPTO:DOGEUSD",
              "BNB-USD": "CRYPTO:BNBUSD" },
  "foreign listings": { "VOD.L": "LSE:VOD", "BP.L": "LSE:BP.", "RR.L": "LSE:RR.", "RY.TO": "TSX:RY", "RCI-B.TO": "TSX:RCI.B", "SIG.V": "TSXV:SIG", "0700.HK": "HKEX:700",
                        "9988.HK": "HKEX:9988", "7203.T": "TSE:7203", "SAP.DE": "XETR:SAP", "MC.PA": "EURONEXT:MC",
                        "ASML.AS": "EURONEXT:ASML", "NESN.SW": "SIX:NESN", "BHP.AX": "ASX:BHP", "ENI.MI": "MIL:ENI",
                        "SAN.MC": "BME:SAN", "RELIANCE.NS": "NSE:RELIANCE", "005930.KS": "KRX:005930", "2330.TW": "TWSE:2330",
                        "EQNR.OL": "OSL:EQNR", "ERIC-B.ST": "OMXSTO:ERIC_B" },
};
const ALL = Object.assign({}, ...Object.values(KINDS));
/** Symbols no rule knows: written in Yahoo's spelling. */
const UNKNOWN = ["^SOX", "^NYA", "ZZZ=F", "UNI7083-USD", "BTC-EUR", "BAC-PB", "XYZ.XX", "BMW.F", "AAPL/SPY"];
/** The two that cannot come back exactly (the prefix does not say which). */
const NOT_EXACT = { "ASML.AS": "ASML.PA", "USDJPY=X": "JPY=X" };

export default function(t){
  t.test("final audit TVSYM: each kind in TradingView's spelling: plain US tickers, share classes with a dot, the indices' and futures' table, FX on ICE's feed, crypto on TradingView's own index, foreign listings by suffix", a => {
    for(const [kind, map] of Object.entries(KINDS)) for(const [y, tv] of Object.entries(map)){
      const r = toTradingView(y);
      a.eq(r.symbol, tv, `${kind}: ${y}`); a.eq(r.known, true, `${kind}: ${y} known`); a.eq(tvSymbol(y), tv);
    }
    // the default watchlist, the market strip and every short name the app knows: all known, none left in Yahoo's spelling
    for(const y of [...DEFAULT_WATCH, ...STRIP_DEFAULT, ...Object.keys(SHORT_NAMES)]) a.ok(toTradingView(y).known, `${y} is known`);
    a.eq(DEFAULT_WATCH.map(tvSymbol).join(),
         "SPY,QQQ,DIA,IWM,AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,CRYPTO:BTCUSD,CRYPTO:ETHUSD,COMEX:GC1!,NYMEX:CL1!,TVC:TNX,FX_IDC:EURUSD",
         "the default watchlist");
    // the table's own entries are exactly the verified indices and futures, and every suffix's exchange is one of them
    a.eq(Object.keys(TV_NAMES).length, 17 + FUTURES_CATALOG.length, `17 indices and rates, ${FUTURES_CATALOG.length} futures`);
    for(const [y, tv] of Object.entries(TV_NAMES)) a.eq(ALL[y], tv, `TV_NAMES ${y} is a verified spelling`);
    a.eq(Object.keys(TV_SUFFIX).sort().join(), "AS,AX,DE,HK,KS,L,MC,MI,NS,OL,PA,ST,SW,T,TO,TW,V");
    // lower case and spaces as a list might hold them: the same
    a.eq(tvSymbol(" brk-b "), "BRK.B"); a.eq(tvSymbol("gc=f"), "COMEX:GC1!");
  });

  t.test("final audit TVSYM: a symbol the mapping does not know is written in Yahoo's spelling, unchanged (never dropped); known false", a => {
    for(const y of UNKNOWN){ const r = toTradingView(y); a.eq(r.symbol, y.toUpperCase(), y); a.eq(r.known, false, y); }
    a.eq(JSON.stringify(toTradingView("")), JSON.stringify({ symbol: "", known: false })); a.eq(tvSymbol(null), "");
  });

  t.test("final audit TVSYM: TradingView's spellings read back into Yahoo's: the export's own with or without the prefix, TradingView's other sources for the same kinds, the two that cannot come back exactly, anything else unchanged", a => {
    for(const [y, tv] of Object.entries(ALL)){
      a.eq(fromTradingView(tv), NOT_EXACT[y] || y, `${tv} -> ${y}`);
      a.eq(fromTradingView(tv.toLowerCase()), NOT_EXACT[y] || y, `${tv.toLowerCase()} (lower case) -> ${y}`);
    }
    // without the prefix: every kind whose bare name no listed ticker has (the default watchlist's all of them)
    const bare = tv => tv.slice(tv.indexOf(":") + 1);
    for(const y of DEFAULT_WATCH) a.eq(fromTradingView(bare(tvSymbol(y))), y, `${bare(tvSymbol(y))} (no prefix) -> ${y}`);
    for(const [b, y] of [["SPX", "^GSPC"], ["DJI", "^DJI"], ["IXIC", "^IXIC"], ["NDX", "^NDX"], ["RUT", "^RUT"], ["VIX", "^VIX"], ["TNX", "^TNX"],
                         ["TYX", "^TYX"], ["US05Y", "^FVX"], ["US03MY", "^IRX"], ["DXY", "DX-Y.NYB"], ["NI225", "^N225"], ["SX5E", "^STOXX50E"],
                         ["PX1", "^FCHI"], ["GC1!", "GC=F"], ["BZ1!", "BZ=F"], ["ES1!", "ES=F"], ["RTY1!", "RTY=F"], ["ZC1!", "ZC=F"],
                         ["EURUSD", "EURUSD=X"], ["USDJPY", "JPY=X"], ["GBPJPY", "GBPJPY=X"], ["BTCUSD", "BTC-USD"], ["DOGEUSD", "DOGE-USD"],
                         ["BRK.B", "BRK-B"], ["BF.B", "BF-B"], ["HEI.A", "HEI-A"]]) a.eq(fromTradingView(b), y, `${b} -> ${y}`);
    // a bare name that is also another ticker stays that ticker: the DAX ETF, Vodafone's US listing; a foreign listing needs its prefix
    for(const b of ["DAX", "UKX", "HSI", "VOD", "SAP", "700", "ERIC_B"]) a.eq(fromTradingView(b), b, `${b} stays`);
    // TradingView's other sources for the same kinds (a watchlist exported from TradingView itself)
    for(const [tv, y] of [["NASDAQ:AAPL", "AAPL"], ["AMEX:SPY", "SPY"], ["NYSE:BRK.B", "BRK-B"], ["NYSE:BF.B", "BF-B"], ["NASDAQ:DAX", "DAX"],
                          ["BATS:IWM", "IWM"], ["FX:EURUSD", "EURUSD=X"], ["OANDA:USDJPY", "JPY=X"], ["FX:GBPUSD", "GBPUSD=X"],
                          ["COINBASE:BTCUSD", "BTC-USD"], ["BITSTAMP:ETHUSD", "ETH-USD"], ["BINANCE:SOLUSD", "SOL-USD"],
                          ["CME:6E1!", "6E=F"], ["CBOT:ZC1!", "ZC=F"], ["NYMEX:CL1!", "CL=F"], ["LSE:BT.A", "BT-A.L"], ["HKEX:5", "0005.HK"],
                          ["TVC:VIX", "^VIX"], ["TVC:DJI", "^DJI"], ["TVC:SPX", "^GSPC"], ["CBOE:SPX", "^GSPC"], ["TVC:NDX", "^NDX"],
                          ["ICEUS:DXY", "DX-Y.NYB"], ["LSE:BP", "BP.L"], ["AMEX:XYZ.U", "XYZ-U"],
                          // a foreign exchange's name is that exchange's listing, even an index name of the table
                          ["LSE:DJI", "DJI.L"], ["TSX:VIX", "VIX.TO"]])
      a.eq(fromTradingView(tv), y, `${tv} -> ${y}`);
    // not known: returned unchanged (upper case); the paste then reports a piece with ":" as "not a symbol"
    for(const s of ["FOO:BAR", "TVC:US10Y", "BINANCE:BTCUSDT", "NYSE:BAC/PL", "CME_MINI:ES2!", "SP:", ":SPX", "A:B:C", "FRED:DGS10"])
      a.eq(fromTradingView(s), s, `${s} stays`);
    a.eq(fromTradingView(""), ""); a.eq(fromTradingView(null), "");
    a.ok(isTradingViewSpelling("TVC:TNX")); a.ok(isTradingViewSpelling("gc1!")); a.ok(!isTradingViewSpelling("^TNX")); a.ok(!isTradingViewSpelling("FOO:BAR"));
    a.ok(!isTradingViewSpelling("")); a.ok(!isTradingViewSpelling("AAPL"));
  });

  t.test("final audit TVSYM: a Yahoo spelling is never changed by the reverse map (pasting Yahoo's symbols works as before), and both maps are idempotent", a => {
    const yahoo = [...Object.keys(ALL), ...UNKNOWN, ...DEFAULT_WATCH, ...STRIP_DEFAULT, ...Object.keys(SHORT_NAMES), "USDJPY=X", "BMW.F",
                   "ABC.L", "XYZ.T", "SHOP.TO", "ATCO-A.ST", "6E=F", "BRK-A", "^SPX", "VFIAX", "MKC.V", "BP.L", "XYZ-U"];
    for(const y of yahoo) a.eq(fromTradingView(y), y.toUpperCase(), `${y} is Yahoo's: unchanged`);
    for(const y of yahoo){
      const tv = tvSymbol(y);
      a.eq(tvSymbol(tv), tv, `toTradingView twice: ${y} -> ${tv}`);
      a.eq(fromTradingView(fromTradingView(tv)), fromTradingView(tv), `fromTradingView twice: ${tv}`);
    }
  });

  t.test("final audit TVSYM: the round trip: every known Yahoo symbol written in TradingView's spelling reads back as itself (but the two named exceptions)", a => {
    for(const y of [...Object.keys(ALL), ...DEFAULT_WATCH, ...STRIP_DEFAULT, ...Object.keys(SHORT_NAMES)])
      a.eq(fromTradingView(tvSymbol(y)), NOT_EXACT[y] || y, y);
    for(const y of UNKNOWN) a.eq(fromTradingView(tvSymbol(y)), y.toUpperCase(), `${y}: left in Yahoo's spelling, so it comes back`);
    for(const [y, back] of Object.entries(NOT_EXACT)) a.eq(fromTradingView(tvSymbol(y)), back, `${y} comes back as ${back}`);
    // TVSYM fix round 1: every share-class letter comes back as the class: A to E bare, any other on NYSE (bare,
    // MKC.V would read back as Yahoo's TSX Venture spelling; .F .L .T are Yahoo's other one-letter suffixes)
    for(const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ"){
      const y = `ABC-${L}`, tv = tvSymbol(y);
      a.eq(tv, "ABCDE".includes(L) ? `ABC.${L}` : `NYSE:ABC.${L}`, y); a.eq(fromTradingView(tv), y, `${tv} -> ${y}`);
    }
    // London's one- and two-character codes carry TradingView's trailing dot, and come back without it
    for(const [y, tv] of [["BP.L", "LSE:BP."], ["X.L", "LSE:X."], ["VOD.L", "LSE:VOD"], ["BT-A.L", "LSE:BT.A"], ["0R2V.L", "LSE:0R2V"]]){
      a.eq(tvSymbol(y), tv, y); a.eq(fromTradingView(tv), y, `${tv} -> ${y}`);
    }
  });

  t.test("2.3.0: continuous futures catalog, displaySymbol, resolveFutureInput, searchFutures, mergeFutureResults", a => {
    a.ok(FUTURES_CATALOG.length >= 70, "full live-verified futures catalog");
    const yahooSet = new Set(FUTURES_CATALOG.map(f => f.yahoo));
    a.eq(yahooSet.size, FUTURES_CATALOG.length, "no duplicate Yahoo symbols");
    for(const sym of ["ES=F", "NQ=F", "YM=F", "RTY=F", "MES=F", "MNQ=F", "MYM=F", "M2K=F", "CL=F", "NG=F", "GC=F", "SI=F", "ZB=F", "ZN=F", "ZC=F", "6E=F", "BTC=F"])
      a.ok(yahooSet.has(sym), `catalog includes ${sym}`);
    // displaySymbol: =F -> 1! (and ratios leg-by-leg); everything else unchanged
    a.eq(displaySymbol("ES=F"), "ES1!"); a.eq(displaySymbol("NQ=F"), "NQ1!"); a.eq(displaySymbol("YM=F"), "YM1!");
    a.eq(displaySymbol("GC=F"), "GC1!"); a.eq(displaySymbol("CL=F"), "CL1!"); a.eq(displaySymbol("ZZZ=F"), "ZZZ1!");
    a.eq(displaySymbol("ES=F/NQ=F"), "ES1!/NQ1!");
    for(const s of ["SPY", "^GSPC", "BTC-USD", "EURUSD=X", "FRED:DGS10", "BTCUSDC.P", "AAPL/SPY", ""])
      a.eq(displaySymbol(s), s, `${s} unchanged`);
    // resolveFutureInput: 1! -> =F (with or without exchange prefix)
    a.eq(resolveFutureInput("ES1!"), "ES=F"); a.eq(resolveFutureInput("es1!"), "ES=F");
    a.eq(resolveFutureInput("nq1!"), "NQ=F"); a.eq(resolveFutureInput("ym1!"), "YM=F");
    a.eq(resolveFutureInput("CME_MINI:ES1!"), "ES=F"); a.eq(resolveFutureInput("CBOT_MINI:YM1!"), "YM=F");
    a.eq(resolveFutureInput("ZZZ1!"), "ZZZ=F");
    for(const s of ["", "AAPL", "ES=F", "ES", "SPY", "FRED:DGS10", "CME_MINI:ES2!", "EURUSD"])
      a.eq(resolveFutureInput(s), null, `${s} is not a 1! future`);
    // searchFutures: exact, prefix, name/group
    a.eq(searchFutures("ES1!")[0]?.symbol, "ES=F"); a.eq(searchFutures("ES1!")[0]?.display, "ES1!");
    a.eq(searchFutures("NQ1")[0]?.symbol, "NQ=F");
    a.ok(searchFutures("YM").some(r => r.symbol === "YM=F"));
    a.ok(searchFutures("micro").some(r => r.symbol === "MES=F"));
    a.ok(searchFutures("corn").some(r => r.symbol === "ZC=F"));
    a.ok(searchFutures("euro").some(r => r.symbol === "6E=F"));
    a.ok(searchFutures("sofr").some(r => r.symbol === "SR3=F"));
    a.eq(futureSearchItem("ES=F").display, "ES1!");
    // mergeFutureResults: deduplicates, prioritizes 1! queries, keeps exact stock match before futures
    const merged1 = mergeFutureResults("ES1!", [{ symbol: "ES=F", shortname: "Yahoo ES" }, { symbol: "SPY", shortname: "SPDR" }]);
    a.eq(merged1.map(r => r.symbol).join(), "ES=F,SPY"); a.eq(merged1[0].display, "ES1!");
    const mergedCL = mergeFutureResults("CL", [{ symbol: "CL", shortname: "Colgate" }, { symbol: "CLX", shortname: "Clorox" }]);
    a.eq(mergedCL[0].symbol, "CL", "exact stock ticker stays first");
    a.eq(mergedCL[1].symbol, "CL=F", "matching future follows right after");
    a.eq(mergedCL[1].display, "CL1!");
  });

  t.test("2.3.1: mergeFutureResults keeps Yahoo order for ordinary words, matches names at word starts only, and prioritizes clearly-future queries", a => {
    const syms = list => list.map(r => r.symbol);
    // "me": Yahoo's META/CRML stay first; matching futures append after
    const me = mergeFutureResults("me", [{ symbol: "META" }, { symbol: "CRML" }]);
    a.eq(syms(me).slice(0, 2).join(), "META,CRML", "me keeps Yahoo results ahead of futures");
    a.ok(syms(me).indexOf("MES=F") > 1, "me appends MES=F after Yahoo results");

    // "sol": never matches inside "gasoline" (RB=F); the name of a coin is the coin, its future right after it
    const solFuts = syms(searchFutures("sol"));
    a.ok(!solFuts.includes("RB=F"), "sol must not match RB=F (gasoline)");
    const sol = mergeFutureResults("sol", [{ symbol: "SOL-USD" }, { symbol: "SOL=F" }]);
    a.eq(syms(sol).join(), "SOL-USD,SOL=F", "the coin first, without RB=F");
    a.eq(sol[1].display, "SOL1!");
    for(const [q, quotes, want] of [["btc", "BTC-USD,BTCC-B.TO,BTCC-U.TO", "BTC-USD,BTC=F,BTCC-B.TO"], ["eth", "ETH-USD,USDE29470-USD,ETH=F", "ETH-USD,ETH=F,USDE29470-USD"],
                                    ["sol", "AXMVV,SOL-USD,KTOS", "SOL-USD,SOL=F,AXMVV"], ["xrp", "XRP,XRP-USD,XRP=F", "XRP,XRP=F,XRP-USD"], ["BTC1!", "BTC-USD", "BTC=F,"], ["btc", "BTCC-B.TO", "BTC=F,BTCC-B.TO"]])
      a.ok(syms(mergeFutureResults(q, quotes.split(",").map(symbol => ({ symbol })))).join().concat(",").startsWith(want), `${q}: ${syms(mergeFutureResults(q, quotes.split(",").map(symbol => ({ symbol })))).slice(0, 4)}`);
    const solExact = mergeFutureResults("sol", [{ symbol: "SOL", quoteType: "EQUITY" }, { symbol: "SOL-USD" }]);
    a.eq(syms(solExact).slice(0, 2).join(), "SOL,SOL=F", "exact stock SOL stays ahead of bare root SOL=F");
    a.ok(!syms(solExact).includes("RB=F"));

    // "euro": EURUSD=X stays ahead of 6E=F; missing euro futures append after
    const euro = mergeFutureResults("euro", [{ symbol: "EURUSD=X" }, { symbol: "6E=F" }]);
    a.eq(syms(euro).slice(0, 2).join(), "EURUSD=X,6E=F", "euro keeps EURUSD=X before 6E=F");
    a.eq(euro[1].display, "6E1!");
    a.ok(syms(euro).indexOf("M6E=F") > 1, "euro appends missing M6E=F after Yahoo results");

    // "energy": Yahoo's stocks stay ahead of CL=F
    const energy = mergeFutureResults("energy", [{ symbol: "BE" }, { symbol: "UUUU" }, { symbol: "ET" }]);
    a.eq(syms(energy).slice(0, 3).join(), "BE,UUUU,ET", "energy keeps Yahoo results ahead of futures");
    a.ok(syms(energy).indexOf("CL=F") > 2, "energy appends energy futures after Yahoo results");

    // "gold": Yahoo's order stays intact (no QO=F jumped to index 0)
    const gold = mergeFutureResults("gold", [{ symbol: "GC=F" }, { symbol: "GOLD" }, { symbol: "MGC=F" }, { symbol: "GLD" }]);
    a.eq(syms(gold).slice(0, 4).join(), "GC=F,GOLD,MGC=F,GLD", "gold keeps Yahoo order");
    a.ok(syms(gold).indexOf("QO=F") > 3, "gold appends missing QO=F after Yahoo results");
    const goldStock = mergeFutureResults("gold", [{ symbol: "GOLD" }, { symbol: "GLD" }]);
    a.eq(syms(goldStock).slice(0, 2).join(), "GOLD,GLD", "gold keeps GOLD/GLD ahead of futures");
    a.ok(syms(goldStock).indexOf("GC=F") > 1, "gold appends missing GC=F after Yahoo results");

    // "micro": Yahoo's stocks stay ahead of micro futures
    const micro = mergeFutureResults("micro", [{ symbol: "MU" }, { symbol: "MSFT" }, { symbol: "SMCI" }]);
    a.eq(syms(micro).slice(0, 3).join(), "MU,MSFT,SMCI", "micro keeps Yahoo results ahead of futures");
    a.ok(syms(micro).indexOf("MES=F") > 2, "micro appends micro futures after Yahoo results");

    // Clearly-future queries: ES, ES1, ES1!, ES=F, "gold futures"
    const esStock = mergeFutureResults("ES", [{ symbol: "ES", quoteType: "EQUITY" }, { symbol: "ESS" }]);
    a.eq(syms(esStock).slice(0, 3).join(), "ES,ES=F,ESS", "exact stock ES stays above bare root ES=F");
    const esNoExact = mergeFutureResults("ES", [{ symbol: "ESS" }, { symbol: "ESLT" }]);
    a.eq(syms(esNoExact).slice(0, 3).join(), "ES=F,ESS,ESLT", "bare root ES without exact stock puts ES=F first");
    const es1 = mergeFutureResults("ES1", [{ symbol: "ES15.L" }]);
    a.eq(syms(es1).slice(0, 2).join(), "ES=F,ES15.L", "ES1 puts ES=F first");
    const es1Bang = mergeFutureResults("ES1!", [{ symbol: "ES15.L" }]);
    a.eq(syms(es1Bang).slice(0, 2).join(), "ES=F,ES15.L", "ES1! puts ES=F first");
    const esEq = mergeFutureResults("ES=F", [{ symbol: "SPY" }]);
    a.eq(syms(esEq).slice(0, 2).join(), "ES=F,SPY", "ES=F puts ES=F first");
    const goldFut = mergeFutureResults("gold futures", [{ symbol: "GLD" }]);
    a.eq(goldFut[0].symbol, "GC=F", "gold futures puts GC=F ahead of GLD");
    a.ok(syms(goldFut).indexOf("GLD") > 0);

    // Word-start matching only
    a.eq(searchFutures("bean").length, 0, "bean must not match inside Soybean");
    a.ok(syms(searchFutures("oil")).includes("CL=F"), "oil matches word start in Crude Oil");

    // offlineFutures: only clearly-future queries fall back offline
    for(const w of ["me", "euro", "energy", "gold", "micro"]) a.eq(offlineFutures(w).length, 0, `offlineFutures(${w}) is empty`);
    a.eq(syms(offlineFutures("ES")).join(), "ES=F");
    a.eq(syms(offlineFutures("ES1")).join(), "ES=F");
    a.eq(syms(offlineFutures("ES1!")).join(), "ES=F");
    a.eq(syms(offlineFutures("ES=F")).join(), "ES=F");
    for(const q of ["sol", "btc", "eth", "xrp"]) a.eq(offlineFutures(q).length, 0, `offline ${q}: a coin's name opens no future`);
    a.eq(syms(offlineFutures("BTC1!")).join(), "BTC=F");
    a.eq(offlineFutures("gold futures")[0]?.symbol, "GC=F");
  });
}
