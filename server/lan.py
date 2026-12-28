# Tephra-style encrypted LAN & phone access (zero dependencies, pure stdlib).
#
# - Secondary ChartbookServer bound strictly to the active private LAN IPv4 (never 0.0.0.0)
# - Serves the static app shell over plain http://<lan-ip>:<port> (no phone cert headaches)
# - Every /api/* and /yahoo/* call must travel through POST /api/lan/hello + POST /api/lan/sealed
#   using ephemeral X25519 + ChaCha20-Poly1305 (server/lan_crypto.py)
# - Unlinked devices generate a persistent 48-hex key locally; the server stores ONLY SHA-256(key)
#   and issues a 6-digit OTP (120 s TTL) that the user enters on the PC to admit the device.
# - Host-only dangerous routes (/api/shutdown, /api/desktop-shortcut, /api/open-link, /api/window,
#   /api/lan/*) are strictly forbidden over LAN even for paired devices.
import base64
import ctypes
import functools
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import traceback

from .lan_crypto import LineBook
from .storage import atomic_write, read_json_file

LAN_FILE = "lan.json"
HELLO_PATH = "/api/lan/hello"
SEALED_PATH = "/api/lan/sealed"
ADMIN_PREFIX = "/api/lan/"
LAN_PATHS = frozenset({
    HELLO_PATH,
    SEALED_PATH,
    "/api/lan/status",
    "/api/lan/config",
    "/api/lan/admit",
    "/api/lan/reject",
    "/api/lan/forget",
    "/api/lan/firewall",
})
HOST_ONLY_PREFIXES = ("/api/shutdown", "/api/desktop-shortcut", "/api/open-link", "/api/window", "/api/access/", "/api/lan/")

KEY_RE = re.compile(r"^[0-9a-fA-F]{48}$")
CODE_RE = re.compile(r"\A[0-9]{6}\Z")    # not \d: compare_digest takes ASCII only
GOOD_FOR_S = 120
MAX_KNOCKS = 20
MAX_KNOCKS_PER_IP = 4       # one address never takes every place
REFUSED_FOR_S = 300         # "Don't link": the device gets no new number for this long
LITTLE_BODY = 2048          # sealed request of a device not linked: a knock or a poll is some 200 to 500 bytes
LARGE_BODY = 16 * 1024 * 1024
UNLINKED_BURST = 60         # requests of an address not linked: this many at once (an opening page),
UNLINKED_PER_S = 8.0        # then this many a second (the waiting page asks every 2 s)
PORT_TRIES = 10
WATCH_S = 5.0               # how often the address of this PC is looked at while LAN access is on
RETRY_S = 30.0              # not listening and nothing changed: looked at in full this often


def is_lan_path(path):
    return path in LAN_PATHS


def is_host_only_path(path):
    return any(path == p or path.startswith(p) for p in HOST_ONLY_PREFIXES)


def device_hash(key_hex):
    return hashlib.sha256(key_hex.lower().encode("ascii")).hexdigest()


def device_kind(agent):
    a = agent or ""
    for needle, label in (
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android device"),
        ("Windows", "Windows PC"),
        ("Macintosh", "Mac or iPad"),
        ("Linux", "Linux PC"),
    ):
        if needle in a:
            return label
    return "Unknown device"


def _is_private_ipv4(text):
    try:
        ip = ipaddress.IPv4Address(str(text).strip())
        return ip.is_private and not ip.is_loopback and not ip.is_link_local and not ip.is_unspecified
    except ValueError:
        return False


def _ps(script, timeout=8):
    res = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True, text=True, timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return (res.stdout or "").strip()


def _is_windows_admin():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except (AttributeError, OSError):
        return False


def _ps_encoded(script):
    """`script` for powershell.exe -EncodedCommand: no quoting to go wrong on the way there."""
    return base64.b64encode(script.encode("utf-16-le")).decode("ascii")


def _run_as_admin(program, args, wait_ms=15000):
    """Ask Windows (UAC) to run `program` elevated and wait up to `wait_ms` for it to end.
    False when it was not started: the user said No, or this is not Windows."""
    try:
        from ctypes import wintypes

        class ShellExecuteInfo(ctypes.Structure):          # SHELLEXECUTEINFOW
            _fields_ = [
                ("cbSize", wintypes.DWORD), ("fMask", wintypes.ULONG), ("hwnd", wintypes.HWND),
                ("lpVerb", wintypes.LPCWSTR), ("lpFile", wintypes.LPCWSTR), ("lpParameters", wintypes.LPCWSTR),
                ("lpDirectory", wintypes.LPCWSTR), ("nShow", ctypes.c_int), ("hInstApp", wintypes.HINSTANCE),
                ("lpIDList", ctypes.c_void_p), ("lpClass", wintypes.LPCWSTR), ("hkeyClass", wintypes.HKEY),
                ("dwHotKey", wintypes.DWORD), ("hIcon", wintypes.HANDLE), ("hProcess", wintypes.HANDLE),
            ]

        run = ctypes.WinDLL("shell32", use_last_error=True).ShellExecuteExW
        run.restype, run.argtypes = wintypes.BOOL, (ctypes.POINTER(ShellExecuteInfo),)
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        wait, close = k32.WaitForSingleObject, k32.CloseHandle
        wait.restype, wait.argtypes = wintypes.DWORD, (wintypes.HANDLE, wintypes.DWORD)
        close.restype, close.argtypes = wintypes.BOOL, (wintypes.HANDLE,)
        info = ShellExecuteInfo(cbSize=ctypes.sizeof(ShellExecuteInfo), fMask=0x40,      # SEE_MASK_NOCLOSEPROCESS
                                lpVerb="runas", lpFile=str(program), lpParameters=str(args), nShow=0)
        if not run(ctypes.byref(info)):
            return False
        if info.hProcess:
            try:
                wait(info.hProcess, int(wait_ms))
            finally:
                close(info.hProcess)
        return True
    except (ImportError, AttributeError, OSError):
        return False


def _process_image():
    """Full path of the program this process runs, as Windows Firewall sees it: in a virtual
    environment that is the base python.exe, not the sys.executable that started it. None if unknown."""
    try:
        from ctypes import wintypes
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        me, name_of = k32.GetCurrentProcess, k32.QueryFullProcessImageNameW
        me.restype, me.argtypes = wintypes.HANDLE, ()
        name_of.restype = wintypes.BOOL
        name_of.argtypes = (wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD))
        size = wintypes.DWORD(32768)
        buf = ctypes.create_unicode_buffer(size.value)
        return buf.value if name_of(me(), 0, buf, ctypes.byref(size)) and buf.value else None
    except (ImportError, AttributeError, OSError):
        return None


def _plain_path(path):
    r"""`path` without the exact prefix \\?\ (\\?\UNC\server\share is \\server\share)."""
    if path.startswith("\\\\?\\UNC\\"):
        return "\\\\" + path.removeprefix("\\\\?\\UNC\\")
    return path.removeprefix("\\\\?\\")


def _fw_exe():
    path = (_process_image() if os.name == "nt" else None) or os.path.abspath(sys.executable)
    return _plain_path(path).replace("'", "''")


def _fw_sibling_exes(exe):
    """[exe], and on Windows its sibling in the same folder when it is there (python.exe and
    pythonw.exe: Chartbook runs under either). Quoted for PowerShell as _fw_exe() gives them."""
    if os.name != "nt":
        return [exe]
    folder, name = os.path.split(_plain_path(exe.replace("''", "'")))
    other = {"python.exe": "pythonw.exe", "pythonw.exe": "python.exe"}.get(name.lower())
    path = os.path.join(folder, other) if other else ""
    return [exe, path.replace("'", "''")] if path and os.path.isfile(path) else [exe]


def _fw_rules_ps(exe):
    return (
        f"Get-NetFirewallApplicationFilter -Program '{exe}' -ErrorAction SilentlyContinue | "
        "Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' }"
    )


def _fw_look_ps(exe, ip, port):
    """Prints "<True|False> <network category> <True|False>": whether this program's rules let TCP
    `port` in on the network `ip` is on now, that network's category, and whether they do on a
    private one. Only rules for TCP (or any protocol) whose ports cover `port` count."""
    port = int(port)
    return (
        f"$r = @({_fw_rules_ps(exe)} | Where-Object {{ $p = $_ | Get-NetFirewallPortFilter; "
        "('TCP','6','Any' -contains [string]$p.Protocol) -and @($p.LocalPort | Where-Object { "
        f"$_ -eq 'Any' -or $_ -eq '{port}' -or "
        f"($_ -match '^([0-9]+)-([0-9]+)$' -and [int]$matches[1] -le {port} -and [int]$matches[2] -ge {port}) "
        "}).Count -gt 0 }); "
        "$on = { param($kind) $a = @($r | Where-Object { "
        "@(([string]$_.Profile) -split ', *' | Where-Object { $_ -eq 'Any' -or $_ -eq $kind }).Count -gt 0 }); "
        "(@($a | Where-Object Action -eq 'Allow').Count -gt 0) -and (@($a | Where-Object Action -eq 'Block').Count -eq 0) }; "
        f"$net = [string](Get-NetIPAddress -IPAddress '{ip}' -ErrorAction SilentlyContinue | "
        "Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object -First 1).NetworkCategory; "
        "if (-not $net) { $net = 'Unknown' }; "
        "$kind = $net -replace '^DomainAuthenticated$', 'Domain'; "
        "Write-Output ([string](& $on $kind) + ' ' + $net + ' ' + [string](& $on 'Private'))"
    )


def _fw_look(exe, ip, port):
    """(allowed on the network it is on now, the network's category, allowed on a private network)."""
    parts = _ps(_fw_look_ps(exe, ip, port), timeout=6).split()
    said = lambda i: len(parts) > i and parts[i].lower() == "true"
    return said(0), parts[1] if len(parts) > 1 else "Unknown", said(2)


def _fw_open_ps(exe, port, extras=None):
    """Lets phones in to `exe` and to `extras` (default: its sibling, _fw_sibling_exes)."""
    lo, hi = int(port), int(port) + PORT_TRIES - 1
    exes = _fw_sibling_exes(exe) if extras is None else [exe, *extras]
    return "; ".join([
        *(f"{_fw_rules_ps(e)} | Where-Object Action -eq 'Block' | Disable-NetFirewallRule" for e in exes),
        "Remove-NetFirewallRule -DisplayName 'Chartbook phone page','Chartbook LAN','ChartDesk LAN' -ErrorAction SilentlyContinue",
        *("New-NetFirewallRule -DisplayName 'Chartbook phone page' -Direction Inbound -Action Allow "
          f"-Protocol TCP -LocalPort {lo}-{hi} -RemoteAddress LocalSubnet -Profile Private -Program '{e}'" for e in exes),
    ])


def _fw_failed(e):
    """What to show for `e`: a timeout's own text is the whole PowerShell script."""
    return "Windows Firewall did not answer in time." if isinstance(e, subprocess.TimeoutExpired) else str(e)


def home_address():
    """Active private LAN IPv4 address for phones/browsers on the same network, or None."""
    if os.name == "nt":
        for cond in (
            "$_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' -and $_.NetAdapter.HardwareInterface -eq $true",
            "$_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up'",
        ):
            try:
                script = (
                    f"$c = Get-NetIPConfiguration | Where-Object {{ {cond} }} | Select-Object -First 1; "
                    "if ($c -and $c.IPv4Address) { $c.IPv4Address[0].IPAddress }"
                )
                ip = _ps(script, timeout=5)
                if _is_private_ipv4(ip):
                    return ip
            except (OSError, subprocess.SubprocessError):
                pass
    return _route_address()


def _route_address():
    """The private IPv4 address the OS route table picks (sends zero packets), or None."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 80))
        ip = s.getsockname()[0]
        return ip if _is_private_ipv4(ip) else None
    except OSError:
        return None
    finally:
        s.close()


def _address_hint():
    """What the watcher compares every WATCH_S before it asks home_address(), which starts
    PowerShell on Windows: this PC's IPv4 addresses and the routed one. None: ask every time
    (elsewhere home_address() is itself one route look-up)."""
    if os.name != "nt":
        return None
    try:
        mine = tuple(sorted(socket.gethostbyname_ex(socket.gethostname())[2]))
    except (OSError, UnicodeError):
        mine = ()
    return mine, _route_address()


def check_windows_firewall(ip, port):
    """Inspect Windows NetworkCategory and whether this Python binary's inbound rules let TCP `port` in on it."""
    if os.name != "nt" or not ip:
        return {"supported": False, "allowed": True, "network": "unknown", "detail": ""}
    try:
        allowed, net, _ = _fw_look(_fw_exe(), ip, port)
        detail = ""
        if net == "Public":
            detail = "Windows treats this network as public, so it keeps phones out. If it is your home network, set it to Private in Windows Settings, Network & internet, then the network's properties."
        elif not allowed:
            detail = f"Windows Firewall has not allowed phones on port {port} yet."
        return {"supported": True, "allowed": allowed, "network": net, "detail": detail}
    except (OSError, subprocess.SubprocessError) as e:
        return {"supported": True, "allowed": False, "network": "Unknown", "detail": _fw_failed(e)}


def allow_windows_firewall(ip, port):
    """Tephra-style automatic Windows Firewall exemption for the running Python binary on Private LocalSubnet."""
    if os.name != "nt":
        return {"ok": True, "error": "", "firewall": {"supported": False, "allowed": True, "network": "unknown", "detail": ""}}
    if not ip:
        return {
            "ok": False,
            "error": "This PC is not on a home network now, so a phone cannot reach it.",
            "firewall": {"supported": True, "allowed": False, "network": "Unknown", "detail": ""},
        }
    exe = _fw_exe()

    def look():
        """(the rule is there, allowed now, category): the rule is for private networks, so on a
        public one it counts as there although it lets nothing in yet."""
        allowed, net, private = _fw_look(exe, ip, port)
        return allowed or (net == "Public" and private), allowed, net

    try:
        ready, allowed, net = look()
        if not ready:
            open_cmd = _fw_open_ps(exe, port)
            if _is_windows_admin():
                _ps(open_cmd, timeout=15)
            elif not _run_as_admin("powershell.exe",
                                   f"-NoProfile -WindowStyle Hidden -EncodedCommand {_ps_encoded(open_cmd)}"):
                return {
                    "ok": False,
                    "error": "Windows was told not to let phones in. Turn this off and on to be asked again.",
                    "firewall": check_windows_firewall(ip, port),
                }
            for _ in range(12):
                ready, allowed, net = look()
                if ready:
                    break
                time.sleep(0.5)
            if not ready:
                return {
                    "ok": False,
                    "error": "Windows Firewall still keeps phones out. If your company or another security program manages it, allow ChartBook there.",
                    "firewall": check_windows_firewall(ip, port),
                }
    except (OSError, subprocess.SubprocessError) as e:
        return {"ok": False, "error": f"Could not ask Windows about its firewall: {_fw_failed(e)}", "firewall": check_windows_firewall(ip, port)}
    if net == "Public":
        return {
            "ok": False,
            "error": "Windows treats this network as public, so it keeps phones out. If it is your home network, set it to Private in Windows Settings, Network & internet, then the network's properties.",
            "firewall": {"supported": True, "allowed": allowed, "network": "Public", "detail": ""},
        }
    return {"ok": True, "error": "", "firewall": {"supported": True, "allowed": True, "network": net, "detail": ""}}


class Budget:
    """Requests an address that is not linked may still make: UNLINKED_BURST at once, refilled at
    UNLINKED_PER_S. Each costs a handshake or an unsealing, so a flood must not take the PC's time."""

    def __init__(self, clock=time.monotonic, burst=UNLINKED_BURST, per_s=UNLINKED_PER_S):
        self._lock = threading.Lock()
        self._clock, self._burst, self._per_s = clock, float(burst), float(per_s)
        self._left = {}            # address -> (requests left, when)

    def take(self, ip):
        now = self._clock()
        with self._lock:
            if len(self._left) >= 256:                     # full again: same as never seen
                full = self._burst / self._per_s
                self._left = {k: v for k, v in self._left.items() if now - v[1] < full}
            left, since = self._left.get(ip, (self._burst, now))
            left = min(self._burst, left + (now - since) * self._per_s)
            ok = left >= 1
            self._left[ip] = (left - 1 if ok else left, now)
            return ok


class LanState:
    """Thread-safe device registry, OTP knocks, and encrypted session LineBook."""

    def __init__(self, userdata_dir=None, clock=time.monotonic):
        self._lock = threading.Lock()
        self._dir = userdata_dir
        self._path = os.path.join(userdata_dir, LAN_FILE) if userdata_dir else None
        self._clock = clock
        self.lines = LineBook(clock=clock)
        self.enabled = False
        self.devices = []          # [{id, name, since}]
        self._knocks = {}          # (device_id, page) -> {id, page, ip, name, code, digits, since}
        self._refused = {}         # device_id -> when "Don't link" ends
        self.budget = Budget(clock=clock)
        self._load()

    def _load(self):
        if not self._path:
            return
        try:
            raw = read_json_file(self._path)
            if not isinstance(raw, dict):
                return
            self.enabled = raw.get("enabled") is True
            devs = []
            for d in raw.get("devices") or []:
                if isinstance(d, dict) and isinstance(d.get("id"), str) and len(d["id"]) == 64:
                    devs.append({
                        "id": d["id"],
                        "name": str(d.get("name") or "Device")[:48],
                        "since": int(d.get("since") or 0),
                    })
            self.devices = devs
        except (OSError, ValueError, TypeError, OverflowError):
            pass

    def _save(self):
        if not self._path:
            return
        os.makedirs(self._dir, exist_ok=True)
        payload = json.dumps({"enabled": self.enabled, "devices": self.devices}, indent=2).encode("utf-8")
        atomic_write(self._path, payload)

    def _prune_knocks(self, now):
        dead = [k for k, v in self._knocks.items() if now - v["since"] >= GOOD_FOR_S]
        for k in dead:
            del self._knocks[k]
        for dev_id in [d for d, until in self._refused.items() if now >= until]:
            del self._refused[dev_id]

    def set_enabled(self, on):
        """Raises OSError when it cannot be saved: on is then taken back, off stays off."""
        with self._lock:
            before = self.enabled
            self.enabled = bool(on)
            try:
                self._save()
            except OSError:
                if on:
                    self.enabled = before
                raise

    def is_admitted(self, dev_id):
        with self._lock:
            return any(d["id"] == dev_id for d in self.devices)

    def knock(self, dev_id, page, agent, ip=""):
        """Return (display_code, seconds_left) for an unlinked device page, or None if refused.
        A knock only ever takes the place of an older one from the same `ip`: with every place
        taken by others the code is "" and seconds_left is until one is free."""
        now = self._clock()
        with self._lock:
            self._prune_knocks(now)
            if dev_id in self._refused:
                return None
            key = (dev_id, int(page) if isinstance(page, int) and page >= 0 else 0)
            left_of = lambda v: max(0, int(GOOD_FOR_S - (now - v["since"])))
            existing = self._knocks.get(key)
            if existing is not None:
                return existing["code"], left_of(existing)
            mine = sorted((k for k, v in self._knocks.items() if v["ip"] == ip),
                          key=lambda k: self._knocks[k]["since"])
            if len(mine) >= MAX_KNOCKS_PER_IP or (mine and len(self._knocks) >= MAX_KNOCKS):
                del self._knocks[mine[0]]
            elif len(self._knocks) >= MAX_KNOCKS:
                return "", min(left_of(v) for v in self._knocks.values())
            n = secrets.randbelow(1_000_000)
            digits = f"{n:06d}"
            code = f"{digits[:3]} {digits[3:]}"
            self._knocks[key] = {
                "id": dev_id,
                "page": key[1],
                "ip": ip,
                "name": device_kind(agent),
                "code": code,
                "digits": digits,
                "since": now,
            }
            return code, GOOD_FOR_S

    def admit(self, dev_id, code_text):
        """Verify 6-digit OTP code (spaces ignored) and admit the matching device. Raises OSError,
        with nothing changed, when the device cannot be saved."""
        digits = re.sub(r"\s+", "", str(code_text or ""))
        if not CODE_RE.match(digits):
            return False, "That is not the number on the device."
        target = str(dev_id or "")
        now = self._clock()
        with self._lock:
            self._prune_knocks(now)
            matched = None
            for v in self._knocks.values():
                if (not target or v["id"] == target) and hmac.compare_digest(v["digits"], digits):
                    matched = v
                    break
            if matched is None:
                return False, "That is not the number on the device."
            mid = matched["id"]
            self._save_devices([d for d in self.devices if d["id"] != mid]
                               + [{"id": mid, "name": matched["name"], "since": int(time.time() * 1000)}])
            for k in [k for k, v in self._knocks.items() if v["id"] == mid]:
                del self._knocks[k]
            return True, None

    def _save_devices(self, devices):
        before, self.devices = self.devices, devices
        try:
            self._save()
        except OSError:
            self.devices = before
            raise

    def reject(self, dev_id):
        """"Don't link": the devices waiting now (or the one named) get no number for REFUSED_FOR_S."""
        target = str(dev_id or "")
        now = self._clock()
        with self._lock:
            self._prune_knocks(now)
            for k in [k for k, v in self._knocks.items() if not target or v["id"] == target]:
                self._refused[self._knocks.pop(k)["id"]] = now + REFUSED_FOR_S

    def forget(self, dev_id):
        """Raises OSError, with nothing changed, when it cannot be saved."""
        with self._lock:
            kept = [d for d in self.devices if d["id"] != dev_id]
            if len(kept) == len(self.devices):
                return False
            self._save_devices(kept)
            return True

    def public_devices(self):
        with self._lock:
            return [dict(d) for d in self.devices]

    def public_knocks(self):
        """Active knocks WITHOUT the OTP digits so the user must read the code from the phone."""
        now = self._clock()
        with self._lock:
            self._prune_knocks(now)
            seen = {}
            for v in self._knocks.values():
                left = max(0, int(GOOD_FOR_S - (now - v["since"])))
                cur = seen.get(v["id"])
                if cur is None or left > cur["left"]:
                    seen[v["id"]] = {"id": v["id"], "name": v["name"], "left": left}
            return list(seen.values())


class LanManager:
    """Starts and stops the dedicated encrypted LAN HTTP listener on the active private IPv4.
    From start() to stop() a thread looks at the address every `watch_s` seconds: the listener
    follows it to another network, and starts once there is one."""

    def __init__(self, app, root, base_port, handler_cls, server_cls, lan_state=None, ip_fn=home_address,
                 watch_s=WATCH_S):
        self.app = app
        self.root = root
        self.base_port = int(base_port)
        self.handler_cls = handler_cls
        self.server_cls = server_cls
        self.state = lan_state or LanState(getattr(getattr(app, "store", None), "dir", None))
        self._ip_fn = ip_fn
        self._hint_fn = _address_hint if ip_fn is home_address else lambda: None
        self._watch_s = watch_s
        self._lock = threading.Lock()
        self._switch = threading.Lock()    # configure(): on and off one after the other
        self._quit = None          # Event of the run from start() to stop(); set by stop()
        self._watcher = None
        self._hint = None          # _hint_fn() and the time when the address was last asked in full
        self._looked = 0.0
        self._server = None
        self._thread = None
        self.ip = None
        self.port = None
        self.error = ""

    def start(self, host_override=None):
        """Listen on this PC's address (or on `host_override`, which is then not watched)."""
        return self._listen(self._begin(), host_override)

    def _begin(self):
        with self._lock:
            if self._quit is None:
                self._quit = threading.Event()
            return self._quit

    def _listen(self, quit_ev, host_override=None):
        if self._server is None:
            hint = None if host_override else self._hint_fn()
            ip = host_override or self._ip_fn()        # may take seconds: stop() does not wait for it
            with self._lock:
                if quit_ev.is_set():
                    return self.status()               # turned off meanwhile
                if self._server is None:
                    self._hint, self._looked = hint, time.monotonic()
                    self._bind_locked(ip)
                if self._watcher is None and not host_override:
                    self._watcher = threading.Thread(target=self._watch, args=(quit_ev,),
                                                     name="chartdesk-lan-watch", daemon=True)
                    self._watcher.start()
        return self.status()

    def _bind_locked(self, ip):
        """Listen on `ip`; without one, or without a free port, `error` says so."""
        self.ip = self.port = None
        if not ip:
            self.error = "This PC is not on a private home or office network right now."
            return
        handler = functools.partial(self.handler_cls, directory=self.root or os.getcwd())
        srv = None
        last_err = None
        for offset in range(PORT_TRIES):
            cand = self.base_port + offset
            try:
                srv = self.server_cls((ip, cand), handler, self.app)
                break
            except (OSError, OverflowError) as e:      # taken, or past 65535
                last_err = e
        if srv is None:
            self.error = f"Could not bind LAN port on {ip}:{self.base_port}-{self.base_port + PORT_TRIES - 1}: {last_err}"
            return
        srv.is_lan = True
        srv.lan_host = f"{ip}:{srv.server_port}"
        srv.lan_manager = self
        t = threading.Thread(target=srv.serve_forever, name="chartdesk-lan", daemon=True)
        t.start()
        self.error = ""
        self.port = srv.server_port
        self.ip = ip
        self._thread = t
        self._server = srv                 # last: status() reads these without the lock

    def _watch(self, quit_ev):
        while not quit_ev.wait(self._watch_s):
            try:
                self._follow(quit_ev)
            except Exception:  # noqa: BLE001 - looked at again next time
                traceback.print_exc(file=sys.stderr)

    def _follow(self, quit_ev):
        """One look at the address: nothing when it is the same, else the listener moves to it."""
        hint = self._hint_fn()
        if hint is not None and hint == self._hint and (
                self._server is not None or time.monotonic() - self._looked < RETRY_S):
            return
        ip = self._ip_fn()
        with self._lock:
            if quit_ev.is_set():
                return
            self._hint, self._looked = hint, time.monotonic()
            old = self._server
            if old is not None and ip == self.ip:
                return
            self._server = self._thread = None
            if old is not None:
                self.state.lines.hang_up()
            self._bind_locked(ip)
        self._close(old)

    @staticmethod
    def _close(srv):
        if srv is not None:
            try:
                srv._stop()
            except Exception:
                pass

    def stop(self):
        with self._lock:
            if self._quit is not None:
                self._quit.set()
            self._quit = self._watcher = None
            srv = self._server
            self._server = None
            self._thread = None
            self.port = None
            self.ip = None
        self.state.lines.hang_up()
        self._close(srv)

    def configure(self, enabled):
        """Turn LAN access on or off. Raises OSError when lan.json cannot be written: nothing is
        started then, and turning off has stopped the listener before it tried."""
        if enabled:
            with self._switch:
                self.state.set_enabled(True)
                quit_ev = self._begin()
            return self._listen(quit_ev)
        with self._switch:
            self.stop()
            self.error = ""
            self.state.set_enabled(False)
        return self.status()

    def status(self, include_firewall=False):
        running = self._server is not None
        url = f"http://{self.ip}:{self.port}" if running and self.ip and self.port else ""
        out = {
            "enabled": self.state.enabled,
            "running": running,
            "ip": self.ip or "",
            "port": self.port or 0,
            "url": url,
            "error": self.error,
            "devices": self.state.public_devices(),
            "knocks": self.state.public_knocks(),
        }
        if include_firewall:
            out["firewall"] = check_windows_firewall(self.ip or self._ip_fn(), self.port or self.base_port)
        return out
