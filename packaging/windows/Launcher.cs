using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace Powsy
{
    /// <summary>The names other copies of this program use to reach the running one.</summary>
    internal sealed class Signals
    {
        public readonly Mutex Running;
        public readonly EventWaitHandle Open;
        public readonly EventWaitHandle Quit;
        /// <summary>Set while the running copy is on its way out.</summary>
        public readonly EventWaitHandle Closing;

        public Signals(string name)
        {
            // The events come first, so that whoever finds the mutex taken can reach its owner.
            Open = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".Open");
            Quit = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".Quit");
            Closing = new EventWaitHandle(false, EventResetMode.ManualReset, name + ".Closing");
            Running = new Mutex(false, name + ".Running");
        }

        /// <summary>True when this copy is now the running one.</summary>
        public bool Take(int milliseconds)
        {
            try
            {
                return Running.WaitOne(milliseconds);
            }
            catch (AbandonedMutexException)
            {
                return true; // The copy that held it was killed.
            }
        }
    }

    /// <summary>The running copy: starts the app, keeps the icon by the clock and stops the app again.</summary>
    internal sealed class Launcher : ApplicationContext
    {
        private const string ReadyPrefix = "POWSY_READY ";
        private const int PortTaken = 3;
        private const int StopWait = 60000;
        /// <summary>Windows ends programs that hold up a sign-out for long.</summary>
        private const int SignOutWait = 30000;
        /// <summary>An app whose launcher was killed ends itself after 45 seconds at most.</summary>
        private const int AppBeforeWait = 60000;

        private readonly Settings settings;
        private readonly LogFile log;
        private readonly Signals signals;
        private readonly Icon icon;
        private readonly HiddenWindow window;
        private readonly NotifyIcon tray;

        private AppProcess app;
        /// <summary>Goes up with every start, so that late news from an earlier app is dropped.</summary>
        private int attempt;
        private int port;
        /// <summary>The address of the page. Null until the app is ready.</summary>
        private string address;
        private StartingWindow starting;
        private MessageWindow message;
        private bool quitting;
        private bool signingOut;
        /// <summary>The app ended while Windows asked about signing out.</summary>
        private int? endedDuringSignOut;

        public Launcher(Settings settings, LogFile log, Signals signals, bool running)
        {
            this.settings = settings;
            this.log = log;
            this.signals = signals;
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("powsy.ico"))
            {
                icon = new Icon(stream, SystemInformation.SmallIconSize);
            }
            window = new HiddenWindow(this);
            tray = NewTray();
            Listen();
            if (running && !Program.AnyRunning(settings.NodePath))
            {
                // Once the message loop runs, or ending from here would not end anything.
                Post(Begin);
                return;
            }
            WaitForTheCopyBefore(running);
        }

        /// <summary>
        /// The copy before this one is still closing, or it was killed and its app is still closing.
        /// Two apps would work on the same data, so this one starts when both are gone.
        /// </summary>
        private void WaitForTheCopyBefore(bool running)
        {
            ShowStarting();
            int wait = Shell.Milliseconds("WAIT_MS", AppBeforeWait);
            Stopwatch clock = Stopwatch.StartNew();
            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 200;
            timer.Tick += delegate
            {
                if (quitting)
                {
                    timer.Dispose();
                    return;
                }
                if (!running)
                {
                    if (!signals.Take(0))
                    {
                        if (signals.Closing.WaitOne(0)) return;
                        timer.Dispose();
                        Leave(); // Another start was waiting too, and it got there first.
                        return;
                    }
                    running = true;
                    signals.Closing.Reset();
                    clock.Restart();
                }
                if (!Program.AnyRunning(settings.NodePath))
                {
                    timer.Dispose();
                    Begin();
                }
                else if (clock.ElapsedMilliseconds > wait)
                {
                    timer.Dispose();
                    Fail("Powsy could not start, because the Powsy that was open before has not closed yet. Wait a minute, then open Powsy again. If you see this again, restart your computer.");
                }
            };
            timer.Start();
        }

        private NotifyIcon NewTray()
        {
            ContextMenuStrip menu = new ContextMenuStrip();
            ToolStripItem open = menu.Items.Add("Open Powsy", null, delegate { OpenAgain(); });
            open.Font = new Font(open.Font, FontStyle.Bold);
            menu.Items.Add("Show log", null, delegate { ShowLog(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit", null, delegate { Quit(); });
            NotifyIcon result = new NotifyIcon();
            result.Icon = icon;
            result.Text = "Powsy";
            result.ContextMenuStrip = menu;
            result.DoubleClick += delegate { OpenAgain(); };
            result.Visible = Shell.ShowsIcon;
            return result;
        }

        private void Listen()
        {
            Thread thread = new Thread(delegate()
            {
                WaitHandle[] handles = new WaitHandle[] { signals.Open, signals.Quit };
                while (true)
                {
                    int which = WaitHandle.WaitAny(handles);
                    Post(delegate
                    {
                        if (which == 0) OpenAgain();
                        else Quit();
                    });
                }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        /// <summary>Runs `work` on the thread that owns the windows.</summary>
        private void Post(MethodInvoker work)
        {
            try
            {
                window.BeginInvoke(work);
            }
            catch (InvalidOperationException err)
            {
                log.Write("powsy", "Too late for that, Powsy is closing: " + err.Message);
            }
        }

        private void Begin()
        {
            if (quitting) return;
            log.Write("powsy", "Powsy is starting.");
            port = 0;
            TryNextPort();
        }

        private void TryNextPort()
        {
            app = null;
            address = null;
            port = settings.NextFreePort(port);
            if (port == 0)
            {
                Fail(settings.FixedPort == null
                    ? "Powsy could not start, because other programs are using all the ports it can use (4317 to 4326). Restart your computer, then open Powsy again."
                    : "Powsy could not start, because port " + settings.FixedPort + " can't be used.");
                return;
            }
            ShowStarting();
            int mine = ++attempt;
            log.Write("powsy", "Starting the app on port " + port.ToString(CultureInfo.InvariantCulture) + ".");
            try
            {
                Directory.CreateDirectory(settings.HomeDir);
                app = new AppProcess(
                    settings,
                    port,
                    log,
                    delegate(string line)
                    {
                        if (line.StartsWith(ReadyPrefix, StringComparison.Ordinal)) Post(delegate { Ready(mine, line.Substring(ReadyPrefix.Length)); });
                    },
                    delegate(int code) { Post(delegate { Ended(mine, code); }); });
            }
            catch (Win32Exception err)
            {
                StartFailed(err);
            }
            catch (IOException err)
            {
                StartFailed(err);
            }
            catch (UnauthorizedAccessException err)
            {
                StartFailed(err);
            }
        }

        private void StartFailed(Exception err)
        {
            log.Write("powsy", "The app could not be started: " + err.Message);
            Fail("Powsy could not start. The log says why.");
        }

        private void Ready(int mine, string said)
        {
            if (mine != attempt || quitting || address != null) return;
            string expected = "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
            if (said != expected)
            {
                log.Write("powsy", "The app gave an address that is not its own, so it is not opened.");
                attempt++;
                AppProcess wrong = app;
                wrong.CloseInput(log);
                Fail("Powsy could not start. The log says why.");
                return;
            }
            address = expected;
            CloseStarting();
            OpenPage();
        }

        private void Ended(int mine, int code)
        {
            if (mine != attempt || quitting) return;
            log.Write("powsy", "The app ended with code " + code.ToString(CultureInfo.InvariantCulture) + ".");
            if (signingOut)
            {
                endedDuringSignOut = code;
                return;
            }
            if (address == null)
            {
                if (code == PortTaken) TryNextPort();
                else Fail("Powsy could not start. The log says why.");
                return;
            }
            address = null;
            Ask("Powsy stopped. Do you want to open it again?", "Open again", Begin);
        }

        private void Fail(string text)
        {
            log.Write("powsy", text);
            Environment.ExitCode = 1;
            Ask(text, "Show log", delegate
            {
                ShowLog();
                Quit();
            });
        }

        /// <summary>Closing the message any other way ends Powsy.</summary>
        private void Ask(string text, string action, Action act)
        {
            CloseStarting();
            MessageWindow asked = null;
            Action choose = delegate
            {
                message = null;
                asked.Dispose();
                act();
            };
            asked = new MessageWindow(icon, text, action, choose, Quit);
            message = asked;
            Shell.Ask(asked, text, choose, Quit);
        }

        private void ShowStarting()
        {
            if (starting != null) return;
            starting = new StartingWindow(icon);
            Shell.Present(starting);
        }

        private void CloseStarting()
        {
            if (starting == null) return;
            starting.Dispose();
            starting = null;
            Shell.Note("starting closed");
        }

        /// <summary>A second start, the menu or a double-click. While the app starts, the page is coming anyway.</summary>
        private void OpenAgain()
        {
            if (quitting) return;
            if (message != null) message.Activate();
            else if (address != null) OpenPage();
        }

        private void OpenPage()
        {
            log.Write("powsy", "Opening " + address);
            try
            {
                Shell.OpenPage(address);
            }
            catch (Win32Exception err)
            {
                log.Write("powsy", "No browser could be opened: " + err.Message);
                tray.ShowBalloonTip(15000, "Powsy is running", "Open this address in your browser: " + address, ToolTipIcon.Info);
            }
        }

        private void ShowLog()
        {
            try
            {
                Shell.ShowLog(log.FilePath);
            }
            catch (Win32Exception err)
            {
                log.Write("powsy", "The log could not be shown: " + err.Message);
            }
        }

        public void Quit()
        {
            if (quitting) return;
            quitting = true;
            signals.Closing.Set();
            log.Write("powsy", "Powsy is closing.");
            CloseStarting();
            if (message != null)
            {
                message.Dispose();
                message = null;
            }
            tray.Text = "Powsy is closing";
            tray.ContextMenuStrip.Enabled = false;
            AppProcess current = app;
            if (current == null)
            {
                Leave();
                return;
            }
            current.CloseInput(log);
            Thread thread = new Thread(delegate()
            {
                current.WaitThenEnd(Shell.Milliseconds("STOP_MS", StopWait), log);
                Post(Leave);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private void Leave()
        {
            log.Write("powsy", "Powsy closed.");
            tray.Visible = false;
            tray.Dispose();
            ExitThread();
        }

        /// <summary>Windows asks whether it may sign out or shut down.</summary>
        private void SignOutAsked()
        {
            signingOut = true;
        }

        private void SignOutAnswered(bool really)
        {
            if (!really)
            {
                signingOut = false;
                if (endedDuringSignOut != null) Ended(attempt, endedDuringSignOut.Value);
                endedDuringSignOut = null;
                return;
            }
            log.Write("powsy", "Windows is signing out or shutting down.");
            quitting = true;
            signals.Closing.Set();
            if (app != null)
            {
                NativeMethods.ShutdownBlockReasonCreate(window.Handle, "Powsy is closing.");
                app.CloseInput(log);
                app.Wait(SignOutWait);
                NativeMethods.ShutdownBlockReasonDestroy(window.Handle);
            }
            Leave();
        }

        /// <summary>Never shown. It gets the messages from Windows, and work from other threads.</summary>
        private sealed class HiddenWindow : Form
        {
            private const int WmClose = 0x10;
            private const int WmQueryEndSession = 0x11;
            private const int WmEndSession = 0x16;

            private readonly Launcher owner;

            public HiddenWindow(Launcher owner)
            {
                this.owner = owner;
                Text = "Powsy background";
                ShowInTaskbar = false;
                CreateHandle();
            }

            protected override void WndProc(ref Message m)
            {
                if (m.Msg == WmQueryEndSession)
                {
                    owner.SignOutAsked();
                    m.Result = new IntPtr(1);
                    return;
                }
                if (m.Msg == WmEndSession)
                {
                    owner.SignOutAnswered(m.WParam != IntPtr.Zero);
                    return;
                }
                if (m.Msg == WmClose)
                {
                    owner.Quit();
                    return;
                }
                base.WndProc(ref m);
            }
        }
    }

    internal static class NativeMethods
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern bool ShutdownBlockReasonCreate(IntPtr window, string reason);

        [DllImport("user32.dll")]
        public static extern bool ShutdownBlockReasonDestroy(IntPtr window);

        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(int processId);

        /// <summary>
        /// The file a process runs. Null when it has ended, or is someone else's. Process.MainModule
        /// can't be used for this: it fails in several ways on a process that is starting or ending.
        /// </summary>
        public static string FileOf(int processId)
        {
            const uint QueryLimitedInformation = 0x1000;
            const uint Synchronize = 0x100000;
            const uint StillRunning = 0x102;
            IntPtr process = OpenProcess(QueryLimitedInformation | Synchronize, false, processId);
            if (process == IntPtr.Zero) return null;
            try
            {
                // An ended process stays known for as long as anyone holds on to it.
                if (WaitForSingleObject(process, 0) != StillRunning) return null;
                StringBuilder path = new StringBuilder(32768);
                int length = path.Capacity;
                return QueryFullProcessImageName(process, 0, path, ref length) ? path.ToString() : null;
            }
            finally
            {
                CloseHandle(process);
            }
        }

        [DllImport("kernel32.dll")]
        private static extern IntPtr OpenProcess(uint access, bool inherit, int processId);

        [DllImport("kernel32.dll")]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int length);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);
    }
}
