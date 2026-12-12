using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

internal static class Launcher {
    // Windows CRT argv escaping, no cmd.exe or shell interpretation.
    internal static string Quote(string value) {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') result.Append('\\', slashes * 2 + 1).Append('"');
            else result.Append('\\', slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    [STAThread]
    private static int Main(string[] args) {
        try {
            string own = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
#if DESKTOP
            string root = own;
            string executable = Path.Combine(root, @"runtime\python\pythonw.exe");
            string entry = Path.Combine(root, "Atlas.pyw");
#else
            string root = Directory.GetParent(own).FullName;
            string executable = Path.Combine(root, @"runtime\node\node.exe");
            string entry = Path.Combine(root, @"apps\cli\dist\main.js");
#endif
            if (!File.Exists(executable) || !File.Exists(entry))
                throw new FileNotFoundException("CodeFlow Atlas installation is incomplete.");
            var command = new StringBuilder(Quote(entry));
            foreach (string arg in args) command.Append(' ').Append(Quote(arg));
            var info = new ProcessStartInfo(executable, command.ToString());
            info.UseShellExecute = false;
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            info.EnvironmentVariables.Remove("PYTHONPATH");
            info.EnvironmentVariables.Remove("PYTHONHOME");
#if DESKTOP
            info.WorkingDirectory = root;
            info.CreateNoWindow = true;
#else
            info.WorkingDirectory = Environment.CurrentDirectory;
            // The child shares our console and receives Ctrl+C itself.
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
#endif
            using (Process child = Process.Start(info)) {
                child.WaitForExit();
                return child.ExitCode;
            }
        } catch (Exception) {
#if DESKTOP
            MessageBox.Show("CodeFlow Atlas could not start. Repair the installation.", "CodeFlow Atlas",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
#else
            Console.Error.WriteLine("CodeFlow Atlas could not start. Repair the installation.");
#endif
            return 3;
        }
    }
}
