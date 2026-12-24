using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;

namespace Powsy
{
    /// <summary>
    /// The app: Node, running without a window, with all three pipes held here. Closing its
    /// input asks it to stop, and Windows closes that input too when this program is killed.
    /// </summary>
    internal sealed class AppProcess
    {
        private const int MaxLine = 8192;

        private readonly Process process;

        /// <summary>`line` gets what the app prints on stdout. `ended` comes after the last line.</summary>
        public AppProcess(Settings settings, int port, LogFile log, Action<string> line, Action<int> ended)
        {
            ProcessStartInfo info = new ProcessStartInfo(settings.NodePath);
            info.Arguments = "--disable-warning=ExperimentalWarning \"" + settings.EntryPath + "\" --launcher";
            info.WorkingDirectory = settings.HomeDir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            process = StartWithOwnVariables(info, settings.DataDir, port);

            Thread output = Drain(process.StandardOutput, delegate(string text) { log.Write("app", text); line(text); });
            Thread errors = Drain(process.StandardError, delegate(string text) { log.Write("app error", text); });
            Background(delegate
            {
                process.WaitForExit();
                // A program the app left behind can hold a pipe open, so this does not wait for ever.
                output.Join(2000);
                errors.Join(2000);
                ended(process.ExitCode);
            });
        }

        /// <summary>
        /// The app gets this program's variables, without the ones that change how Node runs.
        /// They are changed here only while it starts, so a browser opened later gets none of it.
        /// </summary>
        private static Process StartWithOwnVariables(ProcessStartInfo info, string dataDir, int port)
        {
            System.Collections.IDictionary before = Environment.GetEnvironmentVariables();
            string dataBefore = Environment.GetEnvironmentVariable("POWSY_DATA_DIR");
            string portBefore = Environment.GetEnvironmentVariable("POWSY_PORT");
            try
            {
                foreach (string name in before.Keys)
                {
                    if (name.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase)) Environment.SetEnvironmentVariable(name, null);
                }
                Environment.SetEnvironmentVariable("POWSY_DATA_DIR", dataDir);
                Environment.SetEnvironmentVariable("POWSY_PORT", port.ToString(CultureInfo.InvariantCulture));
                return Process.Start(info);
            }
            finally
            {
                foreach (string name in before.Keys)
                {
                    if (name.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase)) Environment.SetEnvironmentVariable(name, (string)before[name]);
                }
                Environment.SetEnvironmentVariable("POWSY_DATA_DIR", dataBefore);
                Environment.SetEnvironmentVariable("POWSY_PORT", portBefore);
            }
        }

        /// <summary>Reads a pipe to its end. A full pipe would stop the app where it stands.</summary>
        private static Thread Drain(StreamReader reader, Action<string> line)
        {
            return Background(delegate
            {
                char[] buffer = new char[4096];
                StringBuilder text = new StringBuilder();
                try
                {
                    int count;
                    while ((count = reader.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        for (int i = 0; i < count; i++)
                        {
                            if (buffer[i] != '\n') text.Append(buffer[i]);
                            if (buffer[i] != '\n' && text.Length < MaxLine) continue;
                            line(text.ToString().TrimEnd('\r'));
                            text.Length = 0;
                        }
                    }
                }
                catch (IOException err)
                {
                    line("The output could not be read: " + err.Message);
                }
                if (text.Length > 0) line(text.ToString());
            });
        }

        private static Thread Background(ThreadStart work)
        {
            Thread thread = new Thread(work);
            thread.IsBackground = true;
            thread.Start();
            return thread;
        }

        public bool HasExited
        {
            get { return process.HasExited; }
        }

        public void CloseInput(LogFile log)
        {
            try
            {
                process.StandardInput.Close();
            }
            catch (IOException err)
            {
                log.Write("powsy", "The app's input was already gone: " + err.Message);
            }
        }

        /// <summary>Waits for the app to end, and after `milliseconds` ends this one process.</summary>
        public void WaitThenEnd(int milliseconds, LogFile log)
        {
            if (process.WaitForExit(milliseconds)) return;
            log.Write("powsy", "The app did not close in time, so it is ended.");
            try
            {
                process.Kill();
            }
            catch (InvalidOperationException err)
            {
                log.Write("powsy", "It had just ended: " + err.Message);
            }
            catch (Win32Exception err)
            {
                log.Write("powsy", "It could not be ended: " + err.Message);
            }
            process.WaitForExit(5000);
        }

        public bool Wait(int milliseconds)
        {
            return process.WaitForExit(milliseconds);
        }
    }
}
