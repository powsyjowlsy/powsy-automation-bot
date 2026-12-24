using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace Powsy
{
    /// <summary>Where things are, and which ports may be used.</summary>
    internal sealed class Settings
    {
        private const int FirstPort = 4317;
        private const int LastPort = 4326;

        public readonly string NodePath;
        public readonly string EntryPath;
        public readonly string DataDir;
        /// <summary>Holds the data folder and the logs. The app runs from here, so that the program folder stays free for updates.</summary>
        public readonly string HomeDir;
        /// <summary>Null unless POWSY_PORT was set. Then only that port is used.</summary>
        public readonly string FixedPort;

        public Settings(string programDir)
        {
            NodePath = Path.Combine(programDir, "node", "node.exe");
            EntryPath = Path.Combine(programDir, "app", "server", "dist", "index.js");

            string data = (Environment.GetEnvironmentVariable("POWSY_DATA_DIR") ?? "").Trim();
            if (!Regex.IsMatch(data, @"^([A-Za-z]:[\\/]|[\\/]{2})"))
            {
                string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
                if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                data = Path.Combine(local, "Powsy Automation Bot", "data");
            }
            DataDir = Path.GetFullPath(data).TrimEnd('\\');
            HomeDir = Path.GetDirectoryName(DataDir) ?? DataDir;

            string port = (Environment.GetEnvironmentVariable("POWSY_PORT") ?? "").Trim();
            FixedPort = port.Length == 0 ? null : port;
        }

        /// <summary>The next port to try after `previous` (0 for the first), or 0 when there is none left.</summary>
        public int NextFreePort(int previous)
        {
            int first = FirstPort;
            int last = LastPort;
            if (FixedPort != null)
            {
                int only;
                if (!int.TryParse(FixedPort, NumberStyles.None, CultureInfo.InvariantCulture, out only) || only < 1 || only > 65535) return 0;
                first = only;
                last = only;
            }
            for (int port = Math.Max(first, previous + 1); port <= last; port++)
            {
                if (IsFree(port)) return port;
            }
            return 0;
        }

        private static bool IsFree(int port)
        {
            TcpListener listener = new TcpListener(IPAddress.Loopback, port);
            listener.Server.ExclusiveAddressUse = true;
            try
            {
                listener.Start();
                return true;
            }
            catch (SocketException)
            {
                return false;
            }
            finally
            {
                listener.Stop();
            }
        }
    }
}
