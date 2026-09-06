using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using azarSkip.UI.Core;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

namespace azarSkip.UI.ViewModels;

public partial class MainViewModel : ObservableObject
{
    private SkipClient? _client;
    private DispatcherTimer? _flashHoldTimer;

    // ── Connexion ─────────────────────────────────────────────────────────

    [ObservableProperty] private string _serverUrl = "wss://azar.multichat.cloud";
    [ObservableProperty] private string _roomCode = "";
    [ObservableProperty] private string _password = "";
    [ObservableProperty] private bool _isConnecting;
    [ObservableProperty] private bool _isConnected;
    [ObservableProperty] private bool _isConnexionExpanded = true;
    [ObservableProperty] private string _connectButtonContent = "Se connecter";
    [ObservableProperty] private string _appVersion = "";

    partial void OnIsConnectingChanged(bool value)
    {
        ConnectButtonContent = value ? "Connexion..." : "Se connecter";
    }

    // ── Erreurs ───────────────────────────────────────────────────────────

    [ObservableProperty] private string _serverError = "";
    [ObservableProperty] private bool _isServerErrorVisible;
    [ObservableProperty] private string _roomError = "";
    [ObservableProperty] private bool _isRoomErrorVisible;
    [ObservableProperty] private string _passwordError = "";
    [ObservableProperty] private bool _isPasswordErrorVisible;

    // ── Statut ────────────────────────────────────────────────────────────

    [ObservableProperty] private string _statusText = "";
    [ObservableProperty] private Brush _statusBrush = Brushes.Gray;
    [ObservableProperty] private bool _isStatusVisible;

    // ── Pays ──────────────────────────────────────────────────────────────

    public List<CountryItem> Countries { get; } = new()
    {
        new("Équilibré", "DEFAULT"),
        new("Mondial", "GLOBAL"),
        new("Suisse et autres pays", "LOCAL"),
        new("Brésil", "BR"),
        new("Turquie", "TR"),
        new("Allemagne", "DE"),
        new("Thaïlande", "TH"),
        new("Italie", "IT"),
        new("Philippines", "PH"),
        new("Espagne", "ES"),
        new("France", "FR"),
        new("Albanie", "AL"),
        new("Algérie", "DZ"),
        new("Colombie", "CO"),
        new("Maroc", "MA"),
        new("Inde", "IN"),
        new("Arabie saoudite", "SA"),
        new("Mexique", "MX"),
        new("Roumanie", "RO"),
        new("Argentine", "AR"),
        new("Kosovo", "XK"),
        new("Corée du Sud", "KR"),
        new("Tunisie", "TN"),
        new("Indonésie", "ID"),
        new("République dominicaine", "DO"),
        new("Macédoine", "MK"),
        new("Chili", "CL"),
        new("Pérou", "PE"),
        new("Équateur", "EC"),
        new("Vietnam", "VN"),
        new("Costa Rica", "CR"),
    };

    [ObservableProperty] private CountryItem? _selectedCountry;

    // ── Flash ─────────────────────────────────────────────────────────────

    [ObservableProperty] private bool _flashIsHolding;

    // ── Modules ──────────────────────────────────────────────────────────

    [ObservableProperty] private bool _isSpotifyEnabled = true;
    [ObservableProperty] private bool _isTtsEnabled = true;
    [ObservableProperty] private bool _isFlashEnabled = true;

    // ── TTS ──────────────────────────────────────────────────────────────

    [ObservableProperty] private string _ttsText = "";

    // ── Géolocalisation ─────────────────────────────────────────────────

    [ObservableProperty] private bool _isGeoVisible;
    [ObservableProperty] private string _geoIp = "";
    [ObservableProperty] private string _geoCountry = "";
    [ObservableProperty] private string _geoCountryCode = "";
    [ObservableProperty] private string _geoRegion = "";
    [ObservableProperty] private string _geoCity = "";
    [ObservableProperty] private string _geoTimezone = "";
    [ObservableProperty] private string _geoIsp = "";
    [ObservableProperty] private string _geoAs = "";
    [ObservableProperty] private string _geoCoords = "";
    [ObservableProperty] private string _geoGoogleMapsUrl = "";
    [ObservableProperty] private bool _isGeoOverlayOn;
    [ObservableProperty] private string _geoOverlayButtonContent = "Afficher à l'écran";

    // ── Spotify ───────────────────────────────────────────────────────────

    [ObservableProperty] private string _spotifySearchQuery = "";
    [ObservableProperty] private SpotifyTrack? _selectedSpotifyTrack;
    [ObservableProperty] private bool _isSpotifySearching;
    [ObservableProperty] private string _spotifySearchButtonContent = "Chercher";
    [ObservableProperty] private bool _hasSpotifyResults;
    public ObservableCollection<SpotifyTrack> SpotifyResults { get; } = new();

    partial void OnIsSpotifySearchingChanged(bool value)
    {
        SpotifySearchButtonContent = value ? "Recherche..." : "Chercher";
    }

    // ── Commands ──────────────────────────────────────────────────────────

    public AsyncRelayCommand ConnectCommand { get; }
    public AsyncRelayCommand DisconnectCommand { get; }
    public AsyncRelayCommand SkipCommand { get; }
    public AsyncRelayCommand EscCommand { get; }
    public AsyncRelayCommand StartCommand { get; }
    public AsyncRelayCommand ApplyCountryCommand { get; }
    public AsyncRelayCommand FlashClickCommand { get; }
    public AsyncRelayCommand SpotifySearchCommand { get; }
    public AsyncRelayCommand SpotifyPlaySelectedCommand { get; }
    public AsyncRelayCommand SpotifyPlayPauseCommand { get; }
    public AsyncRelayCommand SpotifyNextCommand { get; }
    public AsyncRelayCommand SpotifyPrevCommand { get; }
    public AsyncRelayCommand SendTtsCommand { get; }
    public AsyncRelayCommand CheckUpdateCommand { get; }
    public RelayCommand OpenMapsCommand { get; }
    public AsyncRelayCommand ToggleGeoOverlayCommand { get; }

    public MainViewModel()
    {
        AppVersion = $"v{UpdateChecker.GetCurrentVersion()}";

        var savedPassword = CredentialManager.LoadPassword();
        if (!string.IsNullOrEmpty(savedPassword))
            _password = savedPassword;

        ConnectCommand = new AsyncRelayCommand(ExecuteConnectAsync);
        DisconnectCommand = new AsyncRelayCommand(ExecuteDisconnectAsync);
        SkipCommand = new AsyncRelayCommand(ExecuteSkipAsync);
        EscCommand = new AsyncRelayCommand(ExecuteEscAsync);
        StartCommand = new AsyncRelayCommand(ExecuteStartAsync);
        ApplyCountryCommand = new AsyncRelayCommand(ExecuteApplyCountryAsync);
        FlashClickCommand = new AsyncRelayCommand(ExecuteFlashClickAsync);
        SpotifySearchCommand = new AsyncRelayCommand(ExecuteSpotifySearchAsync);
        SpotifyPlaySelectedCommand = new AsyncRelayCommand(ExecuteSpotifyPlaySelectedAsync);
        SpotifyPlayPauseCommand = new AsyncRelayCommand(ExecuteSpotifyPlayPauseAsync);
        SpotifyNextCommand = new AsyncRelayCommand(ExecuteSpotifyNextAsync);
        SpotifyPrevCommand = new AsyncRelayCommand(ExecuteSpotifyPrevAsync);
        SendTtsCommand = new AsyncRelayCommand(ExecuteSendTtsAsync);
        CheckUpdateCommand = new AsyncRelayCommand(ExecuteCheckUpdateAsync);
        OpenMapsCommand = new RelayCommand(ExecuteOpenMaps, () => !string.IsNullOrEmpty(GeoGoogleMapsUrl));
        ToggleGeoOverlayCommand = new AsyncRelayCommand(ExecuteToggleGeoOverlay);
    }

    // ── Connexion ─────────────────────────────────────────────────────────

    private async Task ExecuteConnectAsync()
    {
        ClearErrors();

        if (string.IsNullOrWhiteSpace(ServerUrl))
        {
            ServerError = "URL requise";
            IsServerErrorVisible = true;
            return;
        }

        if (string.IsNullOrWhiteSpace(RoomCode))
        {
            RoomError = "Code room requis";
            IsRoomErrorVisible = true;
            return;
        }

        IsConnecting = true;
        IsConnexionExpanded = false;

        _client = new SkipClient(ServerUrl);
        _client.Connected += OnClientConnected;
        _client.Disconnected += msg => App.Current.Dispatcher.BeginInvoke(() => OnClientDisconnected(msg));
        _client.Joined += (room, role) => App.Current.Dispatcher.BeginInvoke(() => OnClientJoined(room));
        _client.ErrorOccurred += (code, msg) => App.Current.Dispatcher.BeginInvoke(() => OnClientError(code, msg));
        _client.LogReceived += msg => App.Current.Dispatcher.BeginInvoke(() => OnClientLog(msg));
        _client.SpotifyResultsReceived += tracks => App.Current.Dispatcher.BeginInvoke(() => OnSpotifyResults(tracks));
        _client.ModulesReceived += mods => App.Current.Dispatcher.BeginInvoke(() => OnModulesReceived(mods));
        _client.GeoReceived += geo => App.Current.Dispatcher.BeginInvoke(() => OnGeoReceived(geo));

        await _client.ConnectAsync();
    }

    private async Task ExecuteDisconnectAsync()
    {
        if (_client != null)
        {
            _client.AutoReconnect = false;
            await _client.DisconnectAsync();
            _client.Dispose();
            _client = null;
        }

        IsConnected = false;
        IsConnecting = false;
        IsConnexionExpanded = true;
        IsStatusVisible = false;
        IsSpotifyEnabled = true;
        IsTtsEnabled = true;
        IsFlashEnabled = true;
        IsGeoVisible = false;
        GeoIp = "";
        GeoCountry = "";
        GeoCountryCode = "";
        GeoRegion = "";
        GeoCity = "";
        GeoTimezone = "";
        GeoIsp = "";
        GeoAs = "";
        GeoCoords = "";
        GeoGoogleMapsUrl = "";
        IsGeoOverlayOn = false;
        GeoOverlayButtonContent = "Afficher à l'écran";
        ClearErrors();
    }

    private void OnClientConnected()
    {
        ClearErrors();
        _ = _client!.JoinRoomAsync(RoomCode.Trim().ToUpperInvariant(), "skipper", Password);
    }

    private void OnClientDisconnected(string reason)
    {
        IsConnected = false;
        IsConnecting = false;
        IsConnexionExpanded = true;
        ShowStatus($"Déconnecté : {reason}", Brushes.Orange);
    }

    private void OnClientJoined(string room)
    {
        CredentialManager.SavePassword(Password);
        IsConnecting = false;
        IsConnected = true;
        ShowStatus($"Room {room} — Connecté !", Brushes.LimeGreen);
        ClearStatusAfterDelay();
    }

    private void OnClientError(string code, string message)
    {
        switch (code)
        {
            case "bad_pass":
                PasswordError = message;
                IsPasswordErrorVisible = true;
                Password = "";
                CredentialManager.ClearPassword();
                ResetAfterConnectionError();
                break;
            case "banned":
                ServerError = message;
                IsServerErrorVisible = true;
                ResetAfterConnectionError();
                break;
            case "no_live":
                RoomError = message;
                IsRoomErrorVisible = true;
                ResetAfterConnectionError();
                break;
            case "module_disabled":
                ShowStatus(message, Brushes.Orange);
                ClearStatusAfterDelay();
                break;
            case "empty_text":
                ShowStatus(message, Brushes.Orange);
                ClearStatusAfterDelay();
                break;
            default:
                ShowStatus(message, Brushes.Red);
                break;
        }
    }

    private async void ResetAfterConnectionError()
    {
        var client = _client;
        _client = null;

        if (client != null)
        {
            client.AutoReconnect = false;
            try { await client.DisconnectAsync(); } catch { }
            client.Dispose();
        }

        IsConnecting = false;
        IsConnected = false;
        IsConnexionExpanded = true;
    }

    private void OnClientLog(string message)
    {
        ShowStatus(message, Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    private void OnModulesReceived(Dictionary<string, bool> modules)
    {
        if (modules.TryGetValue("spotify", out var spotify))
            IsSpotifyEnabled = spotify;
        if (modules.TryGetValue("tts", out var tts))
            IsTtsEnabled = tts;
        if (modules.TryGetValue("flash", out var flash))
            IsFlashEnabled = flash;
    }

    private void OnGeoReceived(GeoPayload geo)
    {
        GeoIp = geo.Ip;
        GeoCountry = geo.Country;
        GeoCountryCode = geo.CountryCode;
        GeoRegion = geo.RegionName;
        GeoCity = geo.City;
        GeoTimezone = geo.Timezone;
        GeoIsp = geo.Isp;
        GeoAs = geo.As;
        GeoCoords = geo.HasCoords ? $"{geo.Lat}, {geo.Lon}" : "";
        GeoGoogleMapsUrl = geo.HasCoords ? geo.GoogleMapsUrl : "";
        IsGeoVisible = true;
        OpenMapsCommand.NotifyCanExecuteChanged();
    }

    private void ExecuteOpenMaps()
    {
        if (!string.IsNullOrEmpty(GeoGoogleMapsUrl))
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(GeoGoogleMapsUrl) { UseShellExecute = true });
    }

    private async Task ExecuteToggleGeoOverlay()
    {
        if (!IsConnected || _client == null) return;
        IsGeoOverlayOn = !IsGeoOverlayOn;
        GeoOverlayButtonContent = IsGeoOverlayOn ? "Masquer à l'écran" : "Afficher à l'écran";
        await _client.SendGeoOverlayAsync(IsGeoOverlayOn);
        ShowStatus(IsGeoOverlayOn ? "Overlay géo affiché sur le stream" : "Overlay géo masqué", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    // ── Commandes ─────────────────────────────────────────────────────────

    private async Task ExecuteSkipAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendSkipAsync();
        ShowStatus("Skip envoyé", Brushes.LimeGreen);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteEscAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendEscAsync();
        ShowStatus("Esc envoyé", Brushes.Orange);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteStartAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendStartAsync();
        ShowStatus("Start envoyé", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteApplyCountryAsync()
    {
        if (!IsConnected || _client == null || SelectedCountry == null) return;
        await _client.SendCountryAsync(SelectedCountry.Code);
        ShowStatus($"Pays envoyé : {SelectedCountry.Name}", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    // ── Flash ─────────────────────────────────────────────────────────────

    private async Task ExecuteFlashClickAsync()
    {
        await _client!.SendFlashAsync();
        ShowStatus("Flash envoyé", Brushes.White);
        ClearStatusAfterDelay();
    }

    public void FlashMouseDown()
    {
        if (!IsConnected || _client == null) return;

        FlashIsHolding = false;
        _flashHoldTimer?.Stop();
        _flashHoldTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(200) };
        _flashHoldTimer.Tick += async (_, _) =>
        {
            _flashHoldTimer.Stop();
            FlashIsHolding = true;
            await _client.SendFlashStartAsync();
            ShowStatus("Flash maintenu...", Brushes.White);
        };
        _flashHoldTimer.Start();
    }

    public async void FlashMouseUp()
    {
        if (!IsConnected || _client == null) return;

        _flashHoldTimer?.Stop();

        if (FlashIsHolding)
        {
            await _client.SendFlashEndAsync();
            ShowStatus("Flash relâché", Brushes.LimeGreen);
            ClearStatusAfterDelay();
        }
        else
        {
            await _client.SendFlashAsync();
            ShowStatus("Flash envoyé", Brushes.White);
            ClearStatusAfterDelay();
        }

        FlashIsHolding = false;
    }

    // ── Spotify ───────────────────────────────────────────────────────────

    private async Task ExecuteSpotifySearchAsync()
    {
        if (!IsConnected || _client == null) return;
        var query = SpotifySearchQuery.Trim();
        if (string.IsNullOrEmpty(query)) return;

        IsSpotifySearching = true;
        await _client.SendSpotifySearchAsync(query);
        IsSpotifySearching = false;
    }

    private void OnSpotifyResults(List<SpotifyTrack> tracks)
    {
        SpotifyResults.Clear();
        foreach (var track in tracks)
            SpotifyResults.Add(track);

        SelectedSpotifyTrack = null;
        HasSpotifyResults = tracks.Count > 0;

        if (tracks.Count == 0)
            ShowStatus("Aucun résultat", Brushes.Orange);
        else
            ShowStatus($"{tracks.Count} résultat(s) trouvé(s)", Brushes.DodgerBlue);

        ClearStatusAfterDelay();
    }

    private async Task ExecuteSpotifyPlaySelectedAsync()
    {
        if (!IsConnected || _client == null || SelectedSpotifyTrack == null) return;
        await _client.SendSpotifyPlayAsync(SelectedSpotifyTrack.Uri, SelectedSpotifyTrack.Link, SelectedSpotifyTrack.DisplayName);
        ShowStatus($"Joue : {SelectedSpotifyTrack.DisplayName}", Brushes.LimeGreen);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteSpotifyPlayPauseAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendSpotifyPlayPauseAsync();
        ShowStatus("Play / Pause", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteSpotifyNextAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendSpotifyNextAsync();
        ShowStatus("Suivant", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    private async Task ExecuteSpotifyPrevAsync()
    {
        if (!IsConnected || _client == null) return;
        await _client.SendSpotifyPrevAsync();
        ShowStatus("Précédent", Brushes.DodgerBlue);
        ClearStatusAfterDelay();
    }

    // ── TTS ────────────────────────────────────────────────────────────────

    private async Task ExecuteSendTtsAsync()
    {
        if (!IsConnected || _client == null || !IsTtsEnabled) return;
        var text = TtsText.Trim();
        if (string.IsNullOrEmpty(text)) return;

        await _client.SendTtsAsync(text);
        TtsText = "";
        ShowStatus("TTS envoyé", Brushes.LimeGreen);
        ClearStatusAfterDelay();
    }

    // ── Update ────────────────────────────────────────────────────────────

    private async Task ExecuteCheckUpdateAsync()
    {
        ShowStatus("Vérification de la mise à jour...", Brushes.DodgerBlue);
        var window = App.Current.MainWindow;
        if (window != null)
            await UpdateChecker.CheckAndPromptAsync(window);
        IsStatusVisible = false;
    }

    // ── Helpers ───────────────────────────────────────────────────────────

    private void ShowStatus(string text, Brush brush)
    {
        StatusText = text;
        StatusBrush = brush;
        IsStatusVisible = true;
    }

    private void ClearStatusAfterDelay()
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(4) };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            IsStatusVisible = false;
        };
        timer.Start();
    }

    private void ClearErrors()
    {
        IsServerErrorVisible = false;
        IsRoomErrorVisible = false;
        IsPasswordErrorVisible = false;
    }

    public async Task OnClosingAsync()
    {
        if (IsConnected && _client != null)
            await _client.SendFlashEndAsync();

        if (!string.IsNullOrEmpty(Password))
            CredentialManager.SavePassword(Password);

        if (_client != null)
        {
            _client.AutoReconnect = false;
            _client.Dispose();
        }
    }
}

// ── Models ───────────────────────────────────────────────────────────────

public record CountryItem(string Name, string Code);
