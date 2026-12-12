using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using Microsoft.Win32;

internal static class PathHelper {
    private static string Normalize(string value) {
        return value.Trim().Trim('"').TrimEnd('\\', '/');
    }
    private static bool Same(string left, string right) {
        return String.Equals(Normalize(left), Normalize(right), StringComparison.OrdinalIgnoreCase);
    }
    // Only change the current user's PATH, preserving the registry value kind
    // and every unrelated segment, including empty/quoted/unexpanded entries.
    private static int Main(string[] args) {
        if (args.Length != 1 || (args[0] != "add" && args[0] != "remove")) return 2;
        try {
            string root = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string bin = Path.Combine(root, "bin");
            if (bin.IndexOf(';') >= 0 || bin.IndexOf('%') >= 0) return 2;
            using (var environment = Registry.CurrentUser.CreateSubKey("Environment"))
            using (var ownership = Registry.CurrentUser.CreateSubKey(@"Software\CodeFlowAtlas\PathEntries")) {
                object old = environment.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                if (old != null && !(old is string)) return 3;
                var kind = old == null ? RegistryValueKind.ExpandString : environment.GetValueKind("Path");
                if (kind != RegistryValueKind.String && kind != RegistryValueKind.ExpandString) return 3;
                string raw = (string)old ?? "";
                var parts = new List<string>(raw.Split(';'));
                string marker = (string)ownership.GetValue(bin, "");
                bool owned = marker == "1" || marker == "missing";
                int existing = parts.FindLastIndex(s => Same(s, bin));
                if (args[0] == "add") {
                    if (existing >= 0) return 0; // Never claim a pre-existing user entry.
                    string next = raw.Length == 0 ? bin : raw + ";" + bin;
                    if (next.Length > 32760) return 3;
                    ownership.SetValue(bin, old == null ? "missing" : "1", RegistryValueKind.String);
                    try { environment.SetValue("Path", next, kind); }
                    catch { if (!owned) ownership.DeleteValue(bin, false); throw; }
                } else if (owned) {
                    // Remove exactly the last matching segment, our appended entry.
                    if (existing >= 0) {
                        parts.RemoveAt(existing);
                        string next = String.Join(";", parts.ToArray());
                        if (marker == "missing" && next.Length == 0) environment.DeleteValue("Path", false);
                        else environment.SetValue("Path", next, kind);
                    }
                    ownership.DeleteValue(bin, false);
                }
            }
            return 0;
        } catch { return 3; }
    }
}
