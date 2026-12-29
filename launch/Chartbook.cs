// ChartBook.exe (local fork): one double-click starts Chartbook and closes its server with the
// last app window. It runs "Start Chartbook (Windows).vbs" --close-with-app from its own folder,
// passing on any arguments (for example --port 8090). Built by tools\build-exe.ps1 (Windows'
// own C# compiler, no install), which a git post-commit hook reruns after every commit.
//
// Taskbar: the app window belongs to Edge (or Chrome), so Windows would show and pin it as the
// browser. ChartBook.exe waits for the new Chartbook window and gives it Chartbook's identity:
// its own AppUserModelID (its own taskbar button), Chartbook's icon, and a relaunch command that
// points back here, so "Pin to taskbar" pins ChartBook.exe with Chartbook's icon.
//
// Place: the browser opens every app window at its own default size (half of a wide screen). ChartBook.exe keeps where the window was
// (class Place; 1920 x 1080 in the middle at first) and puts the new one there as it appears. --window-placed tells the page (js/desktop.js) to
// leave its size alone. It stays running,
// with no window, until that window closes (it keeps the icon alive and puts it back if the
// browser replaces it), then exits.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

static class ChartbookLauncher
{
    const string AppId = "SummonLabs.Chartbook";
    const int FindSeconds = 60;

    [STAThread]
    static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { }       // real pixels on every monitor
        here = AppDomain.CurrentDomain.BaseDirectory;
        vbs = Path.Combine(here, "Start Chartbook (Windows).vbs");
        if (!File.Exists(vbs))
        {
            MessageBox.Show("ChartBook's launcher is missing: " + vbs, "ChartBook",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return 1;
        }
        // The exe's own taskbar identity too, should Windows ever show it.
        try { SetCurrentProcessExplicitAppUserModelID(AppId); } catch { }

        exe = Process.GetCurrentProcess().MainModule.FileName;
        string data = Path.Combine(here, "userdata");
        bool attach = false;
        var fwd = ReadArgs(args, ref data, ref attach);
        placeFile = Path.Combine(data, "window.txt");
        titleFile = Path.Combine(data, "title.txt");
        dataFile = Path.Combine(data, "userdata.json");
        extra = string.Join(" ", fwd.Select(Quote));
        // running already, or just starting: that one shows its window (unless --attach explicitly replaces helper)
        openName = "Local\\Chartbook.open." + port + "." + data.ToLowerInvariant().Replace('\\', '/');
        if (!First() && !attach) return 0;

        // the theme is known before any window is: its first frame has the right icon and title bar
        overlay = new TitleOverlay();
        overlay.RefreshPrefs(dataFile);
        LoadThemeIcons(overlay.Theme);
        overlay.WatchTheme(Path.Combine(data, "theme.txt"), () =>
        {
            if (hwnd == IntPtr.Zero || !shown) return;
            SyncOverlay();
            overlay.Update();       // painted now
            SetIcons();
        });

        // heard from its first moment: the window is there some 50 ms before it is shown
        hook = OnWindowEvent;
        SetWinEventHook(EVENT_FOREGROUND, EVENT_FOREGROUND, IntPtr.Zero, hook, 0, 0, 0x0002 /*WINEVENT_SKIPOWNPROCESS*/);
        Listen(IntPtr.Zero);

        if (attach)
        {
            hwnd = ChartbookWindows().FirstOrDefault();
            if (hwnd != IntPtr.Zero)
            {
                opening = false; shown = everShown = true;
                Tag(hwnd, exe);
                SetIcons();
                overlay.Seed();
                SyncOverlay();
            }
            else if (!OpenWindow()) return 1;
        }
        else if (!OpenWindow()) return 1;
        ShowTray();
        var timer = new System.Windows.Forms.Timer { Interval = 200 };
        timer.Tick += (o, e) => Tick();
        timer.Start();
        Application.Run();
        GC.KeepAlive(hook);
        if (overlay != null) { overlay.Dispose(); overlay = null; }
        if (tray != null) tray.Dispose();
        if (asked != null) asked.Dispose();
        if (iconOwner != null) iconOwner.Dispose();
        return 0;
    }

    /// The arguments for the launcher (all but --attach); --port and --userdata are read here too, written
    /// "--port 8090" or "--port=8090" as launch.py takes them.
    static List<string> ReadArgs(string[] args, ref string data, ref bool attach)
    {
        var fwd = new List<string>();
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--attach") { attach = true; continue; }
            fwd.Add(a);
            int eq = a.IndexOf('=');
            string name = eq > 0 ? a.Substring(0, eq) : a, value = eq > 0 ? a.Substring(eq + 1) : null;
            if (name != "--userdata" && name != "--port") continue;
            if (eq <= 0 && i + 1 < args.Length) { value = args[++i]; fwd.Add(value); }
            if (string.IsNullOrEmpty(value)) continue;
            int n;
            if (name == "--userdata") data = Path.GetFullPath(value);
            else if (int.TryParse(value, out n)) port = n;
        }
        return fwd;
    }

    /// pythonw.exe on PATH, started without the two scripts between: on a busy PC Windows can take seconds over every
    /// program of the chain. null: launch\\Chartbook.vbs looks on (the py launcher, the registry, the Store's Python).
    static string PythonOnPath(string path)
    {
        foreach (string p in (path ?? "").Split(';'))
        {
            string d = Environment.ExpandEnvironmentVariables(p.Replace("\"", "").Trim());
            if (d.Length == 0 || d.IndexOf("\\Microsoft\\WindowsApps", StringComparison.OrdinalIgnoreCase) >= 0) continue;
            try { string f = Path.Combine(d, "pythonw.exe"); if (File.Exists(f)) return f; } catch (ArgumentException) { }
        }
        return null;
    }

    /// Run the launcher (launch\\launch.py) with `options` before the arguments this exe was given.
    static bool Launcher(string options)
    {
        string py = PythonOnPath(Environment.GetEnvironmentVariable("PATH")), rest = " " + options + (extra.Length > 0 ? " " + extra : "");
        var psi = new ProcessStartInfo
        {
            FileName = py ?? Path.Combine(Environment.SystemDirectory, "wscript.exe"),
            Arguments = py != null ? Quote(Path.Combine(here, "launch", "launch.py")) + rest + " --gui" : "//nologo " + Quote(vbs) + rest,
            WorkingDirectory = here,
            UseShellExecute = false,
        };
        try { Process.Start(psi); return true; }
        catch (Exception e)
        {
            MessageBox.Show("ChartBook could not start: " + e.Message, "ChartBook",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return false;
        }
    }

    /// Open the app window (and start the server when it is not running).
    static bool OpenWindow()
    {
        before = new HashSet<IntPtr>(ChartbookWindows());
        hwnd = IntPtr.Zero; shown = false; last = null; opening = true;
        if (hook != null) Listen(IntPtr.Zero);
        saved = Place.Read(placeFile);
        if (saved == null || !saved.OnScreen()) saved = Place.Usual();      // a first start, or its monitor is gone
        openedAt = DateTime.UtcNow;
        deadline = openedAt.AddSeconds(FindSeconds);
        return Launcher("--close-with-app" + (saved != null ? " --window-placed" : ""));
    }

    // ---- the tray: the icon is there as long as this program runs, and brings the window to the front, opens a browser
    // tab, or quits. With Settings > About > "Close to the tray" the window can be closed while the server goes on, and the
    // icon opens it again; without, closing the window ends this program and its icon
    static string here, vbs, extra, dataFile, openName;
    static int port = 8086, looks;
    static bool opening;
    static NotifyIcon tray;
    static Mutex iconOwner;             // a second window's program shows no second icon: one of them holds this
    static bool holdsIcon;
    static DateTime quitBy = DateTime.MinValue;         // Quit was chosen: the window has until then to close
    static EventWaitHandle asked;       // another ChartBook.exe started meanwhile asks for the window
    static DateTime openedAt;
    const int PatientSeconds = 30;      // a start may take this long; asked again after it, the window is opened anew

    /// Whether this is the only ChartBook.exe of this port and data folder. Windows makes the event for one of several
    /// started at once; the others ask that one for its window, and let it come to the front in their place.
    static bool First()
    {
        bool made;
        asked = new EventWaitHandle(false, EventResetMode.AutoReset, openName, out made);
        if (made) return true;
        AllowSetForegroundWindow(-1 /*ASFW_ANY*/);
        asked.Set();
        return false;
    }
    /// Another ChartBook.exe was started: its window to the front. One that is still on its way is waited for.
    static void Asked()
    {
        if (quitBy > DateTime.UtcNow) return;
        if (opening && DateTime.UtcNow < openedAt.AddSeconds(PatientSeconds)) return;
        if (opening) OpenWindow(); else Reopen();
    }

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
    /// The icon, unless another ChartBook.exe of this data folder shows it (asked again by Tick: that one may end first).
    static bool ShowTray()
    {
        if (!holdsIcon)
        {
            if (iconOwner == null) iconOwner = new Mutex(false, openName + ".icon");
            try { holdsIcon = iconOwner.WaitOne(0); } catch (AbandonedMutexException) { holdsIcon = true; }
            if (!holdsIcon) return false;
        }
        if (tray != null) return true;
        var menu = new ContextMenuStrip();
        var open = menu.Items.Add("Open ChartBook", null, (o, e) => Reopen());
        open.Font = new System.Drawing.Font(open.Font, System.Drawing.FontStyle.Bold);
        menu.Items.Add("Open in a browser tab", null, (o, e) => Launcher("--close-with-app --open-tab"));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, (o, e) => Quit());
        tray = new NotifyIcon { Text = "ChartBook", ContextMenuStrip = menu,
                                Icon = new System.Drawing.Icon(ThemeIconPath(here, iconTheme), SystemInformation.SmallIconSize) };
        tray.DoubleClick += (o, e) => Reopen();
        tray.Visible = true;
        return true;
    }
    /// The window closes as by its own button (the page saves what it has), then the server stops. A window that stays open
    /// (the page asks something) keeps both.
    static void Quit()
    {
        if (hwnd != IntPtr.Zero && IsWindow(hwnd))
        {
            quitBy = DateTime.UtcNow.AddSeconds(5);
            PostMessage(hwnd, 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero);
            return;
        }
        Launcher("--stop");
        Application.Exit();
    }
    static bool told;           // the balloon was shown
    static void EnterTray()
    {
        if (overlay != null) { overlay.HideOverlay(); overlay.Detach(); }
        hwnd = IntPtr.Zero; opening = false; looks = 0;
        if (!ShowTray()) { Application.Exit(); return; }        // another window's program has the icon, and stays
        if (told) return;
        told = true;
        tray.ShowBalloonTip(4000, "ChartBook is still running", "Double-click this icon to open it again.", ToolTipIcon.None);
    }
    static void Reopen()
    {
        if (opening) return;
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) { OpenWindow(); return; }
        if (IsIconic(hwnd)) ShowWindow(hwnd, 9 /*SW_RESTORE*/);
        SetForegroundWindow(hwnd);
    }

    static HashSet<IntPtr> before;
    static string exe, placeFile, titleFile, iconTheme;     // iconTheme: the theme `big` and `small` were loaded for
    static IntPtr big, small, hwnd = IntPtr.Zero;
    static DateTime deadline;
    static Place saved, last;
    static bool shown, moving, everShown;
    static WinEventProc hook;
    static TitleOverlay overlay;

    static readonly List<IntPtr> hooks = new List<IntPtr>();
    static IntPtr heard = (IntPtr)(-1);         // the window Listen was last called for
    /// Hear what happens to window `h` alone, or (none yet) to every new window. Every program's windows, and the mouse
    /// pointer itself, report each move of theirs: thousands a second, none of them ours.
    static void Listen(IntPtr h)
    {
        if (h == heard) return;
        heard = h;
        foreach (IntPtr k in hooks) UnhookWinEvent(k);
        hooks.Clear();
        uint pid = 0, tid = h == IntPtr.Zero ? 0 : GetWindowThreadProcessId(h, out pid);
        uint[] events = h == IntPtr.Zero ? new uint[] { EVENT_SHOW, EVENT_NAME }
            : new uint[] { EVENT_MOVESIZESTART, EVENT_MOVESIZEEND, EVENT_MIN_START, EVENT_MIN_END, EVENT_SHOW, EVENT_HIDE, EVENT_LOCATION, EVENT_NAME };
        foreach (uint e in events) hooks.Add(SetWinEventHook(e, e, IntPtr.Zero, hook, pid, tid, 0x0002 /*WINEVENT_SKIPOWNPROCESS*/));
    }

    static void BeginDrag()
    {
        if (moving) return;
        moving = true;          // the overlay stays and follows the window (Follow)
        if (overlay != null) overlay.Loosen();
    }
    static void EndDrag()
    {
        moving = false;
        if (overlay == null) return;
        overlay.Tighten();
        overlay.InvalidateGeometry();
        if (shown) SyncOverlay();
    }

    static void SyncOverlay()
    {
        if (overlay != null) overlay.Sync(hwnd, dataFile);
    }

    /// The new app window, from its creation on: named "127.0.0.1_/" (the browser's name for an app window of this
    /// address) or by its page's title. Put in its place while still hidden; maximised as it is shown.
    static void OnWindowEvent(IntPtr hk, uint ev, IntPtr h, int obj, int child, uint thread, uint time)
    {
        if (obj != 0 || child != 0) return;
        if (hwnd != IntPtr.Zero && h == hwnd)
        {
            if (ev == EVENT_MOVESIZESTART)
            {
                BeginDrag();
                return;
            }
            if (ev == EVENT_MOVESIZEEND)
            {
                EndDrag();
                return;
            }
            if (ev == EVENT_MIN_START || ev == EVENT_HIDE)
            {
                if (overlay != null) overlay.HideOverlay();
                return;
            }
            // moved with the mouse button down: a drag, should the browser not have said so
            if (!moving && shown && ev == EVENT_LOCATION && (GetAsyncKeyState(0x01 /*VK_LBUTTON*/) & 0x8000) != 0) BeginDrag();
            if (moving)
            {
                if (ev == EVENT_LOCATION && overlay != null) overlay.Follow(hwnd);
                return;
            }
            if (shown) SyncOverlay();
            if (!opening) return;
        }
        else if (hwnd != IntPtr.Zero && ev == EVENT_FOREGROUND)
        {
            if (!moving && shown) SyncOverlay();
            if (!opening) return;
        }
        if (!opening || (hwnd != IntPtr.Zero && h != hwnd)) return;
        bool up = ev == EVENT_SHOW;
        if (hwnd == IntPtr.Zero)
        {
            if (before.Contains(h) || ClassOf(h) != "Chrome_WidgetWin_1") return;
            string t = TitleOf(h);
            if (!t.StartsWith("127.0.0.1_/") && !IsAppTitle(t)) return;
            hwnd = h;
            if (saved != null) saved.Move(h);       // first: the browser answers once the window is up, a blink later
            Tag(h, exe);
            overlay.Attach(h, dataFile);            // still hidden: its title bar never shows another colour
            SetIcons();
            overlay.Seed();
            up |= IsWindowVisible(h);               // named after it was shown: no EVENT_SHOW is left to wait for
        }
        if (up && !shown)
        {
            shown = everShown = true; opening = false;
            if (saved != null) saved.Finish(h);
            SyncOverlay();
        }
    }

    static void Tick()
    {
        if (asked != null && asked.WaitOne(0)) { Asked(); return; }
        if (hwnd == IntPtr.Zero && !opening)
        {
            if (overlay != null) { overlay.HideOverlay(); overlay.RefreshPrefs(dataFile); }     // a browser tab can change the theme
            if (++looks % 25 == 0 && !ServerUp()) Application.Exit();       // stopped from a browser tab
            return;
        }
        if (hwnd == IntPtr.Zero)
        {
            // a browser that names its windows otherwise: found by the page's title
            hwnd = ChartbookWindows().FirstOrDefault(h => !before.Contains(h));
            if (hwnd == IntPtr.Zero) { if (DateTime.UtcNow > deadline) { if (everShown) EnterTray(); else Application.Exit(); } return; }
            Tag(hwnd, exe);
            overlay.Seed();
            shown = everShown = true; opening = false;
            if (saved != null) { saved.Move(hwnd); saved.Finish(hwnd); }
        }
        if (!IsWindow(hwnd))
        {
            if (overlay != null) overlay.HideOverlay();
            if (quitBy > DateTime.UtcNow) { hwnd = IntPtr.Zero; Quit(); return; }
            if (TrayWanted() && ServerUp()) EnterTray(); else Application.Exit();
            return;
        }
        if (shown) Listen(hwnd);
        if (!holdsIcon && ++looks % 25 == 0) ShowTray();
        if (!moving) SetIcons();        // it asks the browser's window, which is busy in a drag
        if (!shown) return;
        if (moving)
        {
            if ((GetAsyncKeyState(0x01 /*VK_LBUTTON*/) & 0x8000) == 0) EndDrag();
            else if (overlay != null && overlay.DpiChanged(hwnd)) SyncOverlay();        // dragged to a monitor of another scale
            return;
        }
        SyncOverlay();
        var p = Place.Of(hwnd);
        if (p != null && (last == null || p.ToString() != last.ToString())) { last = p; p.Write(placeFile); }
    }

    // ---- the title bar as it is seen: an owned, click-through window over all of the browser's own, which Edge paints
    // black whatever colours Windows is given. Solid from end to end (nothing is blended with what is under it, so every
    // monitor shows it alike): the icon, the title with ▲ +0.01% / ▼ -0.01% / ■ 0.00% in real scheme colors, the buttons.
    // The clicks go through to the browser's ----
    sealed class TitleOverlay : Form
    {
        static readonly Regex TitleRe = new Regex(@"^(.*?)([▲▼■](?:\s*[+\-]?\d+(?:\.\d+)?%)?)(.*)$", RegexOptions.Compiled);
        static readonly Color LightTextActive = ThemeCaptionText("light");

        IntPtr ownerHwnd = IntPtr.Zero;
        bool visibleNow = false;
        int lastX, lastY, lastW, lastH;
        int lastLeftPad, lastRightPad, lastTopInset;        // from the window's frame to the overlay, for MoveFast
        IntPtr captionHwnd = IntPtr.Zero;   // the window ApplyCaptionTheme coloured
        bool captionActive;
        const double ButtonDip = 46;
        static readonly string GlyphFont = HasFont("Segoe Fluent Icons") ? "Segoe Fluent Icons" : "Segoe MDL2 Assets";
        int hover = -1;                     // the button under the pointer from the right: 0 close, 1 maximise, 2 minimise
        bool zoomed, drawnZoomed;
        IntPtr drawnIcon = IntPtr.Zero;
        string shape = "";                  // the size its corners were cut for
        int border;                         // the frame's thin line, which this window lies over at the sides and in part at the top
        bool round;                         // its corners are
        readonly System.Windows.Forms.Timer pointer = new System.Windows.Forms.Timer { Interval = 30 };
        IntPtr pageHwnd = IntPtr.Zero;      // the browser's page inside the window: its top is the title bar's bottom
        string lastTitle = "", prefix = "", accent = "", suffix = "";
        string theme = "ember-gold", scheme = "green-red";
        DateTime lastSettingsStamp = DateTime.MinValue, lastPrefsCheck = DateTime.MinValue;
        Color curBg = Color.Black, curBase = Color.White, curAccent = Color.White;
        uint curDpi = 96;
        Font cachedFont;
        uint fontDpi = 0;

        public string Theme { get { return theme; } }

        public void InvalidateGeometry() { pageHwnd = IntPtr.Zero; }

        // ---- the title bar's own colours: --surface-1 and --text of css/tokens.css
        static Color ThemeCaptionBg(string th)
        {
            switch (NormTheme(th))
            {
                case "bone-ink": return Color.FromArgb(0x16, 0x15, 0x11);
                case "midnight-blue": return Color.FromArgb(0x07, 0x12, 0x25);
                case "amethyst-night": return Color.FromArgb(0x0E, 0x09, 0x19);
                case "lantern-green": return Color.FromArgb(0x08, 0x13, 0x0D);
                case "light": return Color.FromArgb(0xF8, 0xF8, 0xF6);
                default: return Color.FromArgb(0x14, 0x0D, 0x05);
            }
        }
        static Color ThemeCaptionText(string th)
        {
            switch (NormTheme(th))
            {
                case "bone-ink": return Color.FromArgb(0xDF, 0xD9, 0xCE);
                case "midnight-blue": return Color.FromArgb(0xDC, 0xE4, 0xF0);
                case "amethyst-night": return Color.FromArgb(0xE1, 0xDA, 0xEC);
                case "lantern-green": return Color.FromArgb(0xE7, 0xE5, 0xD8);
                case "light": return Color.FromArgb(0x17, 0x18, 0x1C);
                default: return Color.FromArgb(0xE8, 0xDE, 0xD4);
            }
        }
        static int ToColorRef(Color c) { return c.R | (c.G << 8) | (c.B << 16); }

        /// The title's text colour: the theme's, or in an inactive window that at 65 % over the title bar.
        static Color TextFor(string th, bool active)
        {
            Color t = ThemeCaptionText(th), b = ThemeCaptionBg(th);
            return active ? t : Mix(t, b, 65);
        }
        static Color Mix(Color a, Color b, int pct)
        {
            return Color.FromArgb((a.R * pct + b.R * (100 - pct)) / 100, (a.G * pct + b.G * (100 - pct)) / 100, (a.B * pct + b.B * (100 - pct)) / 100);
        }

        static Color ThemeBorder(string th) { return Mix(ThemeCaptionText(th), ThemeCaptionBg(th), 20); }

        /// How thick the line is that Windows draws around `target`: none around a maximised one.
        static int BorderOf(IntPtr target, double scale)
        {
            if (IsZoomed(target)) return 0;
            int px = 0;
            try { if (DwmGetWindowAttribute(target, 37 /*DWMWA_VISIBLE_FRAME_BORDER_THICKNESS*/, out px, 4) == 0 && px > 0 && px <= 4 * scale) return px; } catch { }
            return Math.Max(1, (int)Math.Round(scale));
        }

        /// The theme's colours for the title bar and frame Windows draws of `target` (Windows 11). Edge accepts them and
        /// still paints its own opaque black bar in its client area over them, which this window covers.
        static void ApplyCaptionTheme(IntPtr target, string th)
        {
            try
            {
                Color b = ThemeCaptionBg(th), t = ThemeCaptionText(th);
                int dark = NormTheme(th) == "light" ? 0 : 1, bg = ToColorRef(b), text = ToColorRef(t), edge = ToColorRef(ThemeBorder(th));
                DwmSetWindowAttribute(target, 20 /*DWMWA_USE_IMMERSIVE_DARK_MODE*/, ref dark, 4);
                DwmSetWindowAttribute(target, 34 /*DWMWA_BORDER_COLOR*/, ref edge, 4);
                DwmSetWindowAttribute(target, 35 /*DWMWA_CAPTION_COLOR*/, ref bg, 4);
                DwmSetWindowAttribute(target, 36 /*DWMWA_TEXT_COLOR*/, ref text, 4);
            }
            catch { }
        }

        /// The theme's title bar for `target`: when it is new here, and again as it is activated or deactivated, should
        /// the browser have set its own meanwhile. A changed theme is applied by RefreshPrefs.
        public void Attach(IntPtr target, string settingsPath)
        {
            RefreshPrefs(settingsPath);
            bool active = GetForegroundWindow() == target;
            if (target == captionHwnd && active == captionActive) return;
            captionHwnd = target; captionActive = active;
            ApplyCaptionTheme(target, theme);
        }
        public void Detach() { captionHwnd = IntPtr.Zero; }

        public bool DpiChanged(IntPtr target)
        {
            try { return visibleNow && GetDpiForWindow(target) != curDpi; } catch { return false; }
        }

        /// A drag begins: this window is nobody's until it ends. A window owned by another program's shares one input queue
        /// with it, and the browser's drag waited for its turn there. (It is in front already, and stays so.)
        public void Loosen()
        {
            loose = true;
            pointer.Stop();
            if (hover >= 0) { hover = -1; Invalidate(); }
            if (IsHandleCreated && ownerHwnd != IntPtr.Zero) SetOwnerWindow(Handle, IntPtr.Zero);
            ownerHwnd = IntPtr.Zero;
        }
        public void Tighten() { loose = false; }        // Sync gives it its owner again
        bool loose, following;
        IntPtr followed;
        const int WM_FOLLOW = 0x8001;       // WM_APP + 1

        /// The window moved: this one goes there once, after the moves already reported (they are all heard before a posted
        /// message is).
        public void Follow(IntPtr target)
        {
            followed = target;
            if (following || !IsHandleCreated) return;
            following = PostMessage(Handle, WM_FOLLOW, IntPtr.Zero, IntPtr.Zero);
        }

        /// Where the window is now: its frame and nothing else is looked at.
        void MoveFast(IntPtr target)
        {
            if (!visibleNow || !IsHandleCreated) return;
            RECT ef;
            if (DwmGetWindowAttribute(target, 9 /*DWMWA_EXTENDED_FRAME_BOUNDS*/, out ef, 16 /*sizeof RECT*/) != 0
                && !GetWindowRect(target, out ef)) return;
            int x = ef.L + lastLeftPad, y = ef.T + lastTopInset, w = (ef.R - lastRightPad) - x;
            if (w < 60) { HideOverlay(); return; }
            if (x == lastX && y == lastY && w == lastW) return;
            bool sameW = w == lastW;
            lastX = x; lastY = y; lastW = w;
            if (!sameW) CutCorners(w, lastH, IsZoomed(target) || Arranged(target));
            SetWindowPos(Handle, IntPtr.Zero, x, y, w, lastH, 0x0004 /*SWP_NOZORDER*/ | 0x0010 /*SWP_NOACTIVATE*/ | (sameW ? 0x0001u /*SWP_NOSIZE*/ : 0u));
        }

        /// Height of the title bar from `titleTop` to the page. 0 when the page starts at the frame's top (full
        /// screen: there is no title bar); the usual height when no page was found (`pageTop` null).
        static int TitleHeight(int? pageTop, int frameTop, int titleTop, double scale)
        {
            if (pageTop == null) return frameTop + (int)Math.Round(30 * scale) - titleTop;
            return pageTop.Value <= frameTop + 1 ? 0 : pageTop.Value - titleTop;
        }

        /// The page's top now. Looked at every time (full screen can have the same frame as a maximised window),
        /// searched for only when the page known so far is gone.
        int? PageTop(IntPtr target)
        {
            RECT r;
            if (pageHwnd != IntPtr.Zero && IsWindowVisible(pageHwnd) && GetAncestor(pageHwnd, 2 /*GA_ROOT*/) == target
                && GetWindowRect(pageHwnd, out r)) return r.T;
            IntPtr found = IntPtr.Zero;         // the first one shown, else the first
            EnumChildWindows(target, (ch, l) =>
            {
                if (ClassOf(ch) != "Chrome_RenderWidgetHostHWND") return true;
                bool seen = IsWindowVisible(ch);
                if (seen || found == IntPtr.Zero) found = ch;
                return !seen;
            }, IntPtr.Zero);
            pageHwnd = found;
            if (found != IntPtr.Zero && GetWindowRect(found, out r)) return r.T;
            return null;
        }

        // the last quote title (title.txt), drawn while a new window's own title is still a placeholder
        static readonly Regex PendingRe = new Regex(@"^(?:127\.0\.0\.1_/.*|(?:\S+ · )?Chart[Bb]ook)$", RegexOptions.Compiled);
        const int SeedSeconds = 6;
        string seedTitle, savedTitle;
        DateTime seedUntil;

        /// A window was just found: its placeholder title shows the last quote title for at most SeedSeconds.
        public void Seed()
        {
            seedTitle = null;
            try
            {
                string t = File.ReadAllText(titleFile, Encoding.UTF8).Trim();
                if (TitleRe.IsMatch(t) && IsAppTitle(t)) seedTitle = savedTitle = t;
            }
            catch { }
            seedUntil = DateTime.UtcNow.AddSeconds(SeedSeconds);
        }

        static void SaveTitle(string t)
        {
            try { Directory.CreateDirectory(Path.GetDirectoryName(titleFile)); File.WriteAllText(titleFile, t); } catch { }
        }

        public TitleOverlay()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            DoubleBuffered = true;
            ResizeRedraw = true;            // the title's "..." moves with the width
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Color.Black;
            pointer.Tick += (o, e) => FollowPointer();
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.Style |= unchecked((int)0x80000000) /*WS_POPUP*/;
                cp.ExStyle |= 0x08000000 /*WS_EX_NOACTIVATE*/
                            | 0x00000080 /*WS_EX_TOOLWINDOW*/
                            | 0x00000020 /*WS_EX_TRANSPARENT*/
                            | 0x00080000 /*WS_EX_LAYERED*/;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            SetLayeredWindowAttributes(Handle, 0, 255, 2 /*LWA_ALPHA*/);
            try
            {
                int ncrp = 1 /*DWMNCRP_DISABLED*/;
                DwmSetWindowAttribute(Handle, 2, ref ncrp, 4);
                int corner = 1 /*DWMWCP_DONOTROUND*/;
                DwmSetWindowAttribute(Handle, 33, ref corner, 4);
            }
            catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0084 /*WM_NCHITTEST*/) { m.Result = (IntPtr)(-1) /*HTTRANSPARENT*/; return; }
            if (m.Msg == 0x0021 /*WM_MOUSEACTIVATE*/) { m.Result = (IntPtr)3 /*MA_NOACTIVATE*/; return; }
            if (m.Msg == WM_FOLLOW) { following = false; MoveFast(followed); return; }
            base.WndProc(ref m);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { pointer.Dispose(); if (watcher != null) watcher.Dispose(); }
            if (disposing && cachedFont != null) { cachedFont.Dispose(); cachedFont = null; }
            base.Dispose(disposing);
        }

        public void HideOverlay()
        {
            pointer.Stop();
            hover = -1;
            if (!visibleNow) return;
            visibleNow = false;
            if (IsHandleCreated) ShowWindow(Handle, 0 /*SW_HIDE*/);
        }

        public static string NormTheme(string t)
        {
            if (t == "walnut" || t == "gold") return "ember-gold";
            if (t == "dark" || t == "midnight") return "midnight-blue";
            if (t == "ember-gold" || t == "bone-ink" || t == "midnight-blue" || t == "amethyst-night" || t == "lantern-green" || t == "light")
                return t;
            return "ember-gold";
        }

        public void RefreshPrefs(string path)
        {
            if (string.IsNullOrEmpty(path)) return;
            var now = DateTime.UtcNow;
            if (now < toldUntil || (now - lastPrefsCheck).TotalMilliseconds < 250.0) return;
            lastPrefsCheck = now;
            bool changed = false;
            try
            {
                if (!File.Exists(path)) return;
                var wt = File.GetLastWriteTimeUtc(path);
                if (wt == lastSettingsStamp) return;
                string json = File.ReadAllText(path, Encoding.UTF8);
                lastSettingsStamp = wt;         // only once it was read: a file held by the server is read next time
                string nextTheme = theme;
                var tm = Regex.Match(json, "\"theme\"\\s*:\\s*\"([a-z\\-]+)\"");
                if (tm.Success) nextTheme = tm.Groups[1].Value;
                if (Regex.IsMatch(json, "\"pageThemesOn\"\\s*:\\s*true"))
                {
                    var pm = Regex.Match(json, "\"pageThemes\"\\s*:\\s*\\{[^}]*\"chart\"\\s*:\\s*\"([a-z\\-]+)\"");
                    if (pm.Success && pm.Groups[1].Value != "inherit") nextTheme = pm.Groups[1].Value;
                }
                nextTheme = NormTheme(nextTheme);
                if (nextTheme != theme) { theme = nextTheme; changed = true; }
                var sm = Regex.Match(json, "\"scheme\"\\s*:\\s*\"([a-z\\-]+)\"");
                if (sm.Success) scheme = sm.Groups[1].Value;
            }
            catch { }
            if (changed) ThemeChanged();
        }
        void ThemeChanged()
        {
            if (captionHwnd != IntPtr.Zero) ApplyCaptionTheme(captionHwnd, theme);
            LoadThemeIcons(theme);
        }

        /// The page says the colours it has from now on (js/desktop.js sayWindowTheme): the server writes them to theme.txt,
        /// and Windows wakes this program as it does. The settings, saved a second or more later, may still be the ones
        /// before when they are next read: they are left alone for that long.
        public void WatchTheme(string file, Action repaint)
        {
            try
            {
                IntPtr h = Handle;              // the watcher's events come to this window's thread
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                watcher = new FileSystemWatcher(Path.GetDirectoryName(file), Path.GetFileName(file)) { SynchronizingObject = this };
                FileSystemEventHandler heard = (o, e) => { if (HearTheme(file)) repaint(); };
                watcher.Created += heard;
                watcher.Changed += heard;
                watcher.Renamed += (o, e) => heard(o, e);
                watcher.EnableRaisingEvents = true;
            }
            catch { }                           // the saved settings are still read
        }
        FileSystemWatcher watcher;
        DateTime toldUntil = DateTime.MinValue;
        bool HearTheme(string file)
        {
            string text;
            try
            {
                using (var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var r = new StreamReader(f)) text = r.ReadToEnd();
            }
            catch { return false; }
            var m = Regex.Match(text, "^([a-z\\-]+) ([a-z\\-]+)$");
            if (!m.Success) return false;
            toldUntil = DateTime.UtcNow.AddSeconds(5);
            string next = NormTheme(m.Groups[1].Value);
            bool same = next == theme;
            if (same && scheme == m.Groups[2].Value) return false;
            theme = next; scheme = m.Groups[2].Value;
            if (!same) ThemeChanged();
            return true;
        }

        static Color AccentFor(string glyph, string th, string sch, bool darkBg)
        {
            if (glyph.StartsWith("■")) return darkBg ? Color.White : LightTextActive;
            bool up = glyph.StartsWith("▲");
            if (sch == "blue-orange")
            {
                if (up) return darkBg ? Color.FromArgb(0x5A, 0xA9, 0xE6) : Color.FromArgb(0x0F, 0x56, 0xA8);
                return darkBg ? Color.FromArgb(0xFF, 0xA6, 0x4D) : Color.FromArgb(0xC2, 0x5E, 0x00);
            }
            if (sch == "mono")
            {
                if (up) return darkBg ? Color.White : LightTextActive;
                return darkBg ? Color.FromArgb(0x9D, 0xA1, 0xAC) : Color.FromArgb(0x55, 0x58, 0x5F);
            }
            if (!darkBg) return up ? Color.FromArgb(0x00, 0x6B, 0x5E) : Color.FromArgb(0xB7, 0x1C, 0x1C);
            if (up)
            {
                switch (th)
                {
                    case "bone-ink": return Color.FromArgb(0x4E, 0xC9, 0x92);
                    case "midnight-blue": return Color.FromArgb(0x46, 0xCB, 0x9C);
                    case "amethyst-night": return Color.FromArgb(0x50, 0xCC, 0x98);
                    case "lantern-green": return Color.FromArgb(0x5B, 0xD1, 0x9C);
                    default: return Color.FromArgb(0x45, 0xC4, 0x8C);
                }
            }
            switch (th)
            {
                case "bone-ink": return Color.FromArgb(0xF6, 0x8B, 0x80);
                case "midnight-blue": return Color.FromArgb(0xF9, 0x8A, 0x84);
                case "amethyst-night": return Color.FromArgb(0xFA, 0x8E, 0x88);
                case "lantern-green": return Color.FromArgb(0xFA, 0x90, 0x88);
                default: return Color.FromArgb(0xF5, 0x86, 0x7A);
            }
        }

        public void Sync(IntPtr target, string settingsPath)
        {
            if (target == IntPtr.Zero || !IsWindow(target)) { HideOverlay(); return; }
            Attach(target, settingsPath);       // also for a window without an overlay now: another page, minimised, full screen
            if (!IsWindowVisible(target) || IsIconic(target))
            {
                HideOverlay();
                return;
            }
            string title = TitleOf(target);
            var m = TitleRe.Match(title);
            if (m.Success)
            {
                seedTitle = null;
                if (title != savedTitle && IsAppTitle(title)) { savedTitle = title; SaveTitle(title); }
            }
            else if (seedTitle != null)
            {
                if (DateTime.UtcNow < seedUntil && PendingRe.IsMatch(title)) { title = seedTitle; m = TitleRe.Match(title); }
                else seedTitle = null;
            }
            RECT ef;
            if (DwmGetWindowAttribute(target, 9 /*DWMWA_EXTENDED_FRAME_BOUNDS*/, out ef, Marshal.SizeOf(typeof(RECT))) != 0)
            {
                if (!GetWindowRect(target, out ef)) { HideOverlay(); return; }
            }

            uint dpi = 96;
            try { uint d = GetDpiForWindow(target); if (d >= 72) dpi = d; } catch { }
            double scale = dpi / 96.0;
            zoomed = IsZoomed(target);
            int topInset = zoomed ? 0 : 1;           // under the frame's top line
            int titleTop = ef.T + topInset;
            int titleH = TitleHeight(PageTop(target), ef.T, titleTop, scale);
            if (titleH < 18) { HideOverlay(); return; }

            int leftPad = 0, rightPad = 0;
            int x = ef.L + leftPad;
            int y = titleTop;
            int w = (ef.R - rightPad) - x;
            int h = titleH;
            if (w < 60) { HideOverlay(); return; }
            lastLeftPad = leftPad; lastRightPad = rightPad; lastTopInset = topInset;

            bool active = GetForegroundWindow() == target;
            Color bg = ThemeCaptionBg(theme);
            Color baseCol = TextFor(theme, active);
            Color accCol = AccentFor(m.Groups[2].Value, theme, scheme, theme != "light");

            int line = BorderOf(target, scale);
            bool repaint = title != lastTitle || bg != curBg || baseCol != curBase || accCol != curAccent || dpi != curDpi
                        || small != drawnIcon || zoomed != drawnZoomed || line != border;
            bool move = !visibleNow || x != lastX || y != lastY || w != lastW || h != lastH;

            lastTitle = title;
            prefix = m.Success ? m.Groups[1].Value : title;
            accent = m.Groups[2].Value;
            suffix = m.Groups[3].Value;
            drawnIcon = small; drawnZoomed = zoomed; border = line;
            curBg = bg; curBase = baseCol; curAccent = accCol; curDpi = dpi;

            if (!IsHandleCreated) CreateHandle();
            if (ownerHwnd != target && !loose)
            {
                ownerHwnd = target;
                SetOwnerWindow(Handle, target);
            }
            CutCorners(w, h, zoomed || Arranged(target));
            if (!pointer.Enabled && !loose) pointer.Start();
            IntPtr prev = GetWindow(target, 3 /*GW_HWNDPREV*/);
            bool needZ = prev != Handle;
            if (move || needZ)
            {
                bool sameSize = visibleNow && w == lastW && h == lastH;
                lastX = x; lastY = y; lastW = w; lastH = h;
                visibleNow = true;
                uint flags = 0x0010 /*SWP_NOACTIVATE*/ | 0x0040 /*SWP_SHOWWINDOW*/;
                if (sameSize && !repaint) flags |= 0x0001 /*SWP_NOSIZE*/;
                if (needZ)
                    SetWindowPos(Handle, prev, x, y, w, h, flags);
                else
                    SetWindowPos(Handle, IntPtr.Zero, x, y, w, h, flags | 0x0004 /*SWP_NOZORDER*/);
                if (repaint || !sameSize) Invalidate();
            }
            else if (repaint)
            {
                Invalidate();
            }
        }

        static bool HasFont(string name) { using (var f = new Font(name, 10)) return f.Name == name; }
        static bool Arranged(IntPtr h) { try { return IsWindowArranged(h); } catch { return false; } }

        /// Windows 11 rounds the frame's top corners, unless the window is maximised or snapped: so is this one, a pixel in.
        void CutCorners(int w, int h, bool square)
        {
            string s = w + "|" + h + "|" + curDpi + "|" + square;
            if (s == shape) return;
            shape = s;
            round = !square;
            Invalidate();
            int d = (int)Math.Round(16 * curDpi / 96.0);
            SetWindowRgn(Handle, square ? IntPtr.Zero : CreateRoundRectRgn(0, 0, w + 1, h + d, d, d), true);     // Windows owns the region then
        }

        static int ButtonAt(int x, int y, int w, int h, double scale)
        {
            if (y < 0 || y >= h || x >= w) return -1;
            int i = (int)((w - 1 - x) / (ButtonDip * scale));
            return i < 3 ? i : -1;
        }
        void FollowPointer()
        {
            POINT p;
            int now = -1;
            if (visibleNow && GetCursorPos(out p))
            {
                now = ButtonAt(p.X - lastX, p.Y - lastY, lastW, lastH, curDpi / 96.0);
                if (now >= 0 && GetAncestor(WindowFromPoint(p), 2 /*GA_ROOT*/) != ownerHwnd) now = -1;      // something lies over it
            }
            if (now == hover) return;
            hover = now;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e) { Draw(e.Graphics, ClientSize.Width, ClientSize.Height); }

        void Draw(Graphics g, int Width, int Height)
        {
            DrawBar(g, Width, Height);
            DrawBorder(g, Width, Height);
        }

        /// The frame's line again where this window covers it: down both sides, along the top (its first pixel is the frame's
        /// own, above this window) and around the corners.
        void DrawBorder(Graphics g, int width, int height)
        {
            if (border <= 0) return;
            float top = border - 1, d = round ? 2 * (float)(8 * curDpi / 96.0 - border) : 0;
            var inside = new RectangleF(border, top, width - 2 * border, height + 100);
            var was = g.SmoothingMode; var offset = g.PixelOffsetMode;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;      // whole pixels at whole numbers
            using (var br = new SolidBrush(ThemeBorder(theme)))
            using (var p = new System.Drawing.Drawing2D.GraphicsPath(System.Drawing.Drawing2D.FillMode.Alternate))
            {
                p.AddRectangle(new RectangleF(-10, -10, width + 20, height + 200));
                p.StartFigure();
                if (d > 0)
                {
                    p.AddArc(inside.Left, inside.Top, d, d, 180, 90);
                    p.AddArc(inside.Right - d, inside.Top, d, d, 270, 90);
                    p.AddLine(inside.Right, inside.Bottom, inside.Left, inside.Bottom);
                    p.CloseFigure();
                }
                else p.AddRectangle(inside);
                g.FillPath(br, p);
            }
            g.SmoothingMode = was; g.PixelOffsetMode = offset;
        }

        void DrawBar(Graphics g, int Width, int Height)
        {
            double scale = curDpi / 96.0;
            using (var br = new SolidBrush(curBg)) g.FillRectangle(br, 0, 0, Width, Height);
            int icon = (int)Math.Round(16 * scale);
            if (small != IntPtr.Zero)
                using (var ic = Icon.FromHandle(small)) g.DrawIcon(ic, new Rectangle((int)Math.Round(5 * scale), (Height - icon) / 2, icon, icon));
            DrawButtons(g, Width, Height, scale);
            Width -= (int)Math.Round((3 * ButtonDip + 12) * scale);         // the title ends before them
            if (cachedFont == null || fontDpi != curDpi)
            {
                if (cachedFont != null) cachedFont.Dispose();
                cachedFont = new Font("Segoe UI", (float)(12.0 * curDpi / 96.0), FontStyle.Regular, GraphicsUnit.Pixel);
                fontDpi = curDpi;
            }
            var flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter;
            int cx = (int)Math.Round(27 * scale);
            if (prefix.Length > 0)
            {
                int pw = TextRenderer.MeasureText(g, prefix, cachedFont, new Size(int.MaxValue, Height), flags).Width;
                TextRenderer.DrawText(g, prefix, cachedFont, new Rectangle(cx, 0, pw + 2, Height), curBase, flags);
                cx += pw;
            }
            if (accent.Length > 0)
            {
                int aw = TextRenderer.MeasureText(g, accent, cachedFont, new Size(int.MaxValue, Height), flags).Width;
                TextRenderer.DrawText(g, accent, cachedFont, new Rectangle(cx, 0, aw + 2, Height), curAccent, flags);
                cx += aw;
            }
            if (suffix.Length > 0 && cx < Width - 4)
            {
                TextRenderer.DrawText(g, suffix, cachedFont, new Rectangle(cx, 0, Math.Max(0, Width - cx - 4), Height), curBase, flags | TextFormatFlags.EndEllipsis);
            }
        }

        void DrawButtons(Graphics g, int width, int height, double scale)
        {
            string[] glyphs = { "\uE8BB", zoomed ? "\uE923" : "\uE922", "\uE921" };
            var flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.HorizontalCenter;
            using (var font = new Font(GlyphFont, (float)(10 * scale), FontStyle.Regular, GraphicsUnit.Pixel))
                for (int i = 0; i < 3; i++)
                {
                    int left = width - (int)Math.Round((i + 1) * ButtonDip * scale), right = width - (int)Math.Round(i * ButtonDip * scale);
                    var box = new Rectangle(left, 0, right - left, height);
                    Color back = i != hover ? curBg : i == 0 ? Color.FromArgb(0xC4, 0x2B, 0x1C) : Mix(curBase, curBg, 12);
                    if (i == hover) using (var b = new SolidBrush(back)) g.FillRectangle(b, box);
                    TextRenderer.DrawText(g, glyphs[i], font, box, i == hover && i == 0 ? Color.White : curBase, flags);
                }
        }
    }

    static void SetIcons()
    {
        if (big == IntPtr.Zero) return;
        // both are looked at: the browser can replace one alone
        if (SendMessage(hwnd, WM_GETICON, (IntPtr)1, IntPtr.Zero) != big
            || (small != IntPtr.Zero && SendMessage(hwnd, WM_GETICON, (IntPtr)0, IntPtr.Zero) != small))
        {
            SendMessage(hwnd, WM_SETICON, (IntPtr)1 /*ICON_BIG*/, big);
            if (small != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, (IntPtr)0 /*ICON_SMALL*/, small);
        }
    }

    /// icons\\chartbook-(theme).ico, or icons\\chartbook.ico for ember-gold and for a theme without its own.
    static string ThemeIconPath(string hereDir, string th)
    {
        th = TitleOverlay.NormTheme(th);
        string usual = Path.Combine(hereDir, "icons", "chartbook.ico");
        if (th == "ember-gold") return usual;
        string own = Path.Combine(hereDir, "icons", "chartbook-" + th + ".ico");
        return File.Exists(own) ? own : usual;
    }

    /// The theme's icon for the window and the tray. The old one stays when the new one cannot be read.
    static void LoadThemeIcons(string th)
    {
        if (here == null || (iconTheme == th && big != IntPtr.Zero)) return;
        string ico = ThemeIconPath(here, th);
        IntPtr newBig = LoadImage(IntPtr.Zero, ico, 1 /*IMAGE_ICON*/, 256, 256, 0x10 /*LR_LOADFROMFILE*/);
        if (newBig == IntPtr.Zero) return;
        IntPtr oldBig = big, oldSmall = small;
        big = newBig;
        small = LoadImage(IntPtr.Zero, ico, 1, 16, 16, 0x10);
        iconTheme = th;
        if (hwnd != IntPtr.Zero && IsWindow(hwnd))
        {
            SendMessage(hwnd, WM_SETICON, (IntPtr)1 /*ICON_BIG*/, big);
            SendMessage(hwnd, WM_SETICON, (IntPtr)0 /*ICON_SMALL*/, small);
        }
        // only now: the window no longer uses them
        if (oldBig != IntPtr.Zero) DestroyIcon(oldBig);
        if (oldSmall != IntPtr.Zero) DestroyIcon(oldSmall);
        if (tray == null) return;
        try
        {
            var old = tray.Icon;
            tray.Icon = new System.Drawing.Icon(ico, SystemInformation.SmallIconSize);
            if (old != null) old.Dispose();
        }
        catch { }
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

    // ---- the Chartbook app windows: visible top-level browser windows whose title ends in
    // "ChartBook" (the page's title; "Chartbook" before the capital B) and is not a browser tab's ("... - Microsoft Edge")
    static string ClassOf(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, s.Capacity); return s.ToString(); }
    static string TitleOf(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, s.Capacity); return s.ToString(); }
    static List<IntPtr> ChartbookWindows()
    {
        var found = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            if (!IsWindowVisible(h) || ClassOf(h) != "Chrome_WidgetWin_1") return true;
            string t = TitleOf(h);
            if (IsAppTitle(t)) found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found;
    }
    static bool IsAppTitle(string t) { return (t.EndsWith("ChartBook") || t.EndsWith("Chartbook")) && !t.Contains("Microsoft") && !t.Contains("Google Chrome"); }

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
            Set(store, fmt, 4, "ChartBook");                             // RelaunchDisplayNameResource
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
    const uint EVENT_FOREGROUND = 0x0003, EVENT_MOVESIZESTART = 0x000A, EVENT_MOVESIZEEND = 0x000B, EVENT_MIN_START = 0x0016, EVENT_MIN_END = 0x0017;
    const uint EVENT_SHOW = 0x8002, EVENT_HIDE = 0x8003, EVENT_LOCATION = 0x800B, EVENT_NAME = 0x800C;
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    delegate void WinEventProc(IntPtr hk, uint ev, IntPtr h, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr k);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc f, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint crKey, byte alpha, uint flags);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] static extern IntPtr SetWindowLong32(IntPtr h, int idx, IntPtr val);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLong64(IntPtr h, int idx, IntPtr val);
    static void SetOwnerWindow(IntPtr child, IntPtr owner)
    {
        if (IntPtr.Size == 8) SetWindowLong64(child, -8 /*GWLP_HWNDPARENT*/, owner);
        else SetWindowLong32(child, -8 /*GWLP_HWNDPARENT*/, owner);
    }
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
    [DllImport("user32.dll")] static extern bool IsWindowArranged(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int sz);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int sz);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int sz);
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);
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
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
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
