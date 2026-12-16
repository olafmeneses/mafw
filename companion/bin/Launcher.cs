// Windows native messaging and login launcher. No command shell or script association.
using System;
using System.IO;
using System.Diagnostics;

class Launcher {
    static int Main(string[] args) {
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string[] config = File.ReadAllLines(Path.Combine(root, "launcher.txt"));
            bool service = args.Length == 1 && args[0] == "--service";
            if (!service && (args.Length == 0 || !System.Text.RegularExpressions.Regex.IsMatch(
                    args[0], @"\Achrome-extension://[a-p]{32}/\z"))) return 1;
            string script = Path.Combine(config[1], service ? "mafw.js" : "mafw-native.js");
            var info = new ProcessStartInfo(config[0], "\"" + script + "\" " + (service ? "start" : args[0])) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root,
                RedirectStandardInput = !service, RedirectStandardOutput = !service
            };
            info.EnvironmentVariables["MAFW_HOME"] = Path.GetDirectoryName(Path.Combine(root, "launcher.txt"));
            if (service) info.EnvironmentVariables["MAFW_WINDOWS_SERVICE"] = "1";
            using (var child = Process.Start(info)) {
                if (service) return 0;
                // Chrome holds stdin open until the reply. Forward exactly one binary frame.
                var input = new BinaryReader(Console.OpenStandardInput());
                int size = input.ReadInt32();
                if (size < 0 || size > 1048576) { child.Kill(); return 1; }
                using (var output = new BinaryWriter(child.StandardInput.BaseStream)) {
                    output.Write(size);
                    output.Write(input.ReadBytes(size));
                }
                child.StandardOutput.BaseStream.CopyTo(Console.OpenStandardOutput());
                child.WaitForExit();
                return child.ExitCode;
            }
        } catch { return 1; }
    }
}
