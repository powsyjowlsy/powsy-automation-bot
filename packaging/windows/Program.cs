using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace Powsy
{
    internal static class Program
    {
        /// <summary>How long `--quit` waits. The running copy ends the app itself after 60 seconds.</summary>
        private const int QuitWait = 75000;

        [STAThread]
        private static int Main(string[] args)
        {
            string programDir = AppDomain.CurrentDomain.BaseDirectory;
            Settings settings = new Settings(programDir);
            // A browser opened from here would otherwise keep the program folder busy.
            Directory.SetCurrentDirectory(Path.GetPathRoot(Environment.SystemDirectory));
            Signals signals = new Signals(Shell.InstanceName);

            if (args.Length > 0 && args[0] == "--quit") return QuitRunningCopy(signals, settings);

            bool running = signals.Take(0);
            if (!running && !signals.Closing.WaitOne(0))
            {
                NativeMethods.AllowSetForegroundWindow(-1); // Lets the running copy bring the browser forward.
                signals.Open.Set();
                return 0;
            }
            if (running)
            {
                // Left over from a copy that is gone.
                signals.Open.Reset();
                signals.Quit.Reset();
            }

            // A fault goes to the log below, not to .NET's own window with its long report.
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (LogFile log = new LogFile(Path.Combine(settings.HomeDir, "logs")))
            {
                AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
                {
                    log.Write("powsy", "Powsy failed: " + e.ExceptionObject);
                };
                Application.Run(new Launcher(settings, log, signals, running));
            }
            // The mutex is left to Windows, which frees it when this program is really gone.
            return Environment.ExitCode;
        }

        /// <summary>For the installer. 0 when nothing of Powsy runs any more, 1 when something still does.</summary>
        private static int QuitRunningCopy(Signals signals, Settings settings)
        {
            int wait = Shell.Milliseconds("QUIT_MS", QuitWait);
            Stopwatch clock = Stopwatch.StartNew();
            while (true)
            {
                bool free = signals.Take(0);
                if (free) signals.Running.ReleaseMutex();
                // The app is looked for too: it goes on closing for a moment when its launcher was killed.
                if (free && !AnyRunning(Application.ExecutablePath) && !AnyRunning(settings.NodePath))
                {
                    signals.Quit.Reset();
                    return 0;
                }
                if (clock.ElapsedMilliseconds > wait) return 1;
                if (!free) signals.Quit.Set();
                Thread.Sleep(200);
            }
        }

        /// <summary>Whether another process runs this very file.</summary>
        private static bool AnyRunning(string file)
        {
            int self = Process.GetCurrentProcess().Id;
            // Windows can name one file two ways, the short way with "~" in it.
            string wanted = Path.GetFullPath(file);
            foreach (Process process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file)))
            {
                using (process)
                {
                    if (process.Id == self) continue;
                    try
                    {
                        if (string.Equals(Path.GetFullPath(process.MainModule.FileName), wanted, StringComparison.OrdinalIgnoreCase)) return true;
                    }
                    catch (Win32Exception)
                    {
                        continue; // Someone else's program, which can't be this one.
                    }
                    catch (InvalidOperationException)
                    {
                        continue; // It ended while being looked at.
                    }
                }
            }
            return false;
        }
    }
}
