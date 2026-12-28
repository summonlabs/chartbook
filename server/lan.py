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
GOOD_FOR_S = 120
MAX_KNOCKS = 20
LITTLE_BODY = 64 * 1024
LARGE_BODY = 16 * 1024 * 1024
PORT_TRIES = 10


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


def _run_as_admin(program, args):
    try:
        rc = ctypes.windll.shell32.ShellExecuteW(None, "runas", str(program), str(args), None, 0)
        return int(rc) > 32
    except (AttributeError, OSError):
        return False


def _fw_exe():
    return os.path.abspath(sys.executable).lstrip("\\\\?\\").replace("'", "''")


def _fw_rules_ps(exe):
    return (
        f"Get-NetFirewallApplicationFilter -Program '{exe}' -ErrorAction SilentlyContinue | "
        "Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' }"
    )


def _fw_look_ps(exe, ip):
    return (
        f"$r = @({_fw_rules_ps(exe)}); "
        "$open = @($r | Where-Object Action -eq 'Allow').Count; "
        "$shut = @($r | Where-Object Action -eq 'Block').Count; "
        f"$net = (Get-NetIPAddress -IPAddress '{ip}' -ErrorAction SilentlyContinue | "
        "Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object -First 1).NetworkCategory; "
        "Write-Output ([string]($open -gt 0 -and $shut -eq 0) + ' ' + [string]$net)"
    )


def _fw_open_ps(exe, port):
    lo, hi = int(port), int(port) + PORT_TRIES - 1
    return (
        f"{_fw_rules_ps(exe)} | Where-Object Action -eq 'Block' | Disable-NetFirewallRule; "
        "Remove-NetFirewallRule -DisplayName 'Chartbook phone page','Chartbook LAN','ChartDesk LAN' -ErrorAction SilentlyContinue; "
        "New-NetFirewallRule -DisplayName 'Chartbook phone page' -Direction Inbound -Action Allow "
        f"-Protocol TCP -LocalPort {lo}-{hi} -RemoteAddress LocalSubnet -Profile Private -Program '{exe}'"
    )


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
    # Fallback: OS route table selection (sends zero packets)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 80))
        ip = s.getsockname()[0]
        return ip if _is_private_ipv4(ip) else None
    except OSError:
        return None
    finally:
        s.close()


def check_windows_firewall(ip, port):
    """Inspect Windows NetworkCategory and whether this Python binary has inbound Allow with no Block rules."""
    if os.name != "nt" or not ip:
        return {"supported": False, "allowed": True, "network": "unknown", "detail": ""}
    try:
        found = _ps(_fw_look_ps(_fw_exe(), ip), timeout=6)
        parts = found.split()
        allowed = parts[0].lower() == "true" if parts else False
        net = parts[1] if len(parts) > 1 else "Unknown"
        detail = ""
        if net == "Public":
            detail = "Windows treats this network as public, so it keeps phones out. If it is your home network, set it to Private in Windows Settings, Network & internet, then the network's properties."
        elif not allowed:
            detail = f"Windows Firewall has not allowed phones on port {port} yet."
        return {"supported": True, "allowed": allowed, "network": net, "detail": detail}
    except (OSError, subprocess.SubprocessError) as e:
        return {"supported": True, "allowed": False, "network": "Unknown", "detail": str(e)}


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
    look_cmd = _fw_look_ps(exe, ip)
    try:
        found = _ps(look_cmd, timeout=6)
        if not found.startswith("True"):
            open_cmd = _fw_open_ps(exe, port)
            if _is_windows_admin():
                _ps(open_cmd, timeout=10)
            elif not _run_as_admin("powershell.exe", f'-NoProfile -WindowStyle Hidden -Command "{open_cmd}"'):
                return {
                    "ok": False,
                    "error": "Windows was told not to let phones in. Turn this off and on to be asked again.",
                    "firewall": check_windows_firewall(ip, port),
                }
            for _ in range(8):
                found = _ps(look_cmd, timeout=6)
                if found.startswith("True"):
                    break
                time.sleep(0.5)
            if not found.startswith("True"):
                return {
                    "ok": False,
                    "error": "Windows Firewall still keeps phones out. If your company or another security program manages it, allow Chartbook there.",
                    "firewall": check_windows_firewall(ip, port),
                }
    except (OSError, subprocess.SubprocessError) as e:
        return {"ok": False, "error": f"Could not ask Windows about its firewall: {e}", "firewall": check_windows_firewall(ip, port)}
    parts = found.split()
    net = parts[1] if len(parts) > 1 else "Unknown"
    if found.endswith("Public"):
        return {
            "ok": False,
            "error": "Windows treats this network as public, so it keeps phones out. If it is your home network, set it to Private in Windows Settings, Network & internet, then the network's properties.",
            "firewall": {"supported": True, "allowed": True, "network": "Public", "detail": ""},
        }
    return {"ok": True, "error": "", "firewall": {"supported": True, "allowed": True, "network": net, "detail": ""}}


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
        self._knocks = {}          # (device_id, page) -> {id, page, name, code, digits, since}
        self._refused = set()      # (device_id, digits)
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
        except (OSError, ValueError, TypeError):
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

    def set_enabled(self, on):
        with self._lock:
            self.enabled = bool(on)
            self._save()

    def is_admitted(self, dev_id):
        with self._lock:
            return any(d["id"] == dev_id for d in self.devices)

    def knock(self, dev_id, page, agent):
        """Return (display_code, seconds_left) for an unlinked device page, or None if refused."""
        now = self._clock()
        with self._lock:
            self._prune_knocks(now)
            key = (dev_id, int(page) if isinstance(page, int) and page >= 0 else 0)
            existing = self._knocks.get(key)
            if existing is not None:
                left = max(0, int(GOOD_FOR_S - (now - existing["since"])))
                if (dev_id, existing["digits"]) in self._refused:
                    return None
                return existing["code"], left
            while len(self._knocks) >= MAX_KNOCKS:
                oldest = min(self._knocks, key=lambda k: self._knocks[k]["since"])
                del self._knocks[oldest]
            n = secrets.randbelow(1_000_000)
            digits = f"{n:06d}"
            code = f"{digits[:3]} {digits[3:]}"
            self._knocks[key] = {
                "id": dev_id,
                "page": key[1],
                "name": device_kind(agent),
                "code": code,
                "digits": digits,
                "since": now,
            }
            return code, GOOD_FOR_S

    def admit(self, dev_id, code_text):
        """Verify 6-digit OTP code (spaces ignored) and admit the matching device."""
        digits = re.sub(r"\s+", "", str(code_text or ""))
        if not re.fullmatch(r"\d{6}", digits):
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
            self.devices = [d for d in self.devices if d["id"] != mid]
            self.devices.append({"id": mid, "name": matched["name"], "since": int(time.time() * 1000)})
            for k in [k for k, v in self._knocks.items() if v["id"] == mid]:
                del self._knocks[k]
            self._save()
            return True, None

    def reject(self, dev_id):
        target = str(dev_id or "")
        with self._lock:
            keys = [k for k, v in self._knocks.items() if not target or v["id"] == target]
            for k in keys:
                v = self._knocks.pop(k)
                self._refused.add((v["id"], v["digits"]))

    def forget(self, dev_id):
        with self._lock:
            before = len(self.devices)
            self.devices = [d for d in self.devices if d["id"] != dev_id]
            if len(self.devices) != before:
                self._save()
                return True
            return False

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
    """Starts and stops the dedicated encrypted LAN HTTP listener on the active private IPv4."""

    def __init__(self, app, root, base_port, handler_cls, server_cls, lan_state=None, ip_fn=home_address):
        self.app = app
        self.root = root
        self.base_port = int(base_port)
        self.handler_cls = handler_cls
        self.server_cls = server_cls
        self.state = lan_state or LanState(getattr(getattr(app, "store", None), "dir", None))
        self._ip_fn = ip_fn
        self._lock = threading.Lock()
        self._server = None
        self._thread = None
        self.ip = None
        self.port = None
        self.error = ""

    def start(self, host_override=None):
        with self._lock:
            if self._server is not None:
                return self.status()
            ip = host_override or self._ip_fn()
            if not ip:
                self.error = "This PC is not on a private home or office network right now."
                self.ip = self.port = None
                return self.status()
            handler = functools.partial(self.handler_cls, directory=self.root or os.getcwd())
            srv = None
            last_err = None
            for offset in range(PORT_TRIES):
                cand = self.base_port + offset
                try:
                    srv = self.server_cls((ip, cand), handler, self.app)
                    break
                except OSError as e:
                    last_err = e
            if srv is None:
                self.error = f"Could not bind LAN port on {ip}:{self.base_port}-{self.base_port + PORT_TRIES - 1}: {last_err}"
                self.ip = self.port = None
                return self.status()
            srv.is_lan = True
            srv.lan_host = f"{ip}:{srv.server_port}"
            srv.lan_manager = self
            t = threading.Thread(target=srv.serve_forever, name="chartdesk-lan", daemon=True)
            t.start()
            self._server = srv
            self._thread = t
            self.ip = ip
            self.port = srv.server_port
            self.error = ""
            return self.status()

    def stop(self):
        with self._lock:
            srv = self._server
            self._server = None
            self._thread = None
            self.port = None
            self.ip = None
        self.state.lines.hang_up()
        if srv is not None:
            try:
                srv._stop()
            except Exception:
                pass

    def configure(self, enabled):
        self.state.set_enabled(enabled)
        if enabled:
            return self.start()
        self.stop()
        self.error = ""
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
