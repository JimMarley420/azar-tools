using System.IO;
using System.Net.WebSockets;
using System.Text;

namespace azarSkip.UI.Core;

public sealed class WebSocketClient : IDisposable
{
    private ClientWebSocket? _ws;
    private CancellationTokenSource? _cts;
    private readonly string _url;
    private bool _disposed;

    // Backoff
    private int _reconnectDelay = 1000;
    private const int MaxReconnectDelay = 30000;
    private bool _intentionalClose;

    public event Action? Connected;
    public event Action<string>? Disconnected;
    public event Action<string>? MessageReceived;
    public event Action<string>? ErrorOccurred;

    public bool IsConnected => _ws?.State == WebSocketState.Open;
    public bool AutoReconnect { get; set; } = true;

    public WebSocketClient(string url)
    {
        _url = url;
    }

    public async Task ConnectAsync()
    {
        if (_ws?.State == WebSocketState.Open) return;

        _intentionalClose = false;
        _cts = new CancellationTokenSource();
        _ws = new ClientWebSocket();

        _ws.Options.RemoteCertificateValidationCallback = (_, _, _, errors) =>
        {
            if (_url.Contains("localhost") || _url.Contains("127.0.0.1"))
                return true;
            return errors == System.Net.Security.SslPolicyErrors.None;
        };

        try
        {
            await _ws.ConnectAsync(new Uri(_url), _cts.Token);
            _reconnectDelay = 1000;
            Connected?.Invoke();
            _ = ReceiveLoop();
        }
        catch (Exception ex)
        {
            ErrorOccurred?.Invoke($"Erreur de connexion : {ex.Message}");
            await ScheduleReconnect();
        }
    }

    private async Task ReceiveLoop()
    {
        var buffer = new byte[4096];

        try
        {
            while (_ws?.State == WebSocketState.Open && !_cts?.Token.IsCancellationRequested == true)
            {
                var result = await _ws.ReceiveAsync(new ArraySegment<byte>(buffer), _cts?.Token ?? CancellationToken.None);

                if (result.MessageType == WebSocketMessageType.Close)
                {
                    Disconnected?.Invoke("Déconnecté par le serveur");
                    break;
                }

                if (result.MessageType == WebSocketMessageType.Text)
                {
                    var message = Encoding.UTF8.GetString(buffer, 0, result.Count);
                    if (!result.EndOfMessage)
                    {
                        using var ms = new MemoryStream(buffer, 0, result.Count);
                        while (!result.EndOfMessage)
                        {
                            result = await _ws.ReceiveAsync(new ArraySegment<byte>(buffer), _cts?.Token ?? CancellationToken.None);
                            if (result.MessageType == WebSocketMessageType.Close) break;
                            ms.Write(buffer, 0, result.Count);
                        }
                        message = Encoding.UTF8.GetString(ms.ToArray());
                    }
                    MessageReceived?.Invoke(message);
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException)
        {
            if (!_intentionalClose)
                Disconnected?.Invoke("Connexion perdue");
        }
        catch (Exception ex)
        {
            ErrorOccurred?.Invoke($"Erreur réseau : {ex.Message}");
        }

        if (!_intentionalClose && AutoReconnect)
            await ScheduleReconnect();
    }

    private async Task ScheduleReconnect()
    {
        if (_intentionalClose || _disposed || !AutoReconnect) return;

        ErrorOccurred?.Invoke($"Reconnexion dans {_reconnectDelay / 1000}s...");
        await Task.Delay(_reconnectDelay);
        _reconnectDelay = Math.Min(_reconnectDelay * 2, MaxReconnectDelay);

        if (!_disposed && !_intentionalClose && AutoReconnect)
            await ConnectAsync();
    }

    public async Task SendAsync(string message)
    {
        if (_ws?.State != WebSocketState.Open)
        {
            ErrorOccurred?.Invoke("Non connecté");
            return;
        }

        var bytes = Encoding.UTF8.GetBytes(message);
        await _ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, _cts?.Token ?? CancellationToken.None);
    }

    public async Task DisconnectAsync()
    {
        _intentionalClose = true;
        _cts?.Cancel();

        if (_ws?.State == WebSocketState.Open)
        {
            try
            {
                await _ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Fermeture volontaire", CancellationToken.None);
            }
            catch { }
        }

        _ws?.Dispose();
        _ws = null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _intentionalClose = true;
        _cts?.Cancel();
        _cts?.Dispose();
        _ws?.Dispose();
    }
}
