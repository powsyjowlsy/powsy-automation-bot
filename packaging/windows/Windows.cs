using System;
using System.Drawing;
using System.Windows.Forms;

namespace Powsy
{
    /// <summary>The two small windows: "Starting Powsy", and a message with buttons.</summary>
    internal abstract class SmallWindow : Form
    {
        protected const int TextWidth = 340;

        protected readonly TableLayoutPanel Rows = new TableLayoutPanel();

        protected SmallWindow(Icon icon, string text)
        {
            SuspendLayout();
            Text = "Powsy";
            Icon = icon;
            Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 11f);
            AutoScaleDimensions = new SizeF(96f, 96f);
            AutoScaleMode = AutoScaleMode.Dpi;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;

            Rows.AutoSize = true;
            Rows.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Rows.ColumnCount = 1;
            Rows.Padding = new Padding(20);
            Label label = new Label();
            label.Text = text;
            label.AutoSize = true;
            label.MaximumSize = new Size(TextWidth, 0);
            label.MinimumSize = new Size(TextWidth, 0);
            label.Margin = new Padding(0, 0, 0, 16);
            Rows.Controls.Add(label);
            Controls.Add(Rows);
        }

        /// <summary>For the check script's copy, whose pictures must take the keyboard from nobody.</summary>
        protected override bool ShowWithoutActivation
        {
            get { return Shell.Quiet; }
        }

        protected void Done()
        {
            ResumeLayout(true);
        }
    }

    internal sealed class StartingWindow : SmallWindow
    {
        public StartingWindow(Icon icon) : base(icon, "Starting Powsy. Your browser opens in a moment.")
        {
            ControlBox = false;
            ProgressBar bar = new ProgressBar();
            bar.Style = ProgressBarStyle.Marquee;
            bar.Size = new Size(TextWidth, 14);
            bar.Margin = Padding.Empty;
            Rows.Controls.Add(bar);
            Done();
        }

        /// <summary>It only tells; it takes the keyboard from nobody.</summary>
        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }
    }

    internal sealed class MessageWindow : SmallWindow
    {
        /// <summary>`action` is the first button. The window closes after either button, and `close` also runs for the title bar.</summary>
        public MessageWindow(Icon icon, string text, string action, Action act, Action close) : base(icon, text)
        {
            FlowLayoutPanel buttons = new FlowLayoutPanel();
            buttons.FlowDirection = FlowDirection.RightToLeft;
            buttons.AutoSize = true;
            buttons.Dock = DockStyle.Fill;
            buttons.Margin = Padding.Empty;

            Button second = NewButton("Close");
            Button first = NewButton(action);
            bool chosen = false;
            first.Click += delegate
            {
                chosen = true;
                act();
            };
            second.Click += delegate { Close(); };
            FormClosed += delegate(object sender, FormClosedEventArgs e)
            {
                if (!chosen && e.CloseReason == CloseReason.UserClosing) close();
            };
            buttons.Controls.Add(second);
            buttons.Controls.Add(first);
            Rows.Controls.Add(buttons);
            AcceptButton = first;
            CancelButton = second;
            Done();
        }

        private static Button NewButton(string text)
        {
            Button button = new Button();
            button.Text = text;
            button.AutoSize = true;
            button.MinimumSize = new Size(100, 34);
            button.Margin = new Padding(8, 0, 0, 0);
            return button;
        }
    }
}
