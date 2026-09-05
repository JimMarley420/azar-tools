using System.ComponentModel;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Media.Imaging;

namespace azarSkip.UI.Core;

public sealed class SkipClient : IDisposable
{
    private readonly WebSocketClient _ws;
    private string? _pendingRoom;
    private string? _pendingRole;
    private string? _pendingPass;

    public event Action? Connected;
    public event Action<string>? Disconnected;
    public event Action<string, string>? Joined;
    public event Action<string, string>? ErrorOccurred;  // code, message
    public event Action<string>? LogReceived;
    public event Action<List<SpotifyTrack>>? SpotifyResultsReceived;
    public event Action<Dictionary<string, bool>>? ModulesReceived;

    public bool IsConnected => _ws.IsConnected;
    public bool AutoReconnect { get => _ws.AutoReconnect; set => _ws.AutoReconnect = value; }

    public SkipClient(string serverUrl)
    {
        _ws = new WebSocketClient(serverUrl);
        _ws.Connected += OnWsConnected;
        _ws.Disconnected += msg => Disconnected?.Invoke(msg);
        _ws.ErrorOccurred += msg => ErrorOccurred?.Invoke("", msg);
        _ws.MessageReceived += HandleMessage;
    }

    private void OnWsConnected()
    {
        Connected?.Invoke();
        if (_pendingRoom != null && _pendingRole != null)
            _ = JoinRoomAsync(_pendingRoom, _pendingRole, _pendingPass ?? "");
    }

    public Task ConnectAsync() => _ws.ConnectAsync();
    public Task DisconnectAsync() => _ws.DisconnectAsync();

    public async Task JoinRoomAsync(string roomCode, string role, string pass)
    {
        _pendingRoom = roomCode.ToUpperInvariant();
        _pendingRole = role;
        _pendingPass = pass;
        var msg = JsonSerializer.Serialize(new { type = "join", room = _pendingRoom, role = _pendingRole, pass });
        await _ws.SendAsync(msg);
    }

    public async Task SendSkipAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "skip" }));
    }

    public async Task SendEscAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "esc" }));
    }

    public async Task SendStartAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "start" }));
    }

    public async Task SendCountryAsync(string countryCode)
    {
        var code = countryCode.ToUpperInvariant().Trim();
        if (code.Length != 2 && code != "DEFAULT" && code != "GLOBAL" && code != "LOCAL") return;
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "country", country = code }));
    }

    public async Task SendFlashAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "flash" }));
    }

    public async Task SendFlashStartAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "flashStart" }));
    }

    public async Task SendFlashEndAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "flashEnd" }));
    }

    public async Task SendSpotifySearchAsync(string query)
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "spotifySearch", query }));
    }

    public async Task SendSpotifyPlayAsync(string uri, string link, string name)
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "spotify", action = "play", uri, link, name }));
    }

    public async Task SendSpotifyPlayPauseAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "spotify", action = "playpause" }));
    }

    public async Task SendSpotifyNextAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "spotify", action = "next" }));
    }

    public async Task SendSpotifyPrevAsync()
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "spotify", action = "prev" }));
    }

    public async Task SendTtsAsync(string text, string lang = "fr")
    {
        await _ws.SendAsync(JsonSerializer.Serialize(new { type = "tts", text, lang }));
    }

    private void HandleMessage(string raw)
    {
        try
        {
            var doc = JsonDocument.Parse(raw);
            var type = doc.RootElement.GetProperty("type").GetString();

            switch (type)
            {
                case "joined":
                    var room = doc.RootElement.GetProperty("room").GetString() ?? "?";
                    var role = doc.RootElement.GetProperty("role").GetString() ?? "?";
                    Joined?.Invoke(room, role);
                    break;
                case "error":
                    var errorCode = doc.RootElement.TryGetProperty("code", out var codeProp)
                        ? codeProp.GetString() ?? "" : "";
                    var errorMsg = doc.RootElement.GetProperty("message").GetString() ?? "Erreur inconnue";
                    ErrorOccurred?.Invoke(errorCode, errorMsg);
                    break;
                case "log":
                    var logMsg = doc.RootElement.GetProperty("message").GetString() ?? "";
                    LogReceived?.Invoke(logMsg);
                    break;
                case "modules":
                    var modules = new Dictionary<string, bool>();
                    if (doc.RootElement.TryGetProperty("modules", out var modsObj))
                    {
                        foreach (var prop in modsObj.EnumerateObject())
                            modules[prop.Name] = prop.Value.GetBoolean();
                    }
                    ModulesReceived?.Invoke(modules);
                    break;
                case "spotifyResults":
                    var tracks = new List<SpotifyTrack>();
                    if (doc.RootElement.TryGetProperty("tracks", out var tracksArray))
                    {
                        foreach (var t in tracksArray.EnumerateArray())
                        {
                            var artists = new List<string>();
                            if (t.TryGetProperty("artists", out var artistsArray))
                                foreach (var a in artistsArray.EnumerateArray())
                                    artists.Add(a.GetString() ?? "");

                            var imageUrl = "";
                            if (t.TryGetProperty("image", out var img) && img.ValueKind == JsonValueKind.String)
                                imageUrl = img.GetString() ?? "";
                            else if (t.TryGetProperty("images", out var imgs) && imgs.GetArrayLength() > 0)
                            {
                                var first = imgs[0];
                                imageUrl = first.ValueKind == JsonValueKind.String
                                    ? first.GetString() ?? ""
                                    : (first.TryGetProperty("url", out var urlProp) ? urlProp.GetString() ?? "" : "");
                            }

                            var trackId = t.TryGetProperty("id", out var id) ? id.GetString() ?? "" : "";
                            var trackName = t.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "";
                            var trackUri = t.TryGetProperty("uri", out var uri) ? uri.GetString() ?? "" : "";
                            var trackLink = t.TryGetProperty("link", out var link) ? link.GetString() ?? "" : "";

                            tracks.Add(new SpotifyTrack
                            {
                                Id = trackId,
                                Name = trackName,
                                Artists = artists,
                                Uri = trackUri,
                                Link = trackLink,
                                ImageUrl = imageUrl
                            });
                        }
                    }
                    SpotifyResultsReceived?.Invoke(tracks);
                    break;
            }
        }
        catch (JsonException) { }
    }

    public void Dispose()
    {
        _ws.Dispose();
    }
}

public class SpotifyTrack : INotifyPropertyChanged
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(5) };
    private static readonly Dictionary<string, BitmapImage> ImageCache = new();
    private BitmapImage? _albumImage;

    public event PropertyChangedEventHandler? PropertyChanged;

    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public List<string> Artists { get; set; } = new();
    public string Uri { get; set; } = "";
    public string Link { get; set; } = "";
    public string ImageUrl { get; set; } = "";

    public string DisplayName => $"{Name} — {string.Join(", ", Artists)}";
    public string ArtistDisplay => string.Join(", ", Artists);

    public BitmapImage? AlbumImage
    {
        get
        {
            if (_albumImage != null) return _albumImage;

            if (ImageCache.TryGetValue(ImageUrl, out var cached))
            {
                _albumImage = cached;
                return _albumImage;
            }

            if (!string.IsNullOrWhiteSpace(ImageUrl))
            {
                _ = LoadImageAsync(ImageUrl);
                return null;
            }

            if (!string.IsNullOrWhiteSpace(Uri))
            {
                _ = FetchImageFromSpotifyAsync();
                return null;
            }

            return null;
        }
    }

    private async Task FetchImageFromSpotifyAsync()
    {
        try
        {
            var oembedUrl = $"https://open.spotify.com/oembed?url={Uri}";
            var json = await Http.GetStringAsync(oembedUrl);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("thumbnail_url", out var thumb))
            {
                var url = thumb.GetString() ?? "";
                if (!string.IsNullOrEmpty(url))
                {
                    ImageUrl = url;
                    await LoadImageAsync(url);
                }
            }
        }
        catch { }
    }

    private async Task LoadImageAsync(string url)
    {
        try
        {
            var bytes = await Http.GetByteArrayAsync(url);
            var bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.StreamSource = new MemoryStream(bytes);
            bitmap.DecodePixelWidth = 60;
            bitmap.EndInit();
            bitmap.Freeze();

            ImageCache[url] = bitmap;
            _albumImage = bitmap;

            Application.Current?.Dispatcher.BeginInvoke(() =>
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(AlbumImage))));
        }
        catch { }
    }
}
