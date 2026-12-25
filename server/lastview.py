# Local: what the last window showed (userdata/lastview.json), so the next one, in any browser, opens on it at
# once and then brings it up to date: the layout's charts (their bars), the watchlist's and the market strip's
# prices with their small lines, and the symbols its quote call asked (App.warm_start asks them as the server
# starts). A cache: never in a backup or an export, and an unreadable file is an empty one.
# /api/lastview (server/store_routes.py, behind the data folder's token): GET, PUT, DELETE.
import json
import os
import threading

from .storage import StoreError, atomic_write

FILE = "lastview.json"
MAX_BYTES = 8 * 1024 * 1024
KEEP_CHARTS = 4                 # charts kept from earlier windows' views besides the ones just sent
MAX_ASK = 2000


class LastView:
    def __init__(self, directory):
        self.path = os.path.join(directory, FILE)
        self._lock = threading.Lock()

    def read(self):
        """The stored document's bytes (b"{}" when there is none, or it cannot be read)."""
        try:
            with open(self.path, "rb") as f:
                data = f.read(4 * MAX_BYTES)
            return data if isinstance(json.loads(data), dict) else b"{}"
        except (OSError, ValueError):
            return b"{}"

    def write(self, body):
        """Store a window's document. Its charts join the ones held (the same key is replaced)."""
        try:
            doc = json.loads(body)
        except (ValueError, RecursionError):
            doc = None
        if not isinstance(doc, dict) or not all(isinstance(doc.get(k, {}), dict) for k in ("charts", "rows", "extras")):
            raise StoreError(400, "bad_request", "not a last-view document")
        with self._lock:
            new = doc.get("charts") or {}
            old = json.loads(self.read()).get("charts")
            kept = {k: v for k, v in (old if isinstance(old, dict) else {}).items() if k not in new}
            room = max(0, KEEP_CHARTS - len(new))
            doc["charts"] = {**dict(list(kept.items())[len(kept) - min(room, len(kept)):]), **new}
            atomic_write(self.path, json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
        return {"ok": True}

    def clear(self):
        with self._lock:
            try:
                os.remove(self.path)
            except FileNotFoundError:
                pass
        return {"ok": True}

    def ask(self):
        """The symbols the last window's quote call asked, as it wrote them ("" when unknown)."""
        ask = json.loads(self.read()).get("ask")
        return ask if isinstance(ask, str) and len(ask) <= MAX_ASK else ""
