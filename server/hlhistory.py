# Local addition: the perps' own price history. Hyperliquid keeps only the latest 5000 candles of each interval (3.5 days of
# 1m), so the 1m candles of every perp on a watchlist are saved to <data folder>/hl-history.db as they come
# (about 30 MB a year each) and put in front of Hyperliquid's (server/hyperliquid.py); 3m to 4h are built from them.
# Saved as Hyperliquid sent them (a split is applied when they are read), complete minutes only. A run starts where the
# last one stopped, so nothing is missed while ChartDesk is opened at least every three days.
import os
import sqlite3
import threading

from .storage import read_json_file

EVERY_S = 900
FIRST_S = 5
MIN = 60
HOLE_S = 3600          # saved minutes further apart than this: ChartDesk was closed too long in between


class History:
    def __init__(self, folder):
        self.folder = folder
        self.path = os.path.join(folder, "hl-history.db")
        self._lock = threading.Lock()
        self._db = None

    def _open(self):
        if self._db is None:
            os.makedirs(self.folder, exist_ok=True)
            db = sqlite3.connect(self.path, check_same_thread=False, timeout=10)
            db.executescript("""
                CREATE TABLE IF NOT EXISTS coins(id INTEGER PRIMARY KEY, name TEXT UNIQUE);
                CREATE TABLE IF NOT EXISTS bars(coin INTEGER, m INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL,
                                                PRIMARY KEY(coin, m)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS splits(coin TEXT, day INTEGER, at INTEGER, PRIMARY KEY(coin, day));
            """)
            self._db = db
        return self._db

    def close(self):
        with self._lock:
            if self._db is not None:
                self._db.close()
                self._db = None

    def _query(self, sql, args):
        if self._db is None and not os.path.exists(self.path):
            return []                          # nothing saved yet: reading makes no file
        with self._lock:
            return self._open().execute(sql, args).fetchall()

    def save(self, coin, rows, now):
        """Keep the complete 1m candles of `rows` (Hyperliquid's dicts). Returns how many."""
        put = [(int(r["t"]) // 60000, float(r["o"]), float(r["h"]), float(r["l"]), float(r["c"]), float(r["v"]))
               for r in rows if int(r["t"]) // 1000 + MIN <= now]
        if not put:
            return 0
        with self._lock:
            db = self._open()
            with db:
                db.execute("INSERT OR IGNORE INTO coins(name) VALUES(?)", (coin,))
                cid = db.execute("SELECT id FROM coins WHERE name=?", (coin,)).fetchone()[0]
                db.executemany("INSERT OR REPLACE INTO bars VALUES(?,?,?,?,?,?,?)", [(cid, *p) for p in put])
        return len(put)

    def last(self, coin):
        """The newest saved minute (epoch seconds), or None."""
        r = self._query("SELECT MAX(m) FROM bars WHERE coin=(SELECT id FROM coins WHERE name=?)", (coin,))
        return r[0][0] * MIN if r and r[0][0] is not None else None

    def newest_before(self, coin, before):
        r = self._query("SELECT MAX(m) FROM bars WHERE coin=(SELECT id FROM coins WHERE name=?) AND m<?",
                        (coin, int(before) // MIN))
        return r[0][0] * MIN if r and r[0][0] is not None else None

    def bars(self, coin, step, start, end):
        """Saved candles of `step` seconds that begin in [start, end), as Hyperliquid's dicts. A bar cut short by a hole
        (or by the start of the saving) is left out."""
        lo = -(-max(0, int(start)) // step) * step
        rows = self._query("SELECT m,o,h,l,c,v FROM bars WHERE coin=(SELECT id FROM coins WHERE name=?) AND m>=? AND m<? "
                           "ORDER BY m", (coin, lo // MIN, -(-int(end) // step) * step // MIN))
        out, cur, prev = [], None, None

        def done(nxt):
            whole_end = cur["last"] + MIN >= cur["at"] + step or (nxt is not None and nxt - cur["last"] < HOLE_S)
            if cur["whole"] and whole_end:
                out.append({"t": cur["at"] * 1000, "o": cur["o"], "h": cur["h"], "l": cur["l"], "c": cur["c"], "v": cur["v"]})
        for m, o, h, l, c, v in rows:
            t = m * MIN
            at = t // step * step
            if cur is None or cur["at"] != at:
                if cur is not None:
                    done(t)
                cur = {"at": at, "o": o, "h": h, "l": l, "c": c, "v": v, "last": t,
                       "whole": t == at or (prev is not None and t - prev < HOLE_S)}
            else:
                cur.update(h=max(cur["h"], h), l=min(cur["l"], l), c=c, v=cur["v"] + v, last=t)
            prev = t
        if cur is not None:
            done(None)
        return [b for b in out if b["t"] < end * 1000]

    # a split's rebase moment, found once: Hyperliquid's hourly candles around it are gone after 5000 hours
    def split_at(self, coin, day):
        r = self._query("SELECT at FROM splits WHERE coin=? AND day=?", (coin, int(day)))
        return r[0][0] if r else None

    def keep_split(self, coin, day, at):
        with self._lock:
            db = self._open()
            with db:
                db.execute("INSERT OR REPLACE INTO splits VALUES(?,?,?)", (coin, int(day), int(at)))


def watched(folder):
    """Every symbol on the saved watchlists."""
    try:
        doc = read_json_file(os.path.join(folder, "userdata.json"))
    except (OSError, ValueError):
        return []
    out = []
    for w in (doc.get("watchlists") if isinstance(doc, dict) else None) or []:
        for s in (w.get("sections") if isinstance(w, dict) else None) or []:
            for sym in (s.get("symbols") if isinstance(s, dict) else None) or []:
                if isinstance(sym, str) and sym not in out:
                    out.append(sym)
    return out


class Recorder:
    """The background saving (start-server.py starts it): the watchlists' perps now and every EVERY_S."""

    def __init__(self, hl, folder, log=None):
        self.hl, self.folder, self.log = hl, folder, log or (lambda line: None)
        self._stop = threading.Event()

    def start(self):
        threading.Thread(target=self._run, name="hl-history", daemon=True).start()

    def stop(self):
        self._stop.set()

    def _run(self):
        wait = FIRST_S
        while not self._stop.wait(wait):
            wait = EVERY_S
            self.once()

    def once(self):
        saved = 0
        for sym in watched(self.folder):
            if self._stop.is_set():
                break
            try:
                saved += self.hl.record(sym)
            except Exception as e:                     # one perp, or no network: the next run starts where this one was
                self.log(f"[hl-history] {sym}: {type(e).__name__}: {e}")
        return saved
