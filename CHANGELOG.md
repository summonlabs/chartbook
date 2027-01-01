# Chartbook changelog

## 2.3.4 (Summon Labs' fork of ChartDesk 2.1.0)

- On a tablet, holding a drawing tool's button opens the other tools of its group. It waited for a right click that an iPad never sends, so only the small arrow in the corner opened them.

## 2.3.3 (Summon Labs' fork of ChartDesk 2.1.0)

About 60 fixes from testing every part of the app.

**Your data**

- Saved data over 5 MB is saved and still there after a reload (the limit is 25 MB now, and the chart page says when it is reached).
- A damaged data file is said, and a browser without its own copy offers the newest backup.
- A data folder that cannot be written to is named once as what it is, and saving is tried again until it works.

**Charts and prices**

- Weekly bars are Monday to Friday weeks (coins: Monday to Sunday). Yahoo counts them from the weekday a range starts on, so most days they were shifted and today stood in a bar of its own.
- Daily bars without a range (futures on a holiday evening) no longer fall to 0, a coin's missing day is made from its hours, and a currency's last bar ends at the price shown.
- Futures: 1m, 1s and tick charts open when Yahoo has nothing for the last days; 2h, 4h and 12h bars start at 18:00 New York and never join two trading days. With extended hours on, today's after-hours trades stay out of the last regular bar.
- Futures and currencies are closed on New Year's Day and Christmas.
- One symbol without prices no longer empties every sparkline; lists over 90 symbols have them too.
- Two quick clicks place both points of a drawing. Scrolled back, the price axis still names the last price. A range button is lit only while the chart shows that range.
- Removing an indicator can be undone.

**Options Lab**

- A reopened trade is valued at today's volatility; its entry price stays what was paid. Expired legs are settled at that day's close, and shares called away stay so.
- No card sells an option below its exercise value, and a Directional card wins both ways.
- "Gamma flip" is the price where dealer gamma is zero. The Radar scans the whole list.
- An unsaved trade waits for its symbol. Typed entry prices, commission, rate and dividend are kept and make no instant profit or loss. The strike ruler stays where it is. Market holidays are left out.

**Research and portfolio**

- Unknown debt is never counted as 0 in fair value and ratios. Periods are named, missing reports come from Yahoo, and a foreign company's ratios are in one currency.
- Alphabet and other companies with several share classes have their statements; Revenue and EPS are back; the expenses of Meta and the interest of JPMorgan are whole; the fourth quarter after an IPO has its own EPS.
- A purchase in another currency is counted at that day's rate, and amounts are shown in the currency they are in. The split notice stands above the figures.
- The US screener's rows follow the figures shown. ETF pages list their holdings.

**Looks**

- A phone on its side has the phone's layout, and the Builder's table has room upright and on its side.
- The saved theme is there from the first moment; menus and dialogs take the theme of their tab.
- Coins under $0.00001 show their price, long symbols keep the day's change, and watchlist names have room after hours.

**Search**

- `brk.b`, `eur/usd` and metals open what they name, a perpetual comes after the usual market, and nothing is guessed when Yahoo does not answer. A misspelt name offers the closest ones.

Removed: the "Candle borders" setting, which changed nothing.

## 2.3.2 (Summon Labs' fork of ChartDesk 2.1.0)

- Search: `BTC`, `ETH`, `SOL` and `XRP` open the coin again (or the stock of that name), with its CME future right after it; `BTC1!` opens the future.
- Position calculator: contract sizes for yen Nikkei, aluminum, steel, milk, Solana and XRP futures.

## 2.3.1 (Summon Labs' fork of ChartDesk 2.1.0)

- Fixed futures search ranking: catalog futures now go ahead of Yahoo Finance's results only when the query is clearly a future (an exact `1!` label, bare root, or `=F` symbol, a query ending in `1` or `1!`, or containing `"future"`). Exact stock matches from Yahoo still stay above a bare root. For all other queries Yahoo's order is preserved and missing futures are appended after.
- Matched futures catalog names and groups at word starts only (no longer matching `"sol"` inside `"gasoline"` or `"bean"` inside `"soybean"`).
- Applied the same clearly-future rule to the command palette and offline search fallback.

## 2.3.0 (Summon Labs' fork of ChartDesk 2.1.0)

- Continuous futures tickers in TradingView `1!` notation: `ES1!`, `NQ1!`, `YM1!`, micros, Treasuries/rates, energy, metals, agriculture, livestock, softs, FX, and CME crypto futures are all shown and accepted in `1!` form across search, the command palette, the top bar, chart legend/watermark, watchlists, the watchlist table/heatmap, compare mode, and the market strip, while fetching live prices from Yahoo Finance's `=F` feeds.
- Added a **+ New section** button directly in the watchlist footer (and in the command palette) to add and immediately rename custom sections alongside Indices, Stocks, Crypto, and Futures & FX.

## 2.2.4 (Summon Labs' fork of ChartDesk 2.1.0)

- Renamed, with its own logo and six themes: Ember Gold (the default), Bone & Ink, Midnight Blue, Amethyst Night, Lantern Green and Light.
- Options Lab: it opens without a position. It used to put a Long Call near the price there by itself, again on every symbol.
- Options Lab: opened right after a change of symbol, a stock's perp keeps the stock's real options; it could show simulated ones, taking the last symbol's price for the perp's.
- Options Lab: builder, optimizer, flow and saved strategies, with American pricing.
- Options Lab prices: a stock's options always at the stock's own price and time; while the market is closed one volatility curve per expiration in place of old last trades, and cards say they are estimates; one distribution behind every % Chance; no trade that cannot exist.
- Options Lab in an open market: the Optimizer prices a trade of several options at the ask it buys at and the bid it sells at, leaves out what has nothing to gain there, and says that option quotes are 15 minutes old.
- Overnight preview: on a stock's perp, every option estimated at the perp's price for the next open, beside its value at the last close.
- Hyperliquid perpetuals, 1s and tick charts, overnight prices.
- Encrypted access from a phone or another browser on the same network.
- SEC statements and filings, company comparison, fair value, planning tools.
- 1s and tick charts stay on the latest price: trades that came while one opened could leave it at its oldest bars.
- 1s and tick charts open full, with every indicator ready: their history is made from the 1-minute prices, the live trades and prices follow it, and the two charts share what either heard.
- On a phone the chart opens clear: the chevron beside the symbol hides or shows the prices and every indicator value in one tap, and a finger on a bar shows that bar's. Small MACD values keep their digits, and 1s and tick charts have no countdown.
- Options Lab: the Builder's price marker stands between the strikes, where the price is, and the phone's header and outlooks no longer drop one button to a row of its own.
- The timeframe bar's buttons and their order are yours to choose (Settings > Chart).
- `ChartBook.exe` runs once: clicked again, also while it is still starting, it brings its window to the front, and the desktop shortcut starts it too. It starts Python directly, and a window reopened just after closing keeps its server.
- `ChartBook.exe` shows its tray icon from the start, not only once its window is closed.
- Opens on the last chart and prices at once.
- Creating a desktop shortcut works again on a PC with a leftover LIB setting.
- The desktop program is now `ChartBook.exe`.
- The whole title bar takes the theme's colour, over the black one Edge draws, changes with it at once, and is untied from the browser while the window is dragged.
- Phone: whole market chips with a snapping swipe, more room for the chart, indicator buttons on a tap, room for every indicator pane, and price labels that never overlap.
- An indicator's values sit beside its name and can be hidden, from its menu on a phone or line by line in its settings.

## 2.1.0 · Release candidate

Changes since 2.0.0 (`6aa3d66`). See the [illustrated guide](docs/Whats-new-2.1.md) for a walkthrough and [upgrade steps](docs/Whats-new-2.1.md#upgrade-from-20).

### Watchlists and screening

- Added a daily breadth bar to the active watchlist. It counts advances, unchanged symbols and declines separately, with missing data identified in the description.
- Added a shared screener for the table and heatmap. Combine symbol or company text, one preset and one numeric range. Switch views and periods without losing the selection. Changing watchlists clears the filters.
- Added presets for gainers, losers, positive week and month, above both 50-day and 200-day averages, within 5% of a 52-week high, RSI below 30, RSI above 70 and missing prices.
- Added inclusive minimum and maximum filters for price, day change, 1W, 1M, YTD, 1Y, RSI, distance from the 50-day and 200-day averages and 52-week high, P/E, yield and market cap. Percentage inputs use percentage points and cap inputs use billions.
- Added a match count, Reset, Escape handling and messages for invalid ranges and empty results. Missing values stay distinct from zero. Save and export are disabled for empty or invalid selections.
- Added **Save list** and **Open list**. Saving copies the matching symbols and flags in table order to a new, static watchlist. The original stays active until you switch.
- Added a sorted, 16-column CSV of matching rows with names, full market caps, earnings dates where available and blank cells for missing values. The action uses the rows last displayed, even while a refresh is pending.
- Reused the existing daily history across filters and views. Improved handling of stale or missing closes and wrapped history responses. Added retry feedback and stopped closed panels from continuing to repaint or poll.

### Data explorer

- Added **Data** beneath the chart, an entry in the chart export menu and palette commands to open the explorer, browse saved history and choose a local file.
- Added a snapshot of the active chart that stays fixed as the chart changes. **Chart** recaptures the series, available indicators, visible bar range, time zone, feed status and capture time.
- Added exact **In view** selection, **All** loaded rows and inclusive calendar dates. Intraday views can cover part of a day. Date inputs cover entire days in the source time convention.
- Added high, low, change and missing counts, with bar highs and lows for close series and original-unit changes for other numeric data. Empty and reversed ranges explain how to recover.
- Added a 50-row paged table, reversible preview order and a plot of any numeric column. The plot retains local peaks, troughs and missing-value gaps, spaces observations equally and supports pointer, touch, arrow keys, Home and End. An accessible readout reports the observation and value.
- Added date-range CSV and JSON downloads and TSV copy with file fallback. Exports cover every selected row in chronological order, independent of the preview. JSON includes ordered columns, source metadata, numeric cells and explicit nulls.
- Added a searchable browser history inventory with symbol, interval, extended-hours status, approximate size and raw FRED observations. Reading a copy uses local storage. Unavailable or evicted entries show a recovery message.
- Added CSV and TSV previews through a file picker and drag-and-drop. Files stay in the drawer and leave the portfolio, watchlists and history cache unchanged. Local export metadata omits the original filename and path.
- Added UTF-8 parsing with optional byte order mark, quoted fields, comma, tab and semicolon delimiters, numeric series, ISO dates, intraday times and UTC timestamps. Rows are sorted chronologically. Missing values and zero volume remain distinct.
- Added checks for malformed quoting, inconsistent widths, duplicate headers or timestamps, invalid dates, mixed time conventions, nonnumeric fields, nonfinite numbers, inconsistent OHLC bars and negative volume. Size and complexity limits are documented in the guide. Fixed final-field and trailing-newline boundary checks.
- Shared CSV parsing with the portfolio importer while preserving the existing forgiving behavior for broker files.

### Search, onboarding and layout

- **Change symbol** suggests up to eight entries from the active watchlist when empty. A leading `@` searches that list and saved history locally, returning up to 30 deduplicated results. It matches tickers, available names and known FRED titles, with exact and prefix matches first.
- Added result source labels, keyboard navigation, screen-reader announcements and a watchlist-only fallback when saved history is unavailable. Cancelled searches cannot repaint a newer query. Opening a symbol can still request new prices.
- Added first-run shortcuts for **Find a symbol**, **Screen your watchlist** and **Explore data**, plus revised explanations of optional connections and data sources.
- Improved default drawer heights for narrow screens and wrapped controls. Resizing the window preserves a manually chosen height. Aligned keyboard focus order with the visible controls and kept tooltips clear of plot and paging controls.
- Made the sidebar navigation scroll independently on short screens and kept collapse and toolbar controls reachable, including around the 900-pixel breakpoint.
- Adjusted touch dropdown sizes and contrast, preserved clock labels and corrected small chart shifts when folding indicators in WebKit. Updated responsive styles for all four themes.

### Market data, cache and reliability

- Connected optional saved FRED keys to chart and Macro requests from an unlocked local app. The local server handles the key and disallows redirects on the keyed request. Public CSV remains available without a key and as a fallback.
- Separated API and CSV cache entries and reported the selected route through `X-CD-FRED` and feed details. Improved handling of source failures, preferring usable fresh data and then the newer cached copy.
- Validated FRED dates, series headers and finite values, preserved missing observations and ordered results. Increased the public CSV timeout to 16 seconds and allowed 35 seconds for the browser’s FRED request, including fallback. Other providers retain their prior timeouts.
- Reused cached FRED observations after transient chart failures, including a change of interval. Older results show a stale status. Aborts and unknown series keep their distinct handling.
- Shared pending history reads, guarded against late responses and serialized local writes and cache clearing to prevent dropped completions or old writes restoring cleared records.
- Overlapped independent 20-symbol sparkline batches for requests of up to 100 symbols, with one extra worker shared across the app. Preserved input order, per-batch cache reuse and failure reporting. Failed requests stop further scheduling.
- Added structural checks for Yahoo chart, sparkline and quote responses. Malformed success responses can no longer replace a valid cached copy just because the HTTP status is 200.
- Increased the minimum local server connection backlog to 64 to handle simultaneous browser starts on Python versions with small default queues.

### Local files, launchers and maintenance

- Strengthened static-file checks for custom data folders, including case variants, aliases, resolved ancestor directories and directory index files.
- Corrected Windows shortcut path construction across host systems. Restored executable permissions for the macOS and Linux starter scripts.
- Isolated launcher test processes and simulated desktop alerts, compared macOS launcher arguments after shell parsing, and made browser checks more robust to locale and stored access state.
- Expanded regression coverage for the screener, data selection, export, file parsing, plot gaps, local search, history inventory, cache ordering, FRED sources, upstream validation, parallel batches, directory handling and responsive layouts.
- Set the server version to 2.1.0. Updated both READMEs, added this changelog, an [illustrated guide](docs/Whats-new-2.1.md) and an [example CSV](docs/example-series.csv). The original PDF manual and showcase remain the 2.0 reference. No new runtime dependency or required API key was added.
