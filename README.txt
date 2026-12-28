Chartbook
=========

Chartbook shows stock, ETF, index, crypto, futures and currency charts, with a watchlist,
indicators, drawings, alerts, a portfolio and notes. It runs on your own computer: a small local
server (Python) and the app in your browser or in its own window.

What Chartbook includes
-----------------------
Options Lab (Builder, Optimizer, Flow and Saved strategies, with Bjerksund-Stensland 2002
American pricing), Hyperliquid perpetuals, 1s and tick charts, SEC EDGAR statements and filings,
encrypted remote access for your phone or another browser (paired once with a six-digit code),
and six themes: Ember Gold (the default), Bone & Ink, Midnight Blue, Amethyst Night,
Lantern Green and Light.
See README.md for the full overview and CHANGELOG.md for history.

Quick start
-----------
1. Install Python 3.9 or newer from https://www.python.org/downloads/ (Windows: tick "Add python.exe to PATH").
2. Unzip this Chartbook folder anywhere you like, for example into Documents.
3. Windows: double-click "Start Chartbook (Windows).vbs".
   Mac: 1. Open Terminal. 2. Type  sh  (with a space). 3. Drag the starter file
   "Start Chartbook (Mac).command" into the window and press Return.
   Linux: in Terminal, in this folder, run   sh start.sh
   That one file is all: there is nothing else to run.

Chartbook then opens in its own window (Microsoft Edge or Google Chrome with no address bar, or
your default browser) at http://127.0.0.1:8086/. A short welcome in the corner explains the rest
(keys are optional: "Skip, I'll do this later"). Close it with Done or its X; Settings > About >
"Show the welcome again" brings it back.

Next time, start it the same way, or use "Get the desktop app" (the screen-with-an-arrow button in
the top bar): it makes a desktop shortcut on Windows and Linux, or adds Chartbook to the
Applications folder on a Mac. The shortcut or app starts the server by itself when it is not
running. Once it is made, the button leaves the top bar of Chartbook's own window; Settings (the
gear) > About > "Get the desktop app" opens the same dialog, which is also where you remove it.
(Opened in an ordinary browser tab, the dialog can also install Chartbook from the browser.)

On a Mac
--------
- Use Python from python.org (the "macOS 64-bit universal2 installer"). When the installer has
  finished, open Applications > Python 3.x and double-click "Install Certificates.command" once.
  Without that step this Python cannot open secure web addresses and Chartbook shows no prices.
  ("Start Chartbook (Mac).command" says so when it notices.)
- To start Chartbook ("How to start on Mac.txt" in this folder shows the same):
    1. Open Terminal (Cmd+Space, type Terminal, Return).
    2. Type  sh  (with a space).
    3. Drag the starter file "Start Chartbook (Mac).command" into the window and press Return.
  Chartbook opens in its own window; Terminal says when you can close it. This works however the
  folder got to the Mac (Google Drive, email, USB). (Double-clicking the starter works only while
  it keeps its "runnable" mark, which Google Drive and email often remove.)
- Then, in Chartbook, "Get the desktop app" > "Add to Applications". macOS may ask once whether to
  open it: choose Open.

On Windows
----------
- "Start Chartbook (Windows).vbs" may show as "Start Chartbook (Windows)" (a script file). It is the only file to click.
  If nothing seems to happen, use launch\Chartbook.bat instead: it does the same in a console window
  and shows the server's messages.

What data Chartbook uses
------------------------
- Prices, charts, quotes, options, news and company figures come from Yahoo Finance's public web
  pages. This is not an official Yahoo service: data can be delayed (some exchanges by 10-20
  minutes), incomplete or wrong. Perpetual futures come from Hyperliquid's public API and
  WebSocket, live crypto trades from Coinbase's public feed, company statements and filings from
  SEC EDGAR, and macro series from FRED (Federal Reserve Bank of St. Louis). None of them needs an
  account or a key.
- Ordinary search terms and symbols used for quotes can reach Yahoo. In Change symbol, an
  @ lookup stays local. Opening a result can refresh its chart. File previews stay on this device.
  Chartbook has no account, analytics or advertising and never places orders.
- Nothing in Chartbook is financial advice.
- Keys are optional: Settings > Keys & connections. A Telegram bot of your own lets alerts reach
  your phone. A FRED key enables the optional API with public CSV fallback. A saved key lives here and
  is sent only to the service it belongs to.

What is stored, and where
-------------------------
Everything stays on this computer:
- In this folder, userdata\ (created when you first use Chartbook):
    userdata.json   your watchlists, settings, drawings, indicators, layouts, alerts, portfolio
                    and notes
    backups\        automatic copies (one a day, before an import or a reset, and when two
                    windows changed the same data)
    keys.json       only if you add a key (Settings > Keys & connections)
    access-token    the secret that lets your own browser, and no other program or user of this
                    computer, read and save this data; Chartbook makes it, do not share it
    server.log      the server's messages, when it was started without a console window
  Settings > Data & backup > Export backup saves it all as one file (your keys only if you tick
  "Include keys"); Import backup reads such a file, on this computer or another one.
- In your browser, for the address http://127.0.0.1:8086: a copy of the same data and a cache of
  price history, so charts open quickly. (Started on another port, the browser keeps a separate
  copy for that address.)
- Only if you used "Get the desktop app": the Chartbook shortcut on the Desktop (and in the Start
  menu if you ticked it) on Windows; ~/Applications/Chartbook.app, its link on the Desktop and its
  log folder ~/Library/Logs/Chartbook on a Mac; Chartbook.desktop on the Desktop (and in
  ~/.local/share/applications) on Linux; or the app your browser installed.

Stopping Chartbook
------------------
Closing the window leaves the small server running in the background (it uses almost nothing).
To stop it, in Chartbook: Settings (the gear) > About > "Stop Chartbook", or the command palette
(Ctrl+K) > "Stop Chartbook (shut down its local server)". It asks once, saves your changes and
stops the server; every open Chartbook window then says how to start it again (Windows: the
desktop shortcut or "Start Chartbook (Windows).vbs"; Mac: Chartbook in Applications if you added it, or
"Start Chartbook (Mac).command"; Linux: the desktop shortcut or sh start.sh) and reloads by itself once it is back.
Without the app: if you started it with launch\Chartbook.bat or "sh start.sh --console", closing
that window stops it; otherwise Windows, Task Manager > end "Python" / "pythonw.exe" (the one
running start-server.py), or restart Windows; Mac or Linux, in Terminal: pkill -f start-server.py
(or restart).

Removing everything
-------------------
1. If you used "Get the desktop app": open Chartbook, Settings (the gear) > About > "Get the
   desktop app" > "Remove shortcut" ("Remove from Applications" on a Mac). If your browser
   installed Chartbook, uninstall it there (Edge: edge://apps, Chrome: chrome://apps, right-click
   Chartbook).
2. Stop the server (above).
3. Delete this Chartbook folder. That deletes userdata\ with everything you saved and your keys.
4. Optional: in your browser's settings, delete the site data of 127.0.0.1 (the cached copy), and on
   a Mac the folder ~/Library/Logs/Chartbook.
Chartbook installs nothing else and changes no system settings.

More
----
README.md           overview, Options Lab, themes, remote access and test commands
CHANGELOG.md        complete history of changes
launch\README.txt   the launchers' options (another port, another data folder, starting with
                    Windows); the Mac starter and start.sh take the same options
LICENSE.txt         Chartbook's licence: the GNU Affero General Public License, version 3
                    (free software; no warranty)
THIRD-PARTY.txt     the chart library Chartbook uses (TradingView Lightweight Charts, Apache
                    License 2.0), the authors of the ported indicators and the data sources
