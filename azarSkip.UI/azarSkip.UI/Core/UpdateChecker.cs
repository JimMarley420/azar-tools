using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Windows;

namespace azarSkip.UI.Core;

public static class UpdateChecker
{
    private const string BaseUrl = "https://version.multichat.cloud/AzarRemote";

    public static string GetCurrentVersion()
    {
        var versionFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "version.txt");
        if (!File.Exists(versionFile))
            return "0.0.0";

        try
        {
            var content = File.ReadAllText(versionFile).Trim();

            foreach (var line in content.Split('\n'))
            {
                var trimmed = line.Trim();
                if (trimmed.StartsWith("Version="))
                    return trimmed["Version=".Length..].Trim();
            }

            if (Version.TryParse(content, out _))
                return content;

            return "0.0.0";
        }
        catch
        {
            return "0.0.0";
        }
    }

    public static async Task CheckAndPromptAsync(Window owner)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };

            var remoteVersion = (await http.GetStringAsync($"{BaseUrl}/version.txt")).Trim();

            if (string.IsNullOrEmpty(remoteVersion))
                return;

            var currentVersion = GetCurrentVersion();

            if (!IsNewer(remoteVersion, currentVersion))
                return;

            var result = FluentDialog.ShowConfirm(
                owner,
                $"Une mise à jour est disponible : v{remoteVersion}\n\n(Vous êtes en v{currentVersion})\n\nVoulez-vous la télécharger ?");

            if (!result)
                return;

            await DownloadAndInstallAsync(remoteVersion, owner);
        }
        catch
        {
            // Silently ignore update check failures — app works normally
        }
    }

    private static bool IsNewer(string remote, string current)
    {
        if (Version.TryParse(remote, out var r) && Version.TryParse(current, out var c))
            return r > c;
        return false;
    }

    private static async Task DownloadAndInstallAsync(string version, Window owner)
    {
        var url = $"{BaseUrl}/AzarRemote-{version}-Setup.exe";
        var tempDir = Path.Combine(Path.GetTempPath(), "AzarRemoteUpdate");
        Directory.CreateDirectory(tempDir);
        var installerPath = Path.Combine(tempDir, $"AzarRemote-{version}-Setup.exe");

        var progressWindow = new UpdateProgressWindow { Owner = owner };
        progressWindow.Show();

        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };

            using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
            response.EnsureSuccessStatusCode();

            var totalBytes = response.Content.Headers.ContentLength ?? -1L;
            await using var contentStream = await response.Content.ReadAsStreamAsync();
            await using var fileStream = new FileStream(installerPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920);

            var buffer = new byte[81920];
            long downloaded = 0;
            int bytesRead;
            var lastUpdate = DateTime.MinValue;

            while ((bytesRead = await contentStream.ReadAsync(buffer)) > 0)
            {
                await fileStream.WriteAsync(buffer.AsMemory(0, bytesRead));
                downloaded += bytesRead;

                if (DateTime.UtcNow - lastUpdate > TimeSpan.FromMilliseconds(100))
                {
                    lastUpdate = DateTime.UtcNow;
                    if (totalBytes > 0)
                    {
                        var percent = (double)downloaded / totalBytes * 100;
                        var mb = downloaded / 1024.0 / 1024.0;
                        var totalMb = totalBytes / 1024.0 / 1024.0;
                        progressWindow.UpdateProgress(percent, $"{mb:F1} / {totalMb:F1} Mo");
                    }
                    else
                    {
                        var mb = downloaded / 1024.0 / 1024.0;
                        progressWindow.UpdateProgress(0, $"{mb:F1} Mo téléchargés...");
                    }
                }
            }

            progressWindow.UpdateProgress(100, "Téléchargement terminé !");
            await Task.Delay(300);
            progressWindow.Close();
        }
        catch (Exception ex)
        {
            progressWindow.Close();
            FluentDialog.ShowError(
                owner,
                "Erreur de mise à jour",
                $"Erreur lors du téléchargement :\n{ex.Message}");
            return;
        }

        // Launch installer and close app
        var psi = new ProcessStartInfo
        {
            FileName = installerPath,
            UseShellExecute = true
        };
        Process.Start(psi);
        Application.Current.Shutdown();
    }
}
