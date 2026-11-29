// Corrector.exe — Windows launcher for the portable release.
// Starts runtime\node.exe with the bundled app, opens the GUI in the default
// browser once the server is up, and stops the server when this window closes.
// Any arguments are passed to the Corrector CLI (e.g. "Corrector.exe doctor").
// Built with the C# compiler that ships with .NET Framework 4 (see scripts/release-win.mjs).
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

internal static class Launcher
{
    private static Process child;

    private delegate bool ConsoleCtrlHandler(int ctrlType);

    [DllImport("kernel32.dll")]
    private static extern bool SetConsoleCtrlHandler(ConsoleCtrlHandler handler, bool add);

    private static readonly ConsoleCtrlHandler OnCtrl = delegate (int ctrlType)
    {
        StopChild();
        return false;
    };

    // CommandLineToArgvW quoting: backslashes are literal unless they precede a quote.
    private static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        var sb = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\')
            {
                backslashes++;
                continue;
            }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
            }
            else
            {
                sb.Append('\\', backslashes);
            }
            sb.Append(c);
            backslashes = 0;
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    private static void StopChild()
    {
        try
        {
            if (child != null && !child.HasExited)
            {
                // Kill the whole tree (the dsh runtime runs as a grandchild).
                Process.Start(new ProcessStartInfo("taskkill", "/PID " + child.Id + " /T /F")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                }).WaitForExit(5000);
            }
        }
        catch (Exception)
        {
        }
    }

    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(root, "runtime", "node.exe");
        string cli = Path.Combine(root, "app", "server", "dist", "cli", "main.js");
        if (!File.Exists(node) || !File.Exists(cli))
        {
            Console.Error.WriteLine("Corrector: runtime\\node.exe or app\\ is missing next to Corrector.exe. Extract the whole release folder.");
            Pause();
            return 1;
        }

        bool serve = args.Length == 0;
        string[] cliArgs = serve ? new[] { "serve", "--port", "4317" } : args;
        var argLine = new StringBuilder(Quote(cli));
        foreach (string a in cliArgs) argLine.Append(' ').Append(Quote(a));

        var info = new ProcessStartInfo(node, argLine.ToString())
        {
            UseShellExecute = false,
            RedirectStandardError = serve,
            WorkingDirectory = root,
        };
        Console.Title = "Corrector";
        SetConsoleCtrlHandler(OnCtrl, true);
        child = Process.Start(info);
        if (serve)
        {
            bool opened = false;
            var url = new Regex(@"Corrector GUI: (http://127\.0\.0\.1:\d+/)");
            string line;
            while ((line = child.StandardError.ReadLine()) != null)
            {
                if (line.StartsWith("Dev GUI")) continue; // the token is only for the Vite dev server
                Console.Error.WriteLine(line);
                Match m = url.Match(line);
                if (!opened && m.Success)
                {
                    opened = true;
                    Console.WriteLine("Opening " + m.Groups[1].Value + " … keep this window open while you use Corrector.");
                    try
                    {
                        Process.Start(new ProcessStartInfo(m.Groups[1].Value) { UseShellExecute = true });
                    }
                    catch (Exception)
                    {
                        Console.WriteLine("Open the address above in your browser.");
                    }
                }
            }
        }
        child.WaitForExit();
        int code = child.ExitCode;
        if (serve || code != 0) Pause();
        return code;
    }

    private static void Pause()
    {
        if (Console.IsInputRedirected) return;
        Console.WriteLine();
        Console.WriteLine("Press Enter to close.");
        Console.ReadLine();
    }
}
