using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using Microsoft.Win32;

namespace azarSkip.UI.Core;

internal static class UpdateHost
{
    private static string UpdateRoot => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AzarRemote", "Updates");

    internal static string DirectoryFor(Guid id) => Path.Combine(UpdateRoot, id.ToString("N"));
    internal static string EventName(Guid id) => @"Local\AzarRemote.Update." + id.ToString("N");

    internal static UpdatePolicyStore CreatePolicyStore() => new(
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AzarRemote", "Security"),
        (bytes, name) => ProtectedData.Protect(bytes, Encoding.UTF8.GetBytes("AzarRemote-policy-v2:" + name), DataProtectionScope.CurrentUser),
        (bytes, name) => ProtectedData.Unprotect(bytes, Encoding.UTF8.GetBytes("AzarRemote-policy-v2:" + name), DataProtectionScope.CurrentUser));

    internal static string InstalledDirectory(string executable)
    {
        using var key = Registry.CurrentUser.OpenSubKey(
            @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{D52A9A84-82F3-4E65-BD87-00A8872DE260}_is1");
        var location = key?.GetValue("InstallLocation") as string;
        var actual = Path.GetDirectoryName(Path.GetFullPath(executable))!;
        if (string.IsNullOrWhiteSpace(location) ||
            !string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(location)), actual, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(Path.GetFileName(executable), "AzarRemote.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Azar Remote must be installed before updating.");
        return actual;
    }

    private static void CopyRuntime(string source, string destination, CancellationToken token)
    {
        Directory.CreateDirectory(destination);
        var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var file in Directory.EnumerateFiles(source, "*", options))
        {
            token.ThrowIfCancellationRequested();
            var relative = Path.GetRelativePath(source, file);
            if (relative.StartsWith("unins", StringComparison.OrdinalIgnoreCase)) continue;
            var target = Path.Combine(destination, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target);
        }
    }

    // null means the verified download is ready and the installed process may exit.
    internal static async Task<int?> StartAsync(Window owner, AuthenticatedUpdates.VerifiedUpdate update, CancellationToken token)
    {
        var source = InstalledDirectory(Environment.ProcessPath ?? throw new InvalidOperationException("Missing application path."));
        var id = Guid.NewGuid();
        var directory = DirectoryFor(id);
        var host = Path.Combine(directory, "host");
        bool handoff = false;
        try
        {
            await Task.Run(() => CopyRuntime(source, host, token), token);
            token.ThrowIfCancellationRequested();
            using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, EventName(id));
            var info = new ProcessStartInfo(Path.Combine(host, "AzarRemote.exe"))
            {
                UseShellExecute = false,
                WorkingDirectory = host
            };
            foreach (var arg in new[] { "--update-host", id.ToString("N"), Environment.ProcessId.ToString(),
                update.Channel, update.Version.ToString(), update.Sha256 })
                info.ArgumentList.Add(arg);
            using var process = Process.Start(info) ?? throw new InvalidOperationException("Update host did not start.");
            var readyTask = Task.Run(() => ready.WaitOne());
            try
            {
                owner.Hide();
                var exited = process.WaitForExitAsync();
                var completed = await Task.WhenAny(readyTask, exited);
                if (completed == readyTask && !process.HasExited)
                {
                    handoff = true;
                    return null;
                }
                await exited;
                return process.ExitCode;
            }
            finally
            {
                ready.Set();
                await readyTask;
                if (!handoff) owner.Show();
            }
        }
        finally
        {
            if (!handoff) TryDelete(directory);
        }
    }

    internal static ProcessStartInfo InstallerStartInfo(string installer, string directory, string installDirectory)
    {
        var info = new ProcessStartInfo(installer) { UseShellExecute = false, WorkingDirectory = directory };
        foreach (var arg in new[] { "/VERYSILENT", "/SUPPRESSMSGBOXES", "/SP-", "/NORESTART",
            "/NORESTARTAPPLICATIONS", "/RESTARTEXITCODE=3010", "/DIR=" + installDirectory, "/LOG=" + Path.Combine(directory, "install.log") })
            info.ArgumentList.Add(arg);
        return info;
    }

    internal static async Task CleanupAfterExitAsync(Guid id, int hostId)
    {
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            try
            {
                using var process = Process.GetProcessById(hostId);
                await process.WaitForExitAsync(timeout.Token);
            }
            catch (ArgumentException) { /* Already exited. */ }
            TryDelete(DirectoryFor(id));
        }
        catch (Exception ex) { Trace.TraceWarning("Update cleanup failed: {0}", ex.Message); }
    }

    private static void TryDelete(string directory)
    {
        try { if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        { Trace.TraceWarning("Update cleanup failed: {0}", ex.Message); }
    }
}
