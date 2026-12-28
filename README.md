<div align="center">

<img src="images/logo.png" width="96" alt="ChartBook logo">

# ChartBook

**Charts, options analysis, perpetuals, research and a portfolio in one app that runs on your own computer.**

![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-3776AB?logo=python&logoColor=white)
![No install step](https://img.shields.io/badge/pip%20%2F%20npm%20install-not%20needed-success)
![Lightweight Charts 5.3.0](https://img.shields.io/badge/charts-Lightweight%20Charts%205.3.0-2962FF)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-informational)
![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)

</div>

ChartBook is a fork of [ChartDesk](https://github.com/0xh0ll0w/ChartDesk) 2.1.0 by 0xh0ll0w. It keeps that app's base and adds an options lab, live perpetuals, second and tick charts, SEC research and encrypted access from your phone. There is no account, no telemetry and no paid tier. Your data stays in a folder on your disk.

## Start

You need Python 3.9 or newer. Nothing else is installed.

```
git clone https://github.com/summonlabs/chartbook
```

| System | Start it with |
|---|---|
| Windows | Double-click `Start Chartbook (Windows).vbs` |
| macOS | In Terminal, type `sh `, drag in `Start Chartbook (Mac).command`, press Return |
| Linux | `sh start.sh` |
| Any | `python start-server.py`, then open the address it prints |

On Windows you can also build a small native launcher, `ChartBook.exe`. It adds a tray icon and shows the day's change in colour in the title bar:

```
powershell -NoProfile -File tools\build-exe.ps1
```

## What ChartBook adds

### Options Lab

Opens in the sidebar or full screen.

- **Build:** multi-leg strategies from 37 templates, with a profit and loss table by price and date, a payoff chart, and sliders for range, volatility and date.
- **Optimizer:** pick a view from very bearish to very bullish and a target price. It ranks strategies between highest return and highest chance of profit. Default targets are one or two implied moves, `spot × IV × √(days / 365)`.
- **Flow:** contracts with unusual volume against open interest, premium by side, dealer gamma by strike, call and put walls, max pain, and a scan of your watchlist.
- **Chance of profit and expected value** are shown for every strategy.
- American options are priced with Bjerksund-Stensland (2002), including the Greeks and implied volatility.

Flow is estimated from Yahoo's option chains, not from a trade-by-trade feed. The side of a trade is inferred from the last price against the bid and ask.

### Charts

- Hyperliquid perpetuals (`SNDKUSDC.P`, `BTCUSDC.P`) beside stocks, ETFs, indices, futures, currencies and crypto.
- `1s` and tick charts. They build up from the moment you open them. Perpetuals and Coinbase pairs get live trades; other symbols follow Yahoo's quotes.
- After-hours, pre-market and overnight moves in the watchlist and under the price.
- Indicator values on the price scale, line by line, and custom indicators such as CVD, MACD Crossover and Williams Vix Fix.
- The app opens on your last chart and prices at once, then updates them.

### Phone and other browsers

Turn on **Remote access** in Settings and open the address on your phone on the same Wi-Fi. Type the six-digit number your phone shows in ChartBook on the PC to link it. Traffic is encrypted end to end with X25519 and ChaCha20-Poly1305. The server listens on your private network address only while this is on.

### Research and planning

- Ten years and more of statements from SEC EDGAR, company comparisons, fair value, filings and insider trades.
- Alerts for new filings of the companies you follow.
- Target weights, stress tests and net worth beside the portfolio.

### Themes

Six built-in themes: Ember Gold (default), Bone & Ink, Midnight Blue, Amethyst Night, Lantern Green and Light. Turn on **Use per-view themes** in Settings > Appearance to pick a separate theme for Chart, Settings and every right-rail tab (including Research, now on the right rail). Every theme meets WCAG AA contrast across all three up/down colour schemes.

## What it already had

29 indicators, 18 drawing tools, four synced charts, 11 chart types, up to 200 alerts, a portfolio with lot accounting, a macro dashboard, financials, news, a calendar, notes, a screener and a data explorer. [CHANGELOG.md](CHANGELOG.md) has the history.

## Data sources

| Source | Used for |
|---|---|
| Yahoo Finance (unofficial, some exchanges delayed) | Prices, options, financials, news |
| Hyperliquid | Perpetuals |
| Coinbase Exchange | Live crypto trades |
| SEC EDGAR | Statements, filings, insider trades |
| FRED | Macro series |
| Telegram (optional, your own bot) | Alert messages |

ChartBook is not affiliated with any of them, with TradingView or with OptionStrat. It is not financial advice.

## Your data

Everything is saved in `userdata/`: settings, lists, drawings, portfolio, alerts, notes and any keys you add. The server answers only on `127.0.0.1` unless you turn on Remote access, and a browser must be unlocked once before it can read your data.

## Tests

```
node tests/run.mjs
node tools/contrast.mjs
python tools/make_icons.py --check
python tests/server_test.py
python tests/launch_test.py
python tests/desktop_test.py
python tests/hyperliquid_test.py
python tests/lan_crypto_test.py
python tests/sec_test.py
```

## Credits and licence

- **[ChartDesk](https://github.com/0xh0ll0w/ChartDesk) 2.1.0**, Copyright (C) 2026 0xh0ll0w, is the base of this app. ChartBook is a modified version of it, changed by Summon Labs since December 2026.
- **[TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) 5.3.0**, Copyright (c) TradingView, Inc., draws the charts, under the Apache License 2.0.

ChartBook is free software under the [GNU Affero General Public License, version 3](LICENSE.txt), as ChartDesk is. It comes with no warranty. See [THIRD-PARTY.txt](THIRD-PARTY.txt).
