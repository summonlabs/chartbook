// ChartDesk.exe (local fork): one double-click starts ChartDesk and closes its server with the
// last app window. It runs "Start ChartDesk (Windows).vbs" --close-with-app from its own folder,
// passing on any arguments (for example --port 8090). Built by tools\build-exe.ps1 (Windows'
// own C# compiler, no install), which a git post-commit hook reruns after every commit.
//
// Taskbar: the app window belongs to Edge (or Chrome), so Windows would show and pin it as the
// browser. ChartDesk.exe waits for the new ChartDesk window and gives it ChartDesk's identity:
// its own AppUserModelID (its own taskbar button), ChartDesk's icon, and a relaunch command that
// points back here, so "Pin to taskbar" pins ChartDesk.exe with ChartDesk's icon. It stays running,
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
        string here = AppDomain.CurrentDomain.BaseDirectory;
        string vbs = Path.Combine(here, "Start ChartDesk (Windows).vbs");
        if (!File.Exists(vbs))
        {
            MessageBox.Show("ChartDesk's launcher is missing: " + vbs, "ChartDesk",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return 1;
        }
        // The exe's own taskbar identity too, should Windows ever show it.
        try { SetCurrentProcessExplicitAppUserModelID(AppId); } catch { }

        var before = new HashSet<IntPtr>(ChartDeskWindows());
        string extra = string.Join(" ", args.Select(Quote));
        var psi = new ProcessStartInfo
        {
            FileName = Path.Combine(Environment.SystemDirectory, "wscript.exe"),
            Arguments = "//nologo " + Quote(vbs) + " --close-with-app" + (extra.Length > 0 ? " " + extra : ""),
            WorkingDirectory = here,
            UseShellExecute = false,
        };
        try { Process.Start(psi); }
        catch (Exception e)
        {
            MessageBox.Show("ChartDesk could not start: " + e.Message, "ChartDesk",
                            MessageBoxButtons.OK, MessageBoxIcon.Exclamation);
            return 1;
        }

        string exe = Process.GetCurrentProcess().MainModule.FileName;
        string ico = Path.Combine(here, "icons", "chartdesk.ico");
        IntPtr big = LoadImage(IntPtr.Zero, ico, 1 /*IMAGE_ICON*/, 256, 256, 0x10 /*LR_LOADFROMFILE*/);
        IntPtr small = LoadImage(IntPtr.Zero, ico, 1, 16, 16, 0x10);

        // the new ChartDesk window (a second window of a running ChartDesk is new too)
        IntPtr hwnd = IntPtr.Zero;
        var deadline = DateTime.UtcNow.AddSeconds(FindSeconds);
        while (hwnd == IntPtr.Zero && DateTime.UtcNow < deadline)
        {
            Thread.Sleep(250);
            hwnd = ChartDeskWindows().FirstOrDefault(h => !before.Contains(h));
        }
        if (hwnd == IntPtr.Zero) return 0;

        Tag(hwnd, exe);
        while (IsWindow(hwnd))
        {
            if (big != IntPtr.Zero && SendMessage(hwnd, WM_GETICON, (IntPtr)1, IntPtr.Zero) != big)
            {
                SendMessage(hwnd, WM_SETICON, (IntPtr)1 /*ICON_BIG*/, big);
                if (small != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, (IntPtr)0 /*ICON_SMALL*/, small);
            }
            Thread.Sleep(1000);
        }
        return 0;
    }

    // ---- the ChartDesk app windows: visible top-level browser windows whose title ends in
    // "ChartDesk" (the page's title) and is not a browser tab's ("... - Microsoft Edge")
    static List<IntPtr> ChartDeskWindows()
    {
        var found = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            if (!IsWindowVisible(h)) return true;
            var cls = new StringBuilder(64);
            GetClassName(h, cls, cls.Capacity);
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            string t = sb.ToString();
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
