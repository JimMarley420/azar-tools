using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Media;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class UpdateProgressWindow : Window
{
    private readonly CancellationTokenSource _cancellation = new();
    private readonly string _language;
    private readonly Guid _id;
    private readonly int _parentId;
    private readonly string _channel;
    private readonly string _version;
    private readonly string _sha256;
    private bool _installing;
    private bool _finished;
    private int _exitCode = 1;

    public UpdateProgressWindow(Guid id, int parentId, string channel, string version, string sha256)
    {
        InitializeComponent();
        _id = id;
        _parentId = parentId;
        _channel = channel;
        _version = version;
        _sha256 = sha256;
        var preferences = SessionPreferences.Load(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AzarRemotePreview", "v2-preferences.json"), out _);
        _language = preferences.Language;
        Language = System.Windows.Markup.XmlLanguage.GetLanguage(SessionLanguage.Normalize(_language));
        if (preferences.Theme == "light")
            Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("Themes/SessionLight.xaml", UriKind.Relative) });
        if (SystemParameters.HighContrast)
        {
            Resources["Canvas"] = SystemColors.WindowBrush;
            Resources["Surface"] = SystemColors.WindowBrush;
            Resources["Ink"] = SystemColors.WindowTextBrush;
            Resources["Muted"] = SystemColors.WindowTextBrush;
            Resources["Line"] = SystemColors.WindowTextBrush;
            Resources["Accent"] = SystemColors.HighlightBrush;
            Resources["Warning"] = SystemColors.WindowTextBrush;
        }
        Heading.Text = L("updates");
        VersionText.Text = string.Format(L("updateAvailable"), version);
        StatusText.Text = L("updateChecking");
        ActionButton.Content = L("cancel");
        Loaded += async (_, _) => await RunAsync();
    }

    private string L(string key) => SessionLanguage.Text(_language, key);

    private async Task RunAsync()
    {
        var directory = UpdateHost.DirectoryFor(_id);
        try
        {
            if (!string.Equals(Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory),
                Path.Combine(directory, "host"), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Invalid update host directory.");
            using var parent = Process.GetProcessById(_parentId);
            var installDirectory = UpdateHost.InstalledDirectory(parent.MainModule?.FileName
                ?? throw new InvalidOperationException("Missing installed process."));
            using var ready = EventWaitHandle.OpenExisting(UpdateHost.EventName(_id));
            var assembly = typeof(UpdateProgressWindow).Assembly;
            var current = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];
            var key = assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
                .Single(x => x.Key == "V2UpdatePublicKey").Value!;
            using var updates = new AuthenticatedUpdates(key, current, UpdateHost.CreatePolicyStore(), _channel);
            var available = await updates.CheckAsync(_cancellation.Token);
            if (available is null || available.Channel != _channel ||
                available.Version.ToString() != _version || available.Sha256 != _sha256)
                throw new InvalidDataException("The confirmed update is no longer available.");
            var installer = Path.Combine(directory, available.FileName);
            Progress.IsIndeterminate = false;
            StatusText.Text = L("updateDownloading");
            var progress = new Progress<int>(percent =>
            {
                if (_installing || _finished) return;
                Progress.Value = percent;
                StatusText.Text = string.Format(L("updateProgress"), percent);
            });
            await updates.DownloadAsync(available, installer, _cancellation.Token, progress);
            _cancellation.Token.ThrowIfCancellationRequested();
            _installing = true;
            ActionButton.IsEnabled = false;
            Progress.IsIndeterminate = true;
            StatusText.Text = L("updateInstalling");
            ready.Set();
            using (var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30)))
                await parent.WaitForExitAsync(deadline.Token);
            await InstallAndRestartAsync(installer, directory, installDirectory);
        }
        catch (OperationCanceledException) when (_cancellation.IsCancellationRequested && !_installing)
        {
            Finish(2);
        }
        catch (Exception ex)
        {
            _finished = true;
            Trace.TraceError("Update failed: {0}", ex);
            Progress.Visibility = Visibility.Collapsed;
            StatusText.Text = L(_installing ? "updateInstallationFailed" : "updateFailed");
            ErrorText.Text = _installing ? string.Format(L("updateRecovery"), directory) : ex.Message;
            ErrorText.Visibility = Visibility.Visible;
            ActionButton.Content = L("close");
            ActionButton.IsEnabled = true;
        }
    }

    private async Task InstallAndRestartAsync(string installer, string directory, string installDirectory)
    {
        using var setup = Process.Start(UpdateHost.InstallerStartInfo(installer, directory, installDirectory))
            ?? throw new InvalidOperationException("Installer did not start.");
        await setup.WaitForExitAsync();
        if (setup.ExitCode != 0) throw new InvalidOperationException("Installer exit code: " + setup.ExitCode);
        var executable = Path.Combine(installDirectory, "AzarRemote.exe");
        var expected = Version.Parse(_version);
        var actual = AssemblyName.GetAssemblyName(Path.Combine(installDirectory, "AzarRemote.dll")).Version;
        if (actual != new Version(expected.Major, expected.Minor, expected.Build, 0) ||
            File.ReadAllText(Path.Combine(installDirectory, "version.txt")).Trim() != "Version=" + _version ||
            !File.Exists(executable))
            throw new InvalidDataException("Installed version does not match the confirmed update.");
        StatusText.Text = L("updateRestarting");
        var restart = new ProcessStartInfo(executable) { UseShellExecute = false, WorkingDirectory = installDirectory };
        foreach (var arg in new[] { "--cleanup-update", _id.ToString("N"), Environment.ProcessId.ToString() })
            restart.ArgumentList.Add(arg);
        using var application = Process.Start(restart) ?? throw new InvalidOperationException("Application did not restart.");
        Finish(0);
    }

    private void Finish(int code)
    {
        _finished = true;
        _exitCode = code;
        Application.Current.Shutdown(code);
    }

    private void Action_Click(object sender, RoutedEventArgs e)
    {
        if (_finished) Finish(_exitCode);
        else if (!_installing) _cancellation.Cancel();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_finished)
        {
            e.Cancel = true;
            if (!_installing) _cancellation.Cancel();
        }
        base.OnClosing(e);
    }

    protected override void OnClosed(EventArgs e)
    {
        _cancellation.Dispose();
        base.OnClosed(e);
    }
}
