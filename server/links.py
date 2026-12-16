# Outside links from the app's own window (POST /api/open-link): the default browser opens them,
# not the browser the window runs in (ChartDesk.exe's window is Edge or Chrome with --app).
#
# Windows lets only the program you are using bring a window to the front. The server is not that
# program (the app window is), so a browser it starts would open the tab behind the app window and
# only flash on the taskbar. open_link therefore brings the default browser's front window forward
# itself (attached for a moment to the input of the window in front, the usual way), unless the
# click asked for a background tab (Ctrl or the middle button).
#
# Test-only environment: CHARTDESK_TEST_OPEN_LOG=<file> writes each address to that file instead of
# opening it ("background " in front for a background tab).
import os
import threading
import time
import urllib.parse
import webbrowser

MAX_URL = 2048
TEST_LOG_ENV = "CHARTDESK_TEST_OPEN_LOG"
RAISE_WAIT_S = 5.0                      # a browser that was not running gets this long to show a window


def outside_url(url):
    """url when it is an http(s) address with a host; None for anything else (file:, javascript:,
    control characters, surrounding spaces, over MAX_URL)."""
    if not isinstance(url, str) or not 0 < len(url) <= MAX_URL or url != url.strip():
        return None
    if any(ord(c) < 32 or ord(c) == 127 for c in url):
        return None
    try:
        parts = urllib.parse.urlsplit(url)
        host = parts.hostname
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    return url


def open_link(url, background=False):
    """Open an address from outside_url() in the default browser. OSError when nothing opens it."""
    log = os.environ.get(TEST_LOG_ENV)
    if log:
        with open(log, "a", encoding="utf-8") as f:
            f.write(("background " if background else "") + url + "\n")
        return
    if os.name != "nt":
        if not webbrowser.open(url, new=2, autoraise=not background):
            raise OSError("no browser opened the link")
        return
    front = _Win.get().foreground()
    os.startfile(url)
    if not background:
        threading.Thread(target=_raise_browser, args=(front,), name="raise-browser", daemon=True).start()


def _raise_browser(app_window):
    w = _Win.get()
    exe = w.default_browser()
    if not exe:
        return
    end = time.monotonic() + RAISE_WAIT_S
    while time.monotonic() < end:
        h = w.front_window_of(exe, skip=app_window)
        if h:
            w.bring_forward(h)
            return
        time.sleep(0.1)


class _Win:
    """The Win32 calls, typed for 64-bit handles."""
    _one = None

    @classmethod
    def get(cls):
        if cls._one is None:
            cls._one = cls()
        return cls._one

    def __init__(self):
        import ctypes
        from ctypes import wintypes as wt
        self.ct, self.wt = ctypes, wt
        u = self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        k = self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        s = self.shlwapi = ctypes.WinDLL("shlwapi")
        d = self.dwmapi = ctypes.WinDLL("dwmapi")
        H = wt.HWND
        self.ENUM = ctypes.WINFUNCTYPE(wt.BOOL, H, wt.LPARAM)
        for name, args, res in (
                ("GetForegroundWindow", (), H),
                ("GetWindowThreadProcessId", (H, ctypes.POINTER(wt.DWORD)), wt.DWORD),
                ("AttachThreadInput", (wt.DWORD, wt.DWORD, wt.BOOL), wt.BOOL),
                ("IsWindowVisible", (H,), wt.BOOL),
                ("IsIconic", (H,), wt.BOOL),
                ("ShowWindow", (H, ctypes.c_int), wt.BOOL),
                ("BringWindowToTop", (H,), wt.BOOL),
                ("SetForegroundWindow", (H,), wt.BOOL),
                ("GetWindow", (H, ctypes.c_uint), H),
                ("GetWindowLongW", (H, ctypes.c_int), ctypes.c_long),
                ("GetWindowTextLengthW", (H,), ctypes.c_int),
                ("PeekMessageW", (ctypes.POINTER(wt.MSG), H, ctypes.c_uint, ctypes.c_uint, ctypes.c_uint), wt.BOOL),
                ("EnumWindows", (self.ENUM, wt.LPARAM), wt.BOOL)):
            f = getattr(u, name)
            f.argtypes, f.restype = args, res
        k.OpenProcess.argtypes, k.OpenProcess.restype = (wt.DWORD, wt.BOOL, wt.DWORD), wt.HANDLE
        k.QueryFullProcessImageNameW.argtypes = (wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD))
        k.QueryFullProcessImageNameW.restype = wt.BOOL
        k.CloseHandle.argtypes, k.CloseHandle.restype = (wt.HANDLE,), wt.BOOL
        k.GetCurrentThreadId.argtypes, k.GetCurrentThreadId.restype = (), wt.DWORD
        s.AssocQueryStringW.argtypes = (ctypes.c_uint, ctypes.c_int, wt.LPCWSTR, wt.LPCWSTR, wt.LPWSTR,
                                        ctypes.POINTER(wt.DWORD))
        s.AssocQueryStringW.restype = ctypes.c_long
        d.DwmGetWindowAttribute.argtypes = (H, wt.DWORD, ctypes.c_void_p, wt.DWORD)
        d.DwmGetWindowAttribute.restype = ctypes.c_long

    def foreground(self):
        return self.user32.GetForegroundWindow()

    def default_browser(self):
        """The program that opens https links (the default browser), normcased; None if unknown."""
        buf = self.ct.create_unicode_buffer(1024)
        n = self.wt.DWORD(len(buf))
        # ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE
        if self.shlwapi.AssocQueryStringW(0x1000, 2, "https", "open", buf, self.ct.byref(n)) != 0 or not buf.value:
            return None
        return os.path.normcase(buf.value)

    def image(self, pid):
        h = self.kernel32.OpenProcess(0x1000, False, pid)     # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return None
        try:
            buf = self.ct.create_unicode_buffer(1024)
            n = self.wt.DWORD(len(buf))
            ok = self.kernel32.QueryFullProcessImageNameW(h, 0, buf, self.ct.byref(n))
            return os.path.normcase(buf.value) if ok else None
        finally:
            self.kernel32.CloseHandle(h)

    def front_window_of(self, exe, skip=None):
        """The front-most window of program `exe` that a person sees (visible, on this virtual desktop,
        not a tool or owned window, with a title), apart from `skip`; None if it has none."""
        u, wt, ct = self.user32, self.wt, self.ct
        found, images = [], {}

        def each(h, _):
            if h == skip or not u.IsWindowVisible(h) or u.GetWindow(h, 4):            # GW_OWNER
                return True
            if u.GetWindowLongW(h, -20) & 0x80 or u.GetWindowTextLengthW(h) == 0:     # WS_EX_TOOLWINDOW
                return True
            cloaked = wt.DWORD(0)
            if self.dwmapi.DwmGetWindowAttribute(h, 14, ct.byref(cloaked), 4) == 0 and cloaked.value:
                return True                                                          # DWMWA_CLOAKED
            pid = wt.DWORD(0)
            u.GetWindowThreadProcessId(h, ct.byref(pid))
            if pid.value not in images:
                images[pid.value] = self.image(pid.value)
            if images[pid.value] == exe:
                found.append(h)
                return False
            return True

        u.EnumWindows(self.ENUM(each), 0)      # front to back
        return found[0] if found else None

    def bring_forward(self, h):
        u, k = self.user32, self.kernel32
        front = u.GetForegroundWindow()
        if not h or h == front:
            return
        msg = self.wt.MSG()
        u.PeekMessageW(self.ct.byref(msg), None, 0, 0, 0)    # PM_NOREMOVE: this thread gets a message queue
        me = k.GetCurrentThreadId()
        other = u.GetWindowThreadProcessId(front, None) if front else 0
        attached = bool(other) and other != me and bool(u.AttachThreadInput(me, other, True))
        try:
            if u.IsIconic(h):
                u.ShowWindow(h, 9)                             # SW_RESTORE
            u.BringWindowToTop(h)
            u.SetForegroundWindow(h)
        finally:
            if attached:
                u.AttachThreadInput(me, other, False)
