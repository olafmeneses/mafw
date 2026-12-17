using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;

// Temporary extraction and per-user setup; the payload contains its own Node runtime.
static class Installer {
    static int Main(string[] args) {
        bool version = args.Length == 1 && args[0] == "--version";
        if (args.Length != 0 && !version) {
            Console.Error.WriteLine("Usage: run this installer with no arguments, or use --version.");
            return 2;
        }
        string temporary = Path.Combine(Path.GetTempPath(), "MAFW-setup-" + Guid.NewGuid().ToString("N"));
        int result = 1;
        try {
            Directory.CreateDirectory(temporary);
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("MAFW.zip"))
            using (ZipArchive archive = new ZipArchive(payload, ZipArchiveMode.Read))
                archive.ExtractToDirectory(temporary);

            string folder = Path.Combine(temporary, "MAFW");
            var start = new ProcessStartInfo(Path.Combine(folder, "node.exe"),
                "scripts\\install.js" + (version ? " --version" : ""));
            start.WorkingDirectory = folder;
            start.UseShellExecute = false;
            using (var child = Process.Start(start)) {
                child.WaitForExit();
                result = child.ExitCode;
            }
        } catch (Exception error) {
            Console.Error.WriteLine("MAFW setup could not finish: " + error.Message);
        } finally {
            try { Directory.Delete(temporary, true); } catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        if (!version && !Console.IsInputRedirected) {
            Console.WriteLine("Press Enter to close this window.");
            Console.ReadLine();
        }
        return result;
    }
}
