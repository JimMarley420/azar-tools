using System.ComponentModel;
using System.Reflection;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Windows.Input;
using System.Windows.Media;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using azarSkip.UI.Core;
using Wpf.Ui.Appearance;

namespace azarSkip.UI;

public partial class GuestSessionWindow : Wpf.Ui.Controls.FluentWindow
{
    private GuestSessionClient? _client;
    private CancellationTokenSource? _lifetime;
    private Task? _run;
    private bool _busy;
    private bool _leaving;
    private bool _closing;
    private bool _canClose;

    private readonly string _preferencesPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "AzarRemotePreview",
        "v2-preferences.json");
    private SessionPreferences _preferences = new();
    private bool _compact;
    private CancellationTokenSource? _updateCancellation;
    private bool _closeAfterUpdate;
    private string? _startupAvailableVersion;
    private bool _startupUpdateChecked;
    private bool _updateRequired;
    private bool _updatePolicyUnavailable;
    private string? _updatePublicKey;
    private string? _previewVersion;
    private bool? _installedPrerelease;
    private double _normalWidth = 880;
    private double _normalHeight = 620;
    private WindowState _normalState;
    private static readonly string[] ThemeKeys =
        ["Canvas", "RailBrush", "Surface", "Line", "Ink", "Muted", "Accent", "AccentInk", "Hover", "Online", "Warning", "Disabled"];
    private readonly Dictionary<string, object> _normalTheme = new();
    private readonly ResourceDictionary _lightTheme = new() { Source = new Uri("Themes/SessionLight.xaml", UriKind.Relative) };
    private bool _themeReady;

    public GuestSessionWindow()
    {
        InitializeComponent();
        var assembly = typeof(GuestSessionWindow).Assembly;
        _previewVersion = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0];
        var metadata = assembly.GetCustomAttributes<AssemblyMetadataAttribute>().ToArray();
        _updatePublicKey = metadata.FirstOrDefault(x => x.Key == "V2UpdatePublicKey")?.Value;
        foreach (var key in ThemeKeys) _normalTheme[key] = FindResource(key);
        _preferences = SessionPreferences.Load(_preferencesPath, out var loaded);
        PreviewUpdatesCheck.IsChecked = _preferences.IncludeTestReleases;
        ApplyContrast();
        ApplyLanguage();
        var selectedTheme = _preferences.Theme == "light" ? LightTheme : DarkTheme;
        selectedTheme.IsChecked = true;
        _themeReady = true;
        PinCheck.IsChecked = _preferences.AlwaysOnTop;
        Topmost = _preferences.AlwaysOnTop;
        if (!loaded) PreferencesFeedback.Text = L("prefRead");
        SystemParameters.StaticPropertyChanged += SystemSettingsChanged;
        Render(new("idle"));
        Loaded += (_, _) =>
        {
            ApplyContrast();
            ArrangeWorkspace();
            Render(_client?.State ?? new("idle"));
            InvitationBox.Focus();
            if (!_startupUpdateChecked)
            {
                _startupUpdateChecked = true;
                _ = CheckUpdateAsync(startup: true);
            }
        };
    }

    private string L(string key) => SessionLanguage.Text(_preferences.Language, key);
    private bool _languageReady;

    private void ApplyLanguage()
    {
        foreach (var key in SessionLanguage.Keys) Resources["L_" + key] = L(key);
        Language = System.Windows.Markup.XmlLanguage.GetLanguage(SessionLanguage.Normalize(_preferences.Language));
        if (UpdatePanel.Visibility == Visibility.Visible && !UpdatesConfigured)
            UpdateFeedback.Text = L("updateNotConfigured");
        RenderVersion();
        StartupUpdateButton.Content = L("updateNotice");
        if (_startupAvailableVersion is not null)
            StartupUpdateButton.ToolTip = string.Format(L("updateAvailable"), _startupAvailableVersion);
        CompactButton.Content = L(_compact ? "expand" : "compact");
        LanguageBox.SelectedIndex = SessionLanguage.Normalize(_preferences.Language) == "en" ? 1 : 0;
        _languageReady = true;
    }

    private void RenderVersion()
    {
        var version = _previewVersion ?? "0.0.0";
        AboutVersion.Text = version == "0.0.0" ? L("devVersion") : L("version") + version;
        VersionText.Text = AboutVersion.Text + (_installedPrerelease switch
        {
            true => "  ·  Testing",
            false => "  ·  Stable",
            null => ""
        });
    }

    private void Language_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_languageReady || LanguageBox.SelectedItem is not ComboBoxItem { Tag: string language } ||
            language == _preferences.Language) return;
        _preferences = _preferences with { Language = language };
        FeedbackText.Text = "";
        ApplyLanguage();
        SavePreferences();
        Render(_client?.State ?? new("idle"));
    }

    private void Theme_Changed(object sender, RoutedEventArgs e)
    {
        if (!_themeReady || sender is not RadioButton { Tag: string theme } ||
            theme == _preferences.Theme) return;
        _preferences = _preferences with { Theme = theme };
        ApplyContrast();
        Render(_client?.State ?? new("idle"));
        SavePreferences();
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
        bool light = _preferences.Theme == "light";
        bool highContrast = SystemParameters.HighContrast;
        if (IsLoaded)
            ApplicationThemeManager.Apply(highContrast ? ApplicationTheme.HighContrast :
                light ? ApplicationTheme.Light : ApplicationTheme.Dark, Wpf.Ui.Controls.WindowBackdropType.None);
        foreach (var key in ThemeKeys)
            Resources[key] = highContrast ? map[key] : light ? _lightTheme[key] : _normalTheme[key];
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
            MinWidth = 360;
            MinHeight = 390;
            Width = 400;
            Height = 490;
            CompactButton.Content = L("expand");
        }
        else
        {
            MinWidth = 640;
            MinHeight = 440;
            Width = Math.Max(MinWidth, _normalWidth);
            Height = Math.Max(MinHeight, _normalHeight);
            WindowState = _normalState;
            CompactButton.Content = L("compact");
        }
        ArrangeWorkspace();
    }

    private void Workspace_SizeChanged(object sender, SizeChangedEventArgs e) => ArrangeWorkspace();

    private void ArrangeWorkspace()
    {
        if (NavigationColumn is null || PageContent is null || SessionNavLabel is null ||
            SettingsNavLabel is null || AboutNavLabel is null) return;
        bool expanded = !_compact && LayoutRoot.ActualWidth >= 760;
        NavigationColumn.Width = new GridLength(expanded ? 176 : 56);
        SessionNavLabel.Visibility = SettingsNavLabel.Visibility = AboutNavLabel.Visibility =
            expanded ? Visibility.Visible : Visibility.Collapsed;
        PageContent.Margin = new Thickness(_compact || LayoutRoot.ActualWidth < 640 ? 12 : 24);
    }

    private void Controls_SizeChanged(object sender, SizeChangedEventArgs e) => ArrangeControls();

    private void ArrangeControls()
    {
        if (SpotifyPanel is null || ControlGrid is null || ControlGap is null || SpotifyColumn is null) return;
        var showSpotify = SpotifyPanel.Visibility == Visibility.Visible;
        var sideBySide = showSpotify && ControlGrid.ActualWidth >= 600;
        ControlGap.Width = new GridLength(sideBySide ? 12 : 0);
        SpotifyColumn.Width = sideBySide ? new GridLength(1, GridUnitType.Star) : new GridLength(0);
        Grid.SetColumn(SpotifyPanel, sideBySide ? 2 : 0);
        Grid.SetRow(SpotifyPanel, sideBySide ? 0 : 1);
        SpotifyPanel.Margin = new Thickness(0, showSpotify && !sideBySide ? 12 : 0, 0, 0);
    }

    private void SavePreferences()
    {
        var saved = _preferences.TrySave(_preferencesPath);
        PreferencesFeedback.Text = saved ? "" : L("prefWrite");
        if (!saved) FeedbackText.Text = PreferencesFeedback.Text;
    }

    private void Pin_Click(object sender, RoutedEventArgs e)
    {
        Topmost = PinCheck.IsChecked == true;
        _preferences = _preferences with { AlwaysOnTop = Topmost };
        SavePreferences();
    }

    private bool UpdatesConfigured => !string.IsNullOrWhiteSpace(_updatePublicKey) && !string.IsNullOrWhiteSpace(_previewVersion);

    private void PreviewUpdates_Click(object sender, RoutedEventArgs e)
    {
        bool enabled = PreviewUpdatesCheck.IsChecked == true;
        if (enabled && System.Windows.MessageBox.Show(this, L("previewWarning"), L("previewConfirmTitle"),
                MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes)
        {
            PreviewUpdatesCheck.IsChecked = _preferences.IncludeTestReleases;
            return;
        }

        _preferences = _preferences with { IncludeTestReleases = enabled };
        _startupAvailableVersion = null;
        SavePreferences();
        Render(_client?.State ?? new("idle"));
    }

    private void ReadStablePolicy(UpdatePolicyStore store)
    {
        try
        {
            _updateRequired = store.Load("stable")?.RequiresUpdate(_previewVersion!) == true;
            _updatePolicyUnavailable = false;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or CryptographicException
            or InvalidDataException or FormatException or System.Text.Json.JsonException)
        {
            _updatePolicyUnavailable = true;
        }
    }

    private bool UpdateBlocksSession => _updateRequired || _updatePolicyUnavailable;

    private void StartupUpdate_Click(object sender, RoutedEventArgs e)
    {
        ShowPage("about");
        CheckUpdate_Click(sender, e);
    }

    private async void CheckUpdate_Click(object sender, RoutedEventArgs e) => await CheckUpdateAsync(startup: false);

    private async Task CheckUpdateAsync(bool startup)
    {
        if (!UpdatesConfigured || _updateCancellation is not null || _run is not null || _closing) return;
        using var cancellation = new CancellationTokenSource();
        _updateCancellation = cancellation;
        Render(_client?.State ?? new("idle"));
        var store = UpdateHost.CreatePolicyStore();
        try
        {
            ReadStablePolicy(store);
            const string channel = "stable";
            if (!startup) UpdateFeedback.Text = L("updateChecking");
            using var updates = new AuthenticatedUpdates(_updatePublicKey!, _previewVersion!, store, channel);
            AuthenticatedUpdates.VerifiedUpdate? available;
            try
            {
                available = await updates.CheckAsync(cancellation.Token);
            }
            finally
            {
                _installedPrerelease = updates.CurrentReleaseIsPrerelease;
                RenderVersion();
            }
            ReadStablePolicy(store);
            cancellation.Token.ThrowIfCancellationRequested();

            // Always refresh the stable minimum before considering optional test releases.
            using var preview = _preferences.IncludeTestReleases && !UpdateBlocksSession
                ? new AuthenticatedUpdates(_updatePublicKey!, _previewVersion!, store, "preview")
                : null;
            if (preview is not null)
            {
                try
                {
                    var candidate = await preview.CheckAsync(cancellation.Token);
                    if (candidate is not null && (available is null || candidate.Version.CompareTo(available.Version) > 0))
                        available = candidate;
                }
                catch (Exception ex) when (available is not null && !cancellation.IsCancellationRequested &&
                    ex is HttpRequestException or IOException or InvalidDataException or CryptographicException
                        or System.Text.Json.JsonException or FormatException or OperationCanceledException)
                {
                    // A failed test-release check must not hide a verified stable update.
                    Trace.TraceWarning("Test-release check failed: {0}", ex.Message);
                }
                cancellation.Token.ThrowIfCancellationRequested();
            }

            _startupAvailableVersion = available?.Version.ToString();
            if (available is null)
            {
                if (!startup) UpdateFeedback.Text = L("updateCurrent");
                return;
            }
            string version = available.Version.ToString();
            if (startup && available.Channel == "stable" && !UpdateBlocksSession &&
                _preferences.SuppressesUpdate(version, available.Policy, DateTimeOffset.UtcNow))
            {
                _startupAvailableVersion = null;
                return;
            }

            UpdateFeedback.Text = string.Format(L("updateAvailable"), available.Version);
            var dialog = new UpdateConfirmationWindow(this, _preferences.Language, _previewVersion!, available, _updateRequired);
            if (dialog.ShowDialog() != true)
            {
                if (_updateRequired)
                {
                    _closeAfterUpdate = true;
                }
                else if (available.Channel == "stable")
                {
                    if (dialog.SkipVersion)
                        _preferences = _preferences with { SkippedUpdate = version };
                    else if (available.Policy == "recommended")
                        _preferences = _preferences with { RemindedUpdate = version, RemindAfter = DateTimeOffset.UtcNow.AddHours(24) };
                    if (dialog.SkipVersion || available.Policy == "recommended")
                    {
                        _startupAvailableVersion = null;
                        SavePreferences();
                    }
                }
                return;
            }
            ShowPage("about");
            cancellation.Token.ThrowIfCancellationRequested();
            UpdateFeedback.Text = L("updatePreparing");
            UpdateProgress.IsIndeterminate = true;
            UpdateProgress.Visibility = Visibility.Visible;
            var exitCode = await UpdateHost.StartAsync(this, available, cancellation.Token);
            if (exitCode is null)
                _closeAfterUpdate = true;
            else
                UpdateFeedback.Text = L(exitCode == 2 ? "updateCancelled" : "updateFailed");
        }
        catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
        {
            UpdateFeedback.Text = L("updateAccessDenied");
        }
        catch (OperationCanceledException)
        {
            UpdateFeedback.Text = cancellation.IsCancellationRequested ? L("updateCancelled") : L("updateFailed");
        }
        catch (Exception)
        {
            UpdateFeedback.Text = L("updateFailed");
        }
        finally
        {
            _updateCancellation = null;
            UpdateProgress.IsIndeterminate = false;
            UpdateProgress.Visibility = Visibility.Collapsed;
            if (_closeAfterUpdate)
                _ = Dispatcher.BeginInvoke(new Action(Close));
            else if (IsLoaded)
            {
                Render(_client?.State ?? new("idle"));
                if (UpdateBlocksSession)
                {
                    ShowPage("about");
                    string reason = _updatePolicyUnavailable ? "updatePolicyUnavailable" : "updateSessionBlocked";
                    UpdateFeedback.Text = L(reason) + " " + UpdateFeedback.Text;
                }
            }
        }
    }

    private void OpenReleases_Click(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo("https://github.com/JimMarley420/azar-tools/releases") { UseShellExecute = true }); }
        catch (Exception) { UpdateFeedback.Text = L("browserError"); }
    }

    private void CancelUpdate_Click(object sender, RoutedEventArgs e) => _updateCancellation?.Cancel();

    private void Website_Click(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo("https://jimmarley420.github.io/azar-tools/") { UseShellExecute = true }); }
        catch (Exception) { FeedbackText.Text = L("browserError"); }
    }

    private void Repository_Click(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo("https://github.com/JimMarley420/azar-tools") { UseShellExecute = true }); }
        catch (Exception) { FeedbackText.Text = L("browserError"); }
    }

    private void Invitation_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && JoinButton.IsEnabled)
        {
            e.Handled = true;
            Join_Click(sender, e);
        }
    }

    private void Message_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || !SendMessageButton.IsEnabled) return;
        e.Handled = true;
        SendMessage_Click(SendMessageButton, e);
    }

    private void Track_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || !SpotifyTrackButton.IsEnabled) return;
        e.Handled = true;
        SpotifyRequest_Click(SpotifyTrackButton, e);
    }

    private async void Join_Click(object sender, RoutedEventArgs e)
    {
        if (!CanJoinSession || _run is not null || _closing) return;
        var token = InvitationBox.Password.Trim();
        if (!Regex.IsMatch(token, "^[a-f0-9]{64}$"))
        {
            FeedbackText.Text = L("invalidInvitation");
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
        catch (Exception) { FeedbackText.Text = L("connectionInterrupted"); }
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
            if (action == "country")
            {
                if (CountryBox.SelectedItem is not ComboBoxItem { Tag: string country }) return;
                await client.ChangeCountryAsync(country);
            }
            else await client.CommandAsync(action);
            FeedbackText.Text = L("relayed");
        }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); }
        catch (Exception) { FeedbackText.Text = L("unconfirmed"); }
        finally { _busy = false; Render(_client?.State ?? new("idle")); }
    }

    private async void SendMessage_Click(object sender, RoutedEventArgs e)
    {
        if (_busy || _leaving || _closing || _client is not { } client || !client.State.CanCommand("message")) return;
        var text = MessageBox.Text;
        _busy = true;
        FeedbackText.Text = "";
        Render(client.State);
        try
        {
            await client.SendMessageAsync(text);
            MessageBox.Clear();
            FeedbackText.Text = L("messageSent");
        }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); }
        catch (Exception) { FeedbackText.Text = L("unconfirmed"); }
        finally { _busy = false; Render(_client?.State ?? new("idle")); }
    }

    private async void SpotifyRequest_Click(object sender, RoutedEventArgs e)
    {
        if (_busy || _leaving || _closing || _client is not { } client ||
            sender is not Button { Tag: string operation } || !client.State.CanCommand("spotify_request")) return;
        _busy = true;
        FeedbackText.Text = "";
        Render(client.State);
        try
        {
            if (operation == "track")
            {
                await client.RequestSpotifyTrackAsync(SpotifyTrackBox.Text);
                SpotifyTrackBox.Clear();
            }
            else await client.RequestSpotifyAsync(operation);
            FeedbackText.Text = L("spotifyRequestSent");
        }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); }
        catch (Exception) { FeedbackText.Text = L("unconfirmed"); }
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
        catch (Exception) { FeedbackText.Text = L("localDisconnect"); }
        finally { if (_lifetime == lifetime) lifetime.Cancel(); }
        try { if (_run is { } run) await run; }
        catch (Exception) { FeedbackText.Text = L("connectionInterrupted"); }
        finally { _leaving = false; Render(_client?.State ?? client.State); }
    }

    protected override async void OnClosing(CancelEventArgs e)
    {
        if (_updateCancellation is not null)
        {
            e.Cancel = true;
            _closeAfterUpdate = true;
            _updateCancellation.Cancel();
            return;
        }
        if (_canClose) { base.OnClosing(e); return; }
        if (_run is null) { base.OnClosing(e); return; }
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        try { await LeaveAsync(); }
        finally { _canClose = true; Close(); }
    }

    private bool CanJoinSession =>
        (!UpdatesConfigured || _startupUpdateChecked) && _updateCancellation is null && !UpdateBlocksSession;

    private void Render(GuestState state)
    {
        var idle = state.Status == "idle";
        JoinButton.IsEnabled = idle && _run is null && !_leaving && !_closing && CanJoinSession;
        CheckUpdateButton.IsEnabled = idle && _run is null && !_closing && UpdatesConfigured && _updateCancellation is null;
        StartupUpdateButton.Visibility = CheckUpdateButton.IsEnabled && _startupAvailableVersion is not null ? Visibility.Visible : Visibility.Collapsed;
        if (_startupAvailableVersion is not null)
            StartupUpdateButton.ToolTip = string.Format(L("updateAvailable"), _startupAvailableVersion);
        PreviewUpdatesCheck.IsEnabled = CheckUpdateButton.IsEnabled && !UpdateBlocksSession;
        CancelUpdateButton.Visibility = _updateCancellation is null ? Visibility.Collapsed : Visibility.Visible;
        EndpointBox.IsEnabled = idle && !_closing;
        InvitationBox.IsEnabled = idle && !_closing;
        LeaveButton.IsEnabled = !idle && !_leaving && !_closing;
        NextButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("next");
        StartButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("start");
        StopButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("stop");
        CountryPanel.Visibility = !idle && state.HasCapability("country") ? Visibility.Visible : Visibility.Collapsed;
        CountryBox.IsEnabled = CountryButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("country");
        var showMessage = state.HasCapability("message") && !idle;
        MessagePanel.Visibility = showMessage ? Visibility.Visible : Visibility.Collapsed;
        MessageBox.IsEnabled = SendMessageButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("message");
        if (!showMessage) MessageBox.Clear();
        var showSpotify = !idle && state.Session?.SpotifyReady == true && state.HasCapability("spotify_request");
        SpotifyPanel.Visibility = showSpotify ? Visibility.Visible : Visibility.Collapsed;
        ArrangeControls();
        SpotifyPreviousButton.IsEnabled = SpotifyNextButton.IsEnabled = SpotifyPlayButton.IsEnabled = SpotifyPauseButton.IsEnabled =
            !_busy && !_leaving && !_closing && state.CanCommand("spotify_request");
        SpotifyTrackBox.IsEnabled = SpotifyTrackButton.IsEnabled = SpotifyPlayButton.IsEnabled;
        if (!showSpotify || !state.CanCommand("spotify_request")) SpotifyTrackBox.Clear();
        var view = SessionPresentation.From(state, _preferences.Language);
        JoinPanel.Visibility = view.ShowJoin ? Visibility.Visible : Visibility.Collapsed;
        WaitingPanel.Visibility = view.ShowWaiting ? Visibility.Visible : Visibility.Collapsed;
        ActivePanel.Visibility = view.ShowControls ? Visibility.Visible : Visibility.Collapsed;
        LeaveButton.Visibility = idle ? Visibility.Collapsed : Visibility.Visible;
        LeaveButton.Content = state.Status == "connecting" ? L("cancel") : L("leave");
        WaitingTitle.Text = state.Status == "connecting" ? L("connectingTitle") : L("reconnection");
        WaitingDescription.Text = state.Status == "connecting" ? L("verifyInvite") : L("restoreSession");
        StatusText.Text = view.Status;
        StatusDot.Fill = (Brush)FindResource(view.Tone == "online" ? "Online" : view.Tone == "warning" ? "Warning" : "Muted");
        SessionDetail.Text = view.Detail;
        HostText.Text = string.IsNullOrEmpty(view.Host) ? "" : L("host") + " · " + view.Host;
        PermissionText.Text = view.Permission;
        ControlHint.Text = view.Hint;
        if (state.Error is { } error) FeedbackText.Text = ErrorText(error);

    }

    private string ErrorText(string code) => code switch
    {
        "spotify_query" => L("spotifyQueryInvalid"),
        "spotify_unavailable" => L("spotifyUnavailable"),
        "spotify_request_rate" => L("spotifyRequestRate"),
        "spotify_pending" => L("spotifyPending"),
        "invalid_text" => L("invalidText"),
        "invalid_country" => L("invalidCountry"),
        "message_rate" => L("messageRate"),
        "invalid_endpoint" => L("invalidEndpoint"),
        "invalid_invite" => L("invalidInvite"),
        "host_unavailable" => L("hostUnavailable"),
        "forbidden" => L("forbidden"),
        "paused" => L("pausedByHost"),
        "revoked" => L("revoked"),
        "session_closed" => L("closed"),
        "resume_expired" => L("resumeExpired"),
        "connection_failed" => L("unreachable"),
        "request_interrupted" => L("requestInterrupted"),
        "capacity" => L("full"),
        _ => L("actionError")
    };
}
