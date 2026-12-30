<div align="center">

<img src="images/logo.png" width="96" alt="ChartBook logo">

# ChartBook

**Charts, options analysis, perpetuals, research and a portfolio in one app that runs on your own computer.**

![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-3776AB?logo=python&logoColor=white)
![No install step](https://img.shields.io/badge/pip%20%2F%20npm%20install-not%20needed-success)
![Lightweight Charts 5.3.0](https://img.shields.io/badge/charts-Lightweight%20Charts%205.3.0-2962FF)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-informational)
![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)

<img src="images/chart.png" alt="ChartBook in the Ember Gold theme: NVDA with Supertrend, RSI, MACD Crossover and the watchlist">

</div>

Look at a chart, find an options trade that fits your view, and check the company's filings, all in one window. ChartBook has no account, no telemetry and no paid tier, and everything you save stays in a folder on your disk.

It is a fork of [ChartDesk](https://github.com/0xh0ll0w/ChartDesk) 2.1.0 by 0xh0ll0w, with an options lab, live perpetuals, 1-second and tick charts, SEC research and encrypted access from your phone added.

[Start](#start) · [Options Lab](#options-lab) · [Overnight preview](#overnight-preview) · [Charts](#charts) · [Phone](#phone) · [Research](#research-and-planning) · [Themes](#themes) · [Data sources](#data-sources)

## Start

You need [Python](https://www.python.org/downloads/) 3.9 or newer. There is nothing else to install.

**Windows:** download the zip from [the latest release](https://github.com/summonlabs/chartbook/releases/latest), extract it, and double-click `ChartBook.exe`.

**Any system:** get the code, then start it as the table shows.

```
git clone https://github.com/summonlabs/chartbook
```

| System | Start it with |
|---|---|
| Windows | Double-click `Start Chartbook (Windows).vbs` |
| macOS | In Terminal, type `sh `, drag in `Start Chartbook (Mac).command`, press Return |
| Linux | `sh start.sh` |
| Any | `python start-server.py`, then open the address it prints |

`ChartBook.exe` is a small launcher with a tray icon and a title bar in your theme's colours. To build it from the code:

```
powershell -NoProfile -File tools\build-exe.ps1
```

## Options Lab

<img src="images/options-lab.png" alt="The Optimizer: bullish strategies for SNDK, each with its return, chance of profit, risk and payoff chart">

**Optimizer.** Pick one of six outlooks, a target price and an expiration. Slide between the highest return and the highest chance of profit, and each card shows the return, chance, risk and breakeven of one strategy.

- While the market is open, a trade of several options is priced at what you would pay or receive: bought at the ask, sold at the bid.
- Prices that cannot exist, and trades with nothing to gain at those prices, are left out.
- Yahoo's option quotes are 15 minutes old, and the header says so.

<img src="images/options-builder.png" alt="The Builder: profit and loss of a cash-secured put by stock price and date">

**Builder.** Start from 37 strategies or add your own legs. See profit and loss by price and date as a table or a graph, and move the strikes, volatility and range.

**Flow.** Contracts with unusual volume against open interest, premium by side, dealer gamma by strike, call and put walls, max pain, and a scan of your watchlist. It is estimated from Yahoo's option chains; the side of a trade is inferred from its last price against the bid and ask.

American options are priced with Bjerksund-Stensland (2002), including the Greeks and implied volatility.

## Overnight preview

<img src="images/overnight-preview.png" alt="Overnight preview: SNDK options estimated at the price of SNDK's perpetual while the stock market is closed">

Some stocks have a perpetual on Hyperliquid that trades around the clock. While the stock market is closed, open one (`SNDKUSDC.P`, for example) and switch the Options Lab to **Overnight preview**. Every option is estimated again at the perpetual's price, and each card shows its value at the last close beside its estimated value at the next open.

## Charts

<img src="images/one-second.png" alt="A 1-second chart of SNDK with VWAP, Supertrend, RSI and Williams Vix Fix">

- **1-second and tick charts** open full, with every indicator ready. Their history is made from 1-minute prices, and live prices carry on from there.
- **Perpetuals from Hyperliquid** sit beside stocks, ETFs, indices, futures, currencies and crypto.
- **After-hours, pre-market and overnight moves** show in the watchlist and under the price.
- **Your timeframe bar:** choose its buttons and their order in Settings > Chart.
- **More indicators:** Supertrend with signals, Cumulative Volume Delta, MACD Crossover and Williams Vix Fix.

From ChartDesk come 29 indicators, 18 drawing tools, 11 chart types, four synced charts, up to 200 alerts, a portfolio with lot accounting, a macro dashboard, financials, news, a calendar, notes, a screener and a data explorer.

## Phone

<img src="images/phone.png" alt="ChartBook on a phone: a chart, the watchlist and the Optimizer">

Turn on **Remote access** in Settings and open the address on your phone, on the same Wi-Fi. Your phone shows a six-digit number; type it into ChartBook on the PC once to link the two. Traffic is encrypted end to end with X25519 and ChaCha20-Poly1305, and the server listens on your private network only while this is on.

## Research and planning

- Ten years and more of statements from SEC EDGAR, company comparisons, fair value, filings and insider trades.
- Alerts for new filings of the companies you follow.
- Target weights, stress tests and net worth beside the portfolio.

## Themes

<img src="images/themes.png" alt="The six themes: Ember Gold, Bone & Ink, Midnight Blue, Amethyst Night, Lantern Green and Light">

Ember Gold (the default), Bone & Ink, Midnight Blue, Amethyst Night, Lantern Green and Light. Every theme meets WCAG AA contrast in all three up/down colour schemes, and **Use per-view themes** in Settings > Appearance gives the chart, Settings and each side tab a theme of its own.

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
- **Supertrend** (KivancOzbilgic), **Cumulative Volume Delta** (Ankit_1618), **MACD Crossover** (HPotter) and **CM_Williams_Vix_Fix** (ChrisMoody) are ported from their authors' TradingView scripts, under the Mozilla Public License 2.0.

ChartBook is free software under the [GNU Affero General Public License, version 3](LICENSE.txt), as ChartDesk is. It comes with no warranty. See [THIRD-PARTY.txt](THIRD-PARTY.txt).

See [CHANGELOG.md](CHANGELOG.md) for what changed in 2.2.4.
