# Local addition: the perps' own price history. Hyperliquid keeps only the latest 5000 candles of each interval (3.5 days of
# 1m), so the 1m candles of every perp on a watchlist are saved to <data folder>/hl-history.db as they come
# (about 30 MB a year each) and put in front of Hyperliquid's (server/hyperliquid.py); 3m to 4h are built from them.
# Saved as Hyperliquid sent them (a split is applied when they are read), complete minutes only. A run starts where the
# last one stopped, so nothing is missed while Chartbook is opened at least every three days.
# The file is optional: while it cannot be read (locked by another program, a full disk) the charts show Hyperliquid's own
# candles, and one that is not a database any more is moved aside (hl-history.corrupt-<time>.db) and begun again.
import math
import os
import sqlite3
import threading
import time

from .storage import read_json_file

EVERY_S = 900
FIRST_S = 5
MIN = 60
HOLE_S = 3600          # saved minutes further apart than this: Chartbook was closed too long in between
BUSY_S = 2             # how long a statement waits for another program's lock
RETRY_S = 15           # a file that could not be read is left alone this long: a chart's several reads wait once, not each


def _row(r):
    """(minute, o, h, l, c, v) of one of Hyperliquid's candle dicts, or None: not five finite numbers."""
    try:
        m, vals = int(r["t"]) // 60000, tuple(float(r[k]) for k in "ohlcv")
    except (KeyError, TypeError, ValueError, OverflowError):
        return None
    return (m, *vals) if all(map(math.isfinite, vals)) else None


def _damaged(e):
    """Is it the file itself ("file is not a database", "disk image is malformed")? sqlite3 raises a plain DatabaseError
    for those; a lock, a full disk or a wrong statement is one of its subclasses."""
    return type(e) is sqlite3.DatabaseError


class History:
    def __init__(self, folder, log=None):
        self.folder = folder
        self.path = os.path.join(folder, "hl-history.db")
        self.log = log or (lambda line: None)
        self._lock = threading.Lock()
        self._db = None
        self._retry_at = float("-inf")         # time.monotonic() before which nothing is read (RETRY_S)

    def _open(self):
        if self._db is None:
            os.makedirs(self.folder, exist_ok=True)
            db = sqlite3.connect(self.path, check_same_thread=False, timeout=BUSY_S)
            try:
                db.executescript("""
                    CREATE TABLE IF NOT EXISTS coins(id INTEGER PRIMARY KEY, name TEXT UNIQUE);
                    CREATE TABLE IF NOT EXISTS bars(coin INTEGER, m INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL,
                                                    PRIMARY KEY(coin, m)) WITHOUT ROWID;
                    CREATE TABLE IF NOT EXISTS splits(coin TEXT, day INTEGER, at INTEGER, PRIMARY KEY(coin, day));
                """)
            except sqlite3.Error:
                db.close()                     # an open handle would keep Windows from moving the file
                raise
            self._db = db
        return self._db

    def _shut(self):
        db, self._db = self._db, None
        if db is not None:
            try:
                db.close()
            except sqlite3.Error:
                pass

    def _move_aside(self):
        """The damaged file (and what SQLite keeps beside it) out of the way, so that the next _open begins a new one."""
        self._shut()
        aside = os.path.join(self.folder, time.strftime("hl-history.corrupt-%Y%m%d-%H%M%S.db"))
        os.replace(self.path, aside)
        for end in ("-journal", "-wal", "-shm"):
            if os.path.exists(self.path + end):
                os.replace(self.path + end, aside + end)
        self.log(f"[hl-history] {self.path} is damaged: moved to {aside}, a new one is begun")

    def _run(self, work):
        """work(db) under the lock; a damaged file is moved aside and the work done again on the new one."""
        with self._lock:
            try:
                return work(self._open())
            except sqlite3.DatabaseError as e:
                if not _damaged(e):
                    raise
                self._move_aside()
                return work(self._open())

    def close(self):
        with self._lock:
            self._shut()

    def _query(self, sql, args):
        if self._db is None and not os.path.exists(self.path):
            return []                          # nothing saved yet: reading makes no file
        if time.monotonic() < self._retry_at:
            return []
        try:
            return self._run(lambda db: db.execute(sql, args).fetchall())
        except (sqlite3.Error, OSError) as e:  # as if nothing were saved: a chart never fails for it
            self._retry_at = time.monotonic() + RETRY_S
            self.log(f"[hl-history] not read: {type(e).__name__}: {e}")
            return []

    def save(self, coin, rows, now):
        """Keep the complete 1m candles of `rows` (Hyperliquid's dicts; one without five finite numbers is left out).
        Returns how many. Raises while the file cannot be written (the Recorder's next run starts where this one did)."""
        put = [p for p in map(_row, rows) if p is not None and p[0] * MIN + MIN <= now]
        if not put:
            return 0

        def work(db):
            with db:
                db.execute("INSERT OR IGNORE INTO coins(name) VALUES(?)", (coin,))
                cid = db.execute("SELECT id FROM coins WHERE name=?", (coin,)).fetchone()[0]
                db.executemany("INSERT OR REPLACE INTO bars VALUES(?,?,?,?,?,?,?)", [(cid, *p) for p in put])
        self._run(work)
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
        for m, *vals in rows:
            if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in vals):
                continue                       # (saved before save() checked: SQLite keeps a NaN as NULL)
            o, h, l, c, v = vals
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
        def work(db):
            with db:
                db.execute("INSERT OR REPLACE INTO splits VALUES(?,?,?)", (coin, int(day), int(at)))
        try:
            self._run(work)
        except (sqlite3.Error, OSError) as e:  # found again at the next look (a chart is waiting for this one)
            self.log(f"[hl-history] split of {coin} not saved: {type(e).__name__}: {e}")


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
