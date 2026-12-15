// ChartDesk.exe (local fork): one double-click starts ChartDesk and closes its server with the
// last app window. It runs "Start ChartDesk (Windows).vbs" --close-with-app from its own folder,
// passing on any arguments (for example --port 8090). Built by tools\build-exe.ps1 (Windows'
// own C# compiler, no install), which a git post-commit hook reruns after every commit.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows.Forms;

static class ChartDeskLauncher
{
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
        return 0;
    }

    static string Quote(string s)
    {
        int n = 0;
        while (n < s.Length && s[s.Length - 1 - n] == '\\') n++;
        return "\"" + s.Replace("\"", "\\\"") + new string('\\', n) + "\"";
    }
}
