using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace Powsy
{
    /// <summary>The log: what the app printed, and when it started and stopped. One older file is kept.</summary>
    internal sealed class LogFile : IDisposable
    {
        private const long Limit = 2 * 1024 * 1024;

        private readonly object gate = new object();
        private readonly string olderPath;
        private FileStream stream;
        private int lost;

        public readonly string FilePath;

        public LogFile(string folder)
        {
            FilePath = Path.Combine(folder, "powsy.log");
            olderPath = Path.Combine(folder, "powsy.old.log");
        }

        /// <summary>Never throws: a log that can't be written must not stop the app.</summary>
        public void Write(string source, string text)
        {
            lock (gate)
            {
                try
                {
                    if (lost > 0)
                    {
                        Append("powsy", lost.ToString(CultureInfo.InvariantCulture) + " lines could not be written here.");
                        lost = 0;
                    }
                    Append(source, text);
                }
                catch (IOException)
                {
                    lost++;
                }
                catch (UnauthorizedAccessException)
                {
                    lost++;
                }
            }
        }

        private void Append(string source, string text)
        {
            string time = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture);
            byte[] bytes = Encoding.UTF8.GetBytes(time + " [" + source + "] " + text + "\r\n");
            Open();
            if (stream.Length + bytes.Length > Limit)
            {
                Close();
                File.Delete(olderPath);
                File.Move(FilePath, olderPath);
                Open();
            }
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
        }

        private void Open()
        {
            if (stream != null) return;
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath));
            stream = new FileStream(FilePath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
        }

        private void Close()
        {
            if (stream == null) return;
            stream.Dispose();
            stream = null;
        }

        public void Dispose()
        {
            lock (gate) Close();
        }
    }
}
