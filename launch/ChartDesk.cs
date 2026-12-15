// ChartDesk.exe (local fork): one double-click starts ChartDesk and closes its server with the
// last app window. It runs "Start ChartDesk (Windows).vbs" --close-with-app from its own folder,
// passing on any arguments (for example --port 8090). Built by tools\build-exe.ps1 (Windows'
// own C# compiler, no install), which a git post-commit hook reruns after every commit.
//
// Taskbar: the app window belongs to Edge (or Chrome), so Windows would show and pin it as the
// browser. ChartDesk.exe waits for the new ChartDesk window and gives it ChartDesk's identity:
// its own AppUserModelID (its own taskbar button), ChartDesk's icon, and a relaunch command that
// points back here, so "Pin to taskbar" pins ChartDesk.exe with ChartDesk's icon.
//
// Place: the browser opens every app window at its own default size (half of a wide screen). ChartDesk.exe keeps where the window was
// (class Place; 1920 x 1080 in the middle at first) and puts the new one there as it appears. --window-placed tells the page (js/desktop.js) to
// leave its size alone. It stays running,
// with no window, until that window closes (it keeps the icon alive and puts it back if the
// browser replaces it), then exits.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class ChartDeskLauncher
{
    const string AppId = "ChartDesk.LocalFork";
    const int FindSeconds = 60;

    [STAThread]
    static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { }       // real pixels on every monitor
        here = AppDomain.CurrentDomain.BaseDirectory;
        vbs = Path.Combine(here, "Start ChartDesk (Windows).vbs");
        if (!File.Exists(vbs))
        {
            MessageBox.Show("ChartDesk's launcher is missing: " + vbs, "ChartDesk",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return 1;
        }
        // The exe's own taskbar identity too, should Windows ever show it.
        try { SetCurrentProcessExplicitAppUserModelID(AppId); } catch { }

        exe = Process.GetCurrentProcess().MainModule.FileName;
        string ico = Path.Combine(here, "icons", "chartdesk.ico");
        big = LoadImage(IntPtr.Zero, ico, 1 /*IMAGE_ICON*/, 256, 256, 0x10 /*LR_LOADFROMFILE*/);
        small = LoadImage(IntPtr.Zero, ico, 1, 16, 16, 0x10);

        string data = Path.Combine(here, "userdata");
        for (int i = 0; i + 1 < args.Length; i++) if (args[i] == "--userdata") data = Path.GetFullPath(args[i + 1]);
        placeFile = Path.Combine(data, "window.txt");
        dataFile = Path.Combine(data, "userdata.json");
        for (int i = 0; i + 1 < args.Length; i++) if (args[i] == "--port") int.TryParse(args[i + 1], out port);
        extra = string.Join(" ", args.Select(Quote));
        // in the tray already: that one opens the window
        openName = "Local\\ChartDesk.open." + port + "." + data.ToLowerInvariant().Replace('\\', '/');
        EventWaitHandle there;
        if (EventWaitHandle.TryOpenExisting(openName, out there)) { there.Set(); there.Dispose(); return 0; }

        // heard from its first moment: the window is there some 50 ms before it is shown
        hook = OnWindowEvent;
        foreach (uint e in new uint[] { EVENT_SHOW, EVENT_NAME }) SetWinEventHook(e, e, IntPtr.Zero, hook, 0, 0, 0);

        if (!OpenWindow()) return 1;
        var timer = new System.Windows.Forms.Timer { Interval = 500 };
        timer.Tick += (o, e) => Tick();
        timer.Start();
        Application.Run();
        GC.KeepAlive(hook);
        if (tray != null) tray.Dispose();
        if (asked != null) asked.Dispose();
        return 0;
    }

    /// Run the launcher (launch\\launch.py) with `options` before the arguments this exe was given.
    static bool Launcher(string options)
    {
        var psi = new ProcessStartInfo
        {
            FileName = Path.Combine(Environment.SystemDirectory, "wscript.exe"),
            Arguments = "//nologo " + Quote(vbs) + " " + options + (extra.Length > 0 ? " " + extra : ""),
            WorkingDirectory = here,
            UseShellExecute = false,
        };
        try { Process.Start(psi); return true; }
        catch (Exception e)
        {
            MessageBox.Show("ChartDesk could not start: " + e.Message, "ChartDesk",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return false;
        }
    }

    /// Open the app window (and start the server when it is not running).
    static bool OpenWindow()
    {
        before = new HashSet<IntPtr>(ChartDeskWindows());
        hwnd = IntPtr.Zero; shown = false; last = null; opening = true;
        saved = Place.Read(placeFile);
        if (saved == null || !saved.OnScreen()) saved = Place.Usual();      // a first start, or its monitor is gone
        deadline = DateTime.UtcNow.AddSeconds(FindSeconds);
        return Launcher("--close-with-app" + (saved != null ? " --window-placed" : ""));
    }

    // ---- the tray (Settings > About > "Close to the tray"): the window closed, the server goes on, and this icon opens
    // the window again, opens a browser tab, or quits
    static string here, vbs, extra, dataFile, openName;
    static int port = 8086, looks;
    static bool opening;
    static NotifyIcon tray;
    static EventWaitHandle asked;       // another ChartDesk.exe started meanwhile asks for the window

    static bool TrayWanted()
    {
        try { return System.Text.RegularExpressions.Regex.IsMatch(File.ReadAllText(dataFile), "\"closeToTray\"\\s*:\\s*true"); }
        catch { return false; }
    }
    static bool ServerUp()
    {
        try
        {
            using (var c = new System.Net.Sockets.TcpClient())
            {
                var w = c.BeginConnect("127.0.0.1", port, null, null);
                return w.AsyncWaitHandle.WaitOne(1000) && c.Connected;
            }
        }
        catch { return false; }
    }
    static void EnterTray()
    {
        hwnd = IntPtr.Zero; opening = false; looks = 0;
        bool first = tray == null;
        if (first)
        {
            var menu = new ContextMenuStrip();
            var open = menu.Items.Add("Open ChartDesk", null, (o, e) => Reopen());
            open.Font = new System.Drawing.Font(open.Font, System.Drawing.FontStyle.Bold);
            menu.Items.Add("Open in a browser tab", null, (o, e) => Launcher("--close-with-app --open-tab"));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit", null, (o, e) => { Launcher("--stop"); Application.Exit(); });
            tray = new NotifyIcon { Text = "ChartDesk", ContextMenuStrip = menu,
                                    Icon = new System.Drawing.Icon(Path.Combine(here, "icons", "chartdesk.ico"), SystemInformation.SmallIconSize) };
            tray.DoubleClick += (o, e) => Reopen();
        }
        tray.Visible = true;
        if (asked == null) asked = new EventWaitHandle(false, EventResetMode.AutoReset, openName);
        if (first) tray.ShowBalloonTip(4000, "ChartDesk is still running", "Double-click this icon to open it again.", ToolTipIcon.None);
    }
    static void Reopen() { if (!opening) OpenWindow(); }
    static void LeaveTray()
    {
        if (tray != null) tray.Visible = false;
        if (asked != null) { asked.Dispose(); asked = null; }
    }

    static HashSet<IntPtr> before;
    static string exe, placeFile;
    static IntPtr big, small, hwnd = IntPtr.Zero;
    static DateTime deadline;
    static Place saved, last;
    static bool shown;
    static WinEventProc hook;

    /// The new app window, from its creation on: named "127.0.0.1_/" (the browser's name for an app window of this
    /// address) until its page has a title. Put in its place while still hidden; maximised as it is shown.
    static void OnWindowEvent(IntPtr hk, uint ev, IntPtr h, int obj, int child, uint thread, uint time)
    {
        if (obj != 0 || !opening || (hwnd != IntPtr.Zero && h != hwnd)) return;
        if (hwnd == IntPtr.Zero)
        {
            if (before.Contains(h) || ClassOf(h) != "Chrome_WidgetWin_1" || !TitleOf(h).StartsWith("127.0.0.1_/")) return;
            hwnd = h;
            if (saved != null) saved.Move(h);       // first: the browser answers once the window is up, a blink later
            Tag(h, exe);
            SetIcons();
        }
        if (ev == EVENT_SHOW && !shown)
        {
            shown = true;
            LeaveTray();
            if (saved != null) saved.Finish(h);
        }
    }

    static void Tick()
    {
        if (hwnd == IntPtr.Zero && !opening)
        {
            if (asked != null && asked.WaitOne(0)) { Reopen(); return; }
            if (++looks % 10 == 0 && !ServerUp()) Application.Exit();       // stopped from a browser tab
            return;
        }
        if (hwnd == IntPtr.Zero)
        {
            // a browser that names its windows otherwise: found by the page's title
            hwnd = ChartDeskWindows().FirstOrDefault(h => !before.Contains(h));
            if (hwnd == IntPtr.Zero) { if (DateTime.UtcNow > deadline) { if (tray != null) EnterTray(); else Application.Exit(); } return; }
            Tag(hwnd, exe);
            shown = true;
            LeaveTray();
            if (saved != null) { saved.Move(hwnd); saved.Finish(hwnd); }
        }
        if (!IsWindow(hwnd)) { if (TrayWanted() && ServerUp()) EnterTray(); else Application.Exit(); return; }
        SetIcons();
        if (!shown) return;
        var p = Place.Of(hwnd);
        if (p != null && (last == null || p.ToString() != last.ToString())) { last = p; p.Write(placeFile); }
    }

    static void SetIcons()
    {
        if (big == IntPtr.Zero || SendMessage(hwnd, WM_GETICON, (IntPtr)1, IntPtr.Zero) == big) return;
        SendMessage(hwnd, WM_SETICON, (IntPtr)1 /*ICON_BIG*/, big);
        if (small != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, (IntPtr)0 /*ICON_SMALL*/, small);
    }

    // ---- where the window was: <data folder>\window.txt, "max|normal L T W H  nL nT nW nH" in screen pixels (the place on
    // screen, or for a maximised window its monitor's work area, and the place it restores to)
    class Place
    {
        bool max; int[] r, n;

        public static Place Of(IntPtr h)
        {
            if (IsIconic(h) || !IsWindowVisible(h)) return null;
            RECT w; var wp = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            var mi = new MONITORINFO { size = Marshal.SizeOf(typeof(MONITORINFO)) };
            if (!GetWindowRect(h, out w) || !GetWindowPlacement(h, ref wp) || !GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return null;
            if (w.L == mi.monitor.L && w.T == mi.monitor.T && w.R == mi.monitor.R && w.B == mi.monitor.B) return null;   // full screen
            bool z = IsZoomed(h);
            return new Place { max = z, r = Box(z ? mi.work : w), n = Box(z ? wp.normal : w) };
        }
        /// 1920 x 1080 (at the monitor's scale) in the middle of the main monitor, or what of it fits there.
        public static Place Usual()
        {
            var at = new RECT { L = 0, T = 0, R = 1, B = 1 };
            var mi = new MONITORINFO { size = Marshal.SizeOf(typeof(MONITORINFO)) };
            IntPtr m = MonitorFromRect(ref at, 1 /*the main one*/);
            uint dx = 96, dy = 96;
            if (!GetMonitorInfo(m, ref mi)) return null;
            try { GetDpiForMonitor(m, 0, out dx, out dy); } catch { }
            int W = mi.work.R - mi.work.L, H = mi.work.B - mi.work.T;
            int w = Math.Min(W, (int)(1920 * dx / 96)), h = Math.Min(H, (int)(1080 * dx / 96));
            var b = new[] { mi.work.L + (W - w) / 2, mi.work.T + (H - h) / 2, w, h };
            return new Place { max = false, r = b, n = b };
        }
        static int[] Box(RECT x) { return new[] { x.L, x.T, x.R - x.L, x.B - x.T }; }
        public override string ToString() { return (max ? "max" : "normal") + " " + string.Join(" ", r) + " " + string.Join(" ", n); }
        public void Write(string file)
        {
            try { Directory.CreateDirectory(Path.GetDirectoryName(file)); File.WriteAllText(file, ToString()); } catch { }
        }
        public static Place Read(string file)
        {
            try
            {
                var p = File.ReadAllText(file).Trim().Split(' ');
                var v = p.Skip(1).Select(int.Parse).ToArray();
                if (v.Length != 8 || v[2] < 300 || v[3] < 200) return null;
                return new Place { max = p[0] == "max", r = v.Take(4).ToArray(), n = v.Skip(4).ToArray() };
            }
            catch { return null; }
        }
        /// Enough of it (its title bar's middle) on a monitor there is.
        public bool OnScreen()
        {
            int x = r[0] + r[2] / 2, y = r[1] + 20;
            var t = new RECT { L = x - 50, T = y - 10, R = x + 50, B = y + 10 };
            return MonitorFromRect(ref t, 0) != IntPtr.Zero;
        }
        public void Move(IntPtr h)
        {
            // twice: on a monitor of another scale the browser answers the first move with a size of its own
            for (int i = 0; i < 3; i++)
            {
                SetWindowPos(h, IntPtr.Zero, r[0], r[1], r[2], r[3], 0x14 /*no z-order, no activation*/);
                RECT w;
                if (GetWindowRect(h, out w) && Box(w).SequenceEqual(r)) return;
            }
        }
        public void Finish(IntPtr h)
        {
            if (!max) { Move(h); return; }
            ShowWindow(h, 3 /*SW_MAXIMIZE*/);
            var wp = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            if (!GetWindowPlacement(h, ref wp)) return;
            wp.normal = new RECT { L = n[0], T = n[1], R = n[0] + n[2], B = n[1] + n[3] };
            wp.showCmd = 3;
            SetWindowPlacement(h, ref wp);
        }
    }

    // ---- the ChartDesk app windows: visible top-level browser windows whose title ends in
    // "ChartDesk" (the page's title) and is not a browser tab's ("... - Microsoft Edge")
    static string ClassOf(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, s.Capacity); return s.ToString(); }
    static string TitleOf(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, s.Capacity); return s.ToString(); }
    static List<IntPtr> ChartDeskWindows()
    {
        var found = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            if (!IsWindowVisible(h) || ClassOf(h) != "Chrome_WidgetWin_1") return true;
            string t = TitleOf(h);
            if (t.EndsWith("ChartDesk") && !t.Contains("Microsoft") && !t.Contains("Google Chrome"))
                found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    // ---- window identity (AppUserModelID and its relaunch properties) ----
    static void Tag(IntPtr hwnd, string exe)
    {
        var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");    // IPropertyStore
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) != 0 || store == null) return;
        try
        {
            var fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");  // PKEY_AppUserModel_*
            Set(store, fmt, 2, "\"" + exe + "\"");                       // RelaunchCommand
            Set(store, fmt, 3, exe + ",0");                              // RelaunchIconResource
            Set(store, fmt, 4, "ChartDesk");                             // RelaunchDisplayNameResource
            Set(store, fmt, 5, AppId);                                   // ID (last: it applies the rest)
            store.Commit();
        }
        finally { Marshal.ReleaseComObject(store); }
    }

    static void Set(IPropertyStore store, Guid fmt, int pid, string value)
    {
        var key = new PROPERTYKEY { fmtid = fmt, pid = pid };
        var pv = new PROPVARIANT { vt = 31 /*VT_LPWSTR*/, p = Marshal.StringToCoTaskMemUni(value) };
        try { store.SetValue(ref key, ref pv); }
        finally { Marshal.FreeCoTaskMem(pv.p); }
    }

    static string Quote(string s)
    {
        int n = 0;
        while (n < s.Length && s[s.Length - 1 - n] == '\\') n++;
        return "\"" + s.Replace("\"", "\\\"") + new string('\\', n) + "\"";
    }

    // ---- Win32 ----
    const int WM_GETICON = 0x007F, WM_SETICON = 0x0080;
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    const uint EVENT_SHOW = 0x8002, EVENT_NAME = 0x800C;
    delegate void WinEventProc(IntPtr hk, uint ev, IntPtr h, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc f, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromRect(ref RECT r, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int type, out uint x, out uint y);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int size; public RECT monitor, work; public int flags; }
    [StructLayout(LayoutKind.Sequential)] struct WINDOWPLACEMENT { public int length, flags, showCmd, minX, minY, maxX, maxY; public RECT normal; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr inst, string name, int type, int cx, int cy, int flags);
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string id);

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PROPERTYKEY { public Guid fmtid; public int pid; }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        void GetCount(out uint c);
        void GetAt(uint i, out PROPERTYKEY k);
        void GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
        void SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
        void Commit();
    }
}
