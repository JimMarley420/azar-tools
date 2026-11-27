using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows.Input;
using System.Windows.Media;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class GuestSessionWindow : Window
{
    private GuestSessionClient? _client;
    private CancellationTokenSource? _lifetime;
    private Task? _run;
    private bool _busy;
    private bool _leaving;
    private bool _closing;
    private bool _canClose;

    private readonly string _preferencesPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AzarRemote", "v2-preferences.json");
    private SessionPreferences _preferences = new();
    private bool _compact;
    private bool _openingLegacy;
    private double _normalWidth = 860;
    private double _normalHeight = 600;
    private WindowState _normalState;
    private static readonly string[] ThemeKeys =
        ["Canvas", "RailBrush", "Surface", "Line", "Ink", "Muted", "Accent", "AccentInk", "Hover", "Online", "Warning", "Disabled"];
    private readonly Dictionary<string, object> _normalTheme = new();

    public GuestSessionWindow()
    {
        InitializeComponent();
        foreach (var key in ThemeKeys) _normalTheme[key] = FindResource(key);
        ApplyContrast();
        _preferences = SessionPreferences.Load(_preferencesPath, out var loaded);
        PinCheck.IsChecked = _preferences.AlwaysOnTop;
        Topmost = _preferences.AlwaysOnTop;
        GuidePanel.Visibility = _preferences.GuideDismissed ? Visibility.Collapsed : Visibility.Visible;
        if (!loaded) PreferencesFeedback.Text = "Préférences illisibles. Les valeurs par défaut sont utilisées.";
        SystemParameters.StaticPropertyChanged += SystemSettingsChanged;
        var version = UpdateChecker.GetCurrentVersion();
        VersionText.Text = version == "0.0.0" ? "Version de développement" : "Version " + version;
        AboutVersion.Text = VersionText.Text;
        Render(new("idle"));
        Loaded += (_, _) => InvitationBox.Focus();
    }

    private void SystemSettingsChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(SystemParameters.HighContrast))
            Dispatcher.BeginInvoke(() => { ApplyContrast(); Render(_client?.State ?? new("idle")); });
    }

    private void ApplyContrast()
    {
        var map = new Dictionary<string, Brush>
        {
            ["Canvas"] = SystemColors.WindowBrush, ["RailBrush"] = SystemColors.WindowBrush,
            ["Surface"] = SystemColors.WindowBrush, ["Line"] = SystemColors.WindowTextBrush,
            ["Ink"] = SystemColors.WindowTextBrush, ["Muted"] = SystemColors.WindowTextBrush,
            ["Accent"] = SystemColors.HighlightBrush, ["AccentInk"] = SystemColors.HighlightTextBrush,
            ["Hover"] = SystemColors.ControlBrush, ["Online"] = SystemColors.WindowTextBrush,
            ["Warning"] = SystemColors.WindowTextBrush, ["Disabled"] = SystemColors.GrayTextBrush
        };
        foreach (var key in ThemeKeys)
            Resources[key] = SystemParameters.HighContrast ? map[key] : _normalTheme[key];
    }

    protected override void OnClosed(EventArgs e)
    {
        SystemParameters.StaticPropertyChanged -= SystemSettingsChanged;
        base.OnClosed(e);
    }

    private void Navigate_Click(object sender, RoutedEventArgs e)
    {
        if (sender is RadioButton { Tag: string page }) ShowPage(page);
    }

    private void ShowPage(string page)
    {
        SessionPage.Visibility = page == "session" ? Visibility.Visible : Visibility.Collapsed;
        SettingsPage.Visibility = page == "settings" ? Visibility.Visible : Visibility.Collapsed;
        AboutPage.Visibility = page == "about" ? Visibility.Visible : Visibility.Collapsed;
        SessionNav.IsChecked = page == "session";
        SettingsNav.IsChecked = page == "settings";
        AboutNav.IsChecked = page == "about";
        PageScroll.ScrollToTop();
    }

    private void Compact_Click(object sender, RoutedEventArgs e)
    {
        _compact = !_compact;
        if (_compact)
        {
            _normalState = WindowState;
            _normalWidth = RestoreBounds.Width > 0 ? RestoreBounds.Width : Width;
            _normalHeight = RestoreBounds.Height > 0 ? RestoreBounds.Height : Height;
            WindowState = WindowState.Normal;
            ShowPage("session");
            Rail.Visibility = Visibility.Collapsed;
            RailColumn.Width = new GridLength(0);
            MinWidth = 360;
            MinHeight = 360;
            Width = 400;
            Height = 490;
            CompactButton.Content = "Agrandir";
        }
        else
        {
            MinWidth = 720;
            MinHeight = 480;
            Width = Math.Max(MinWidth, _normalWidth);
            Height = Math.Max(MinHeight, _normalHeight);
            RailColumn.Width = new GridLength(188);
            Rail.Visibility = Visibility.Visible;
            WindowState = _normalState;
            CompactButton.Content = "Mode compact";
        }
    }

    private void SavePreferences()
    {
        var saved = _preferences.TrySave(_preferencesPath);
        PreferencesFeedback.Text = saved ? "" : "Impossible d’enregistrer les préférences sur cet appareil.";
        if (!saved) FeedbackText.Text = PreferencesFeedback.Text;
    }

    private void Pin_Click(object sender, RoutedEventArgs e)
    {
        Topmost = PinCheck.IsChecked == true;
        _preferences = _preferences with { AlwaysOnTop = Topmost };
        SavePreferences();
    }

    private void DismissGuide_Click(object sender, RoutedEventArgs e)
    {
        GuidePanel.Visibility = Visibility.Collapsed;
        _preferences = _preferences with { GuideDismissed = true };
        SavePreferences();
        if (InvitationBox.IsEnabled) InvitationBox.Focus();
    }

    private void ShowGuide_Click(object sender, RoutedEventArgs e)
    {
        GuidePanel.Visibility = Visibility.Visible;
        _preferences = _preferences with { GuideDismissed = false };
        SavePreferences();
        ShowPage("session");
        DismissGuideButton.Focus();
    }

    private void Legacy_Click(object sender, RoutedEventArgs e)
    {
        if (_run is not null || _openingLegacy || _leaving || _closing) return;
        _openingLegacy = true;
        try { new MainWindow(checkUpdates: false) { Owner = this }.ShowDialog(); }
        catch (Exception) { FeedbackText.Text = "Impossible d’ouvrir l’ancienne interface."; }
        finally { _openingLegacy = false; }
    }

    private void Repository_Click(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo("https://github.com/JimMarley420/azar-tools") { UseShellExecute = true }); }
        catch (Exception) { FeedbackText.Text = "Impossible d’ouvrir le navigateur."; }
    }

    private void Invitation_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && JoinButton.IsEnabled)
        {
            e.Handled = true;
            Join_Click(sender, e);
        }
    }

    private async void Join_Click(object sender, RoutedEventArgs e)
    {
        if (_run is not null || _closing) return;
        var token = InvitationBox.Password.Trim();
        if (!Regex.IsMatch(token, "^[a-f0-9]{64}$"))
        {
            FeedbackText.Text = "Invitation invalide.";
            return;
        }
        GuestSessionClient client;
        try { client = new GuestSessionClient(EndpointBox.Text.Trim()); }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); return; }

        _client = client;
        var lifetime = new CancellationTokenSource();
        _lifetime = lifetime;
        client.StateChanged += state => Dispatcher.BeginInvoke(() =>
        {
            if (_client == client && !_canClose) Render(state);
        });
        InvitationBox.Clear();
        FeedbackText.Text = "";
        Render(new("connecting"));
        var run = Task.Run(() => client.RunAsync(token, lifetime.Token));
        _run = run;
        try { await run; }
        catch (Exception) { FeedbackText.Text = "Connexion interrompue."; }
        finally
        {
            if (_client == client)
            {
                _run = null;
                _client = null;
                _lifetime = null;
                lifetime.Dispose();
                Render(client.State);
            }
        }
    }

    private async void Command_Click(object sender, RoutedEventArgs e)
    {
        if (_busy || _leaving || _closing || _client is not { } client || sender is not Button { Tag: string action }) return;
        _busy = true;
        FeedbackText.Text = "";
        Render(client.State);
        try
        {
            await client.CommandAsync(action);
            FeedbackText.Text = "Commande transmise au relais.";
        }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); }
        catch (Exception) { FeedbackText.Text = "Transmission non confirmée. Réessayez manuellement."; }
        finally { _busy = false; Render(_client?.State ?? new("idle")); }
    }

    private async void Leave_Click(object sender, RoutedEventArgs e) => await LeaveAsync();

    private async Task LeaveAsync()
    {
        if (_client is not { } client || _lifetime is not { } lifetime) return;
        if (_leaving) { if (_run is { } pending) await pending; return; }
        _leaving = true;
        Render(client.State);
        try { await client.LeaveAsync(); }
        catch (Exception) { FeedbackText.Text = "Déconnexion locale ; le serveur peut conserver brièvement la session."; }
        finally { if (_lifetime == lifetime) lifetime.Cancel(); }
        try { if (_run is { } run) await run; }
        catch (Exception) { FeedbackText.Text = "Connexion interrompue."; }
        finally { _leaving = false; Render(_client?.State ?? client.State); }
    }

    protected override async void OnClosing(CancelEventArgs e)
    {
        if (_canClose) { base.OnClosing(e); return; }
        if (_run is null) { base.OnClosing(e); return; }
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        try { await LeaveAsync(); }
        finally { _canClose = true; Close(); }
    }

    private void Render(GuestState state)
    {
        var idle = state.Status == "idle";
        JoinButton.IsEnabled = idle && _run is null && !_leaving && !_closing;
        EndpointBox.IsEnabled = idle && !_closing;
        InvitationBox.IsEnabled = idle && !_closing;
        LeaveButton.IsEnabled = !idle && !_leaving && !_closing;
        NextButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("next");
        StartButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("start");
        StopButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("stop");
        var view = SessionPresentation.From(state);
        JoinPanel.Visibility = view.ShowJoin ? Visibility.Visible : Visibility.Collapsed;
        WaitingPanel.Visibility = view.ShowWaiting ? Visibility.Visible : Visibility.Collapsed;
        ActivePanel.Visibility = view.ShowControls ? Visibility.Visible : Visibility.Collapsed;
        LeaveButton.Visibility = idle ? Visibility.Collapsed : Visibility.Visible;
        LeaveButton.Content = state.Status == "connecting" ? "Annuler" : "Quitter la session";
        LegacyButton.IsEnabled = idle && _run is null && !_leaving && !_closing;
        WaitingTitle.Text = state.Status == "connecting" ? "Connexion en cours" : "Reconnexion";
        WaitingDescription.Text = state.Status == "connecting" ? "Vérification de l’invitation…" : "Rétablissement de la session…";
        StatusText.Text = view.Status;
        StatusDot.Fill = (Brush)FindResource(view.Tone == "online" ? "Online" : view.Tone == "warning" ? "Warning" : "Muted");
        SessionDetail.Text = view.Detail;
        HostText.Text = view.Host;
        PermissionText.Text = view.Permission;
        ControlHint.Text = view.Hint;
        if (state.Error is { } error) FeedbackText.Text = ErrorText(error);

    }

    private static string ErrorText(string code) => code switch
    {
        "invalid_endpoint" => "Adresse du serveur invalide.",
        "invalid_invite" => "Invitation invalide ou expirée.",
        "host_unavailable" => "Hôte hors ligne.",
        "forbidden" => "Action non autorisée.",
        "paused" => "Contrôle suspendu par l’hôte.",
        "revoked" => "L’hôte a révoqué votre accès.",
        "session_closed" => "La session est terminée.",
        "resume_expired" => "Reconnexion impossible. Demandez une nouvelle invitation.",
        "connection_failed" => "Serveur injoignable.",
        "request_interrupted" => "Transmission non confirmée. Ne pas rejouer automatiquement.",
        "capacity" => "Session complète.",
        _ => "Action impossible."
    };
}
