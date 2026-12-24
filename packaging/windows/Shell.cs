using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
#if TEST_HOOKS
using System.Drawing;
using System.Drawing.Imaging;
using System.Text;
#endif

namespace Powsy
{
    /// <summary>
    /// Everything a person sees outside the icon by the clock. The check script runs a copy
    /// built with TEST_HOOKS, which writes down what would be shown. The copy people get is
    /// built without it.
    /// </summary>
    internal static class Shell
    {
        private const string Name = @"Local\PowsyAutomationBot";

#if TEST_HOOKS
        private static int answers;

        public static string InstanceName
        {
            get { return Name + "." + Environment.GetEnvironmentVariable("POWSY_TEST_NAME"); }
        }

        public static bool Quiet
        {
            get { return true; }
        }

        public static bool ShowsIcon
        {
            get { return false; }
        }

        public static int Milliseconds(string name, int normal)
        {
            string value = Environment.GetEnvironmentVariable("POWSY_TEST_" + name);
            return string.IsNullOrEmpty(value) ? normal : int.Parse(value);
        }

        public static void Note(string text)
        {
            string file = Environment.GetEnvironmentVariable("POWSY_TEST_EVENTS");
            if (file != null) File.AppendAllText(file, text + "\n", new UTF8Encoding(false));
        }

        public static void OpenPage(string address)
        {
            Note("open " + address);
        }

        public static void ShowLog(string file)
        {
            Note("showlog " + file);
        }

        public static void Present(Form window)
        {
            Note("window " + window.GetType().Name);
            string shots = Environment.GetEnvironmentVariable("POWSY_TEST_SHOTS");
            if (shots == null) return;
            // Far off every screen, just long enough to take its picture.
            window.StartPosition = FormStartPosition.Manual;
            window.Location = new Point(-32000, -32000);
            window.ShowInTaskbar = false;
            window.Show();
            window.Refresh();
            using (Bitmap picture = new Bitmap(window.Width, window.Height))
            {
                window.DrawToBitmap(picture, new Rectangle(0, 0, window.Width, window.Height));
                picture.Save(Path.Combine(shots, window.GetType().Name + ".png"), ImageFormat.Png);
            }
            window.Hide();
        }

        /// <summary>Writes the message down and presses the button that POWSY_TEST_ANSWERS names, in turn.</summary>
        public static void Ask(MessageWindow window, string text, Action act, Action close)
        {
            Note("message " + text);
            Present(window);
            string[] all = (Environment.GetEnvironmentVariable("POWSY_TEST_ANSWERS") ?? "").Split(',');
            string answer = answers < all.Length ? all[answers] : "";
            answers++;
            if (answer == "action") act();
            if (answer == "close") close();
        }
#else
        public static string InstanceName
        {
            get { return Name; }
        }

        public static bool Quiet
        {
            get { return false; }
        }

        public static bool ShowsIcon
        {
            get { return true; }
        }

        public static int Milliseconds(string name, int normal)
        {
            return normal;
        }

        public static void Note(string text)
        {
        }

        /// <summary>Opens the address in the person's own browser. Throws when Windows has none for it.</summary>
        public static void OpenPage(string address)
        {
            ProcessStartInfo info = new ProcessStartInfo(address);
            info.UseShellExecute = true;
            Process.Start(info);
        }

        public static void ShowLog(string file)
        {
            string notepad = Path.Combine(Environment.SystemDirectory, "notepad.exe");
            Process.Start(notepad, "\"" + file + "\"");
        }

        public static void Present(Form window)
        {
            window.Show();
        }

        public static void Ask(MessageWindow window, string text, Action act, Action close)
        {
            window.Show();
            window.Activate();
        }
#endif
    }
}
