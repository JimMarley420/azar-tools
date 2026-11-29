using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net.WebSockets;
using System.Text.Json;

namespace azarSkip.UI.Core;

public sealed record SessionMember(string Id, string Role, bool Connected, string[] Capabilities);
public sealed record SessionSnapshot(string Id, bool Paused, SessionMember[] Members, bool SpotifyReady = false);
public sealed record GuestState(string Status, SessionSnapshot? Session = null, string? MemberId = null, string? Error = null)
{
    public bool HasCapability(string action) =>
        Session?.Members.Any(m => m.Id == MemberId && m.Role == "guest" && m.Capabilities.Contains(action)) == true;

    public bool CanCommand(string action) =>
        Status == "active" && Session is { Paused: false } session &&
        (action != "spotify_request" || session.SpotifyReady) &&
        session.Members.Any(m => m.Role == "host" && m.Connected) &&
        session.Members.Any(m => m.Id == MemberId && m.Role == "guest" && m.Connected && m.Capabilities.Contains(action));
}

public sealed class SessionProtocolException(string code) : Exception(code);

public sealed class GuestSessionClient
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly Uri _endpoint;
    private readonly object _gate = new();
    private Connection? _active;
    private GuestState _state = new("idle");
    private int _running;

    public GuestSessionClient(string endpoint)
    {
        if (!Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) ||
            uri.AbsolutePath != "/v2" || uri.UserInfo.Length != 0 ||
            uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
            !(uri.Scheme == "wss" || (uri.Scheme == "ws" && uri.IsLoopback)))
            throw new SessionProtocolException("invalid_endpoint");
        _endpoint = uri;
    }

    public GuestState State { get { lock (_gate) return _state; } }
    public event Action<GuestState>? StateChanged;

    private void Publish(GuestState state)
    {
        lock (_gate)
        {
            _state = state;
            StateChanged?.Invoke(state);
        }
    }

    public async Task RunAsync(string invitation, CancellationToken cancellation)
    {
        if (Interlocked.Exchange(ref _running, 1) != 0)
            throw new InvalidOperationException("Session already running.");
        string? resumeToken = null;
        string? memberId = null;
        long retryStart = 0;
        int attempt = 0;
        string? failure = null;
        try
        {
            Publish(new("connecting"));
            while (!cancellation.IsCancellationRequested)
            {
                using var connection = new Connection(cancellation, UpdateSnapshot);
                try
                {
                    await connection.OpenAsync(_endpoint).ConfigureAwait(false);
                    var response = await connection.RequestAsync(resumeToken is null ? "join" : "resume",
                        new { token = resumeToken ?? invitation }).ConfigureAwait(false);
                    if (resumeToken is null)
                    {
                        resumeToken = response.GetProperty("resumeToken").GetString();
                        if (resumeToken is not { Length: 64 } || !resumeToken.All(Uri.IsHexDigit))
                            throw new SessionProtocolException("invalid_response");
                        invitation = string.Empty;
                    }
                    memberId = response.GetProperty("memberId").GetString();
                    var session = ReadSnapshot(response);
                    if (memberId is null || !session.Members.Any(m => m.Id == memberId && m.Role == "guest" && m.Connected))
                        throw new SessionProtocolException("invalid_response");
                    lock (_gate)
                    {
                        _active = connection;
                        Publish(new("active", connection.LatestSnapshot ?? session, memberId));
                    }
                    retryStart = 0;
                    attempt = 0;
                    await connection.Completion.ConfigureAwait(false);
                    if (connection.TerminalError is { } terminal)
                    {
                        failure = terminal;
                        break;
                    }
                }
                catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { break; }
                catch (Exception ex) when (ex is SessionProtocolException or WebSocketException or IOException or OperationCanceledException or JsonException or InvalidOperationException or KeyNotFoundException)
                {
                    if (cancellation.IsCancellationRequested) break;
                    if (resumeToken is null || ex is SessionProtocolException { Message: "invalid_response" })
                    {
                        failure = ex is SessionProtocolException protocol ? protocol.Message : "connection_failed";
                        break;
                    }
                    if (connection.TerminalError is { } terminal)
                    {
                        failure = terminal;
                        break;
                    }
                }
                finally
                {
                    lock (_gate)
                    {
                        if (_active == connection) _active = null;
                    }
                    connection.Abort();
                    await connection.Completion.ConfigureAwait(false);
                }
                if (cancellation.IsCancellationRequested) break;
                if (resumeToken is null) { failure = "disconnected"; break; }
                if (retryStart == 0) retryStart = Stopwatch.GetTimestamp();
                var remaining = TimeSpan.FromSeconds(55) - Stopwatch.GetElapsedTime(retryStart);
                if (remaining <= TimeSpan.Zero) { failure = "resume_expired"; break; }
                Publish(new("reconnecting", State.Session, memberId));
                var delay = TimeSpan.FromMilliseconds(500 + Random.Shared.NextDouble() *
                    Math.Min(8000, 500 * Math.Pow(2, Math.Min(attempt++, 4))));
                await Task.Delay(delay < remaining ? delay : remaining, cancellation).ConfigureAwait(false);
                if (Stopwatch.GetElapsedTime(retryStart) >= TimeSpan.FromSeconds(55))
                {
                    failure = "resume_expired";
                    break;
                }
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        finally
        {
            resumeToken = null;
            lock (_gate)
            {
                _active = null;
                Publish(new("idle", Error: failure));
            }
            Volatile.Write(ref _running, 0);
        }
    }

    private void UpdateSnapshot(Connection source, SessionSnapshot session)
    {
        lock (_gate)
        {
            if (_active == source && _state.Session?.Id == session.Id)
                Publish(_state with { Session = session });
        }
    }

    public Task CommandAsync(string action) => SendCommandAsync(action, new { action });

    public Task ChangeCountryAsync(string country)
    {
        if (country is not ("DEFAULT" or "GLOBAL" or "LOCAL" or "BR" or "TR" or "DE" or "TH" or "IT" or "PH" or "ES" or "FR" or "AL" or "DZ" or "CO" or "MA" or "IN" or "SA" or "MX" or "RO" or "AR" or "XK" or "KR" or "TN" or "ID" or "DO" or "MK" or "CL" or "PE" or "EC" or "VN" or "CR"))
            throw new SessionProtocolException("invalid_country");
        return SendCommandAsync("country", new { action = "country", country });
    }

    public Task SendMessageAsync(string text)
    {
        if (text.Length > 240 || string.IsNullOrWhiteSpace(text) || text.Any(char.IsControl))
            throw new SessionProtocolException("invalid_text");
        return SendCommandAsync("message", new { action = "message", text = text.Trim() });
    }

    public Task RequestSpotifyAsync(string operation)
    {
        if (operation is not ("play" or "pause" or "next" or "previous"))
            throw new SessionProtocolException("spotify_action");
        return SendCommandAsync("spotify_request", new { action = "spotify_request", operation });
    }

    public Task RequestSpotifyTrackAsync(string query)
    {
        if (query.Length > 120 || string.IsNullOrWhiteSpace(query) || query.Any(char.IsControl))
            throw new SessionProtocolException("spotify_query");
        return SendCommandAsync("spotify_request", new { action = "spotify_request", operation = "track", query = query.Trim() });
    }

    private async Task SendCommandAsync(string action, object payload)
    {
        Connection connection;
        lock (_gate)
        {
            if (!_state.CanCommand(action) || _active is null)
                throw new SessionProtocolException("forbidden");
            connection = _active;
        }
        await connection.RequestAsync("command", payload).ConfigureAwait(false);
    }

    public async Task LeaveAsync()
    {
        Connection? connection;
        lock (_gate) connection = _active;
        if (connection is not null)
            await connection.RequestAsync("leave", null).ConfigureAwait(false);
    }

    private static SessionSnapshot ReadSnapshot(JsonElement message)
    {
        var snapshot = message.GetProperty("session").Deserialize<SessionSnapshot>(Json);
        if (snapshot is null || string.IsNullOrEmpty(snapshot.Id) || snapshot.Members is null ||
            snapshot.Members.Length > 9 ||
            snapshot.Members.Any(m => m is null || string.IsNullOrEmpty(m.Id) || m.Capabilities is null ||
                m.Role is not ("guest" or "host")) ||
            snapshot.Members.Count(m => m.Role == "host") != 1)
            throw new SessionProtocolException("invalid_response");
        return snapshot;
    }

    private sealed class Connection : IDisposable
    {
        private readonly ClientWebSocket _socket = new();
        private readonly CancellationTokenSource _lifetime;
        private readonly CancellationToken _token;
        private readonly SemaphoreSlim _send = new(1, 1);
        private readonly ConcurrentDictionary<string, TaskCompletionSource<JsonElement>> _pending = new();
        private readonly Action<Connection, SessionSnapshot> _update;
        private SessionSnapshot? _latestSnapshot;
        public SessionSnapshot? LatestSnapshot => Volatile.Read(ref _latestSnapshot);
        public string? TerminalError { get; private set; }
        public Task Completion { get; private set; } = Task.CompletedTask;

        public Connection(CancellationToken cancellation, Action<Connection, SessionSnapshot> update)
        {
            _lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            _token = _lifetime.Token;
            _update = update;
        }

        public async Task OpenAsync(Uri endpoint)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_token);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            await _socket.ConnectAsync(endpoint, timeout.Token).ConfigureAwait(false);
            Completion = ReceiveAsync();
        }

        public async Task<JsonElement> RequestAsync(string type, object? payload)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_token);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            var id = Guid.NewGuid().ToString("N");
            var message = new Dictionary<string, object?> { ["type"] = type, ["id"] = id };
            if (payload is not null)
                foreach (var field in JsonSerializer.SerializeToElement(payload, Json).EnumerateObject())
                    message.Add(field.Name, field.Value.Clone());
            var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pending[id] = completion;
            try
            {
                await _send.WaitAsync(timeout.Token).ConfigureAwait(false);
                try
                {
                    await _socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(message, Json).AsMemory(),
                        WebSocketMessageType.Text, true, timeout.Token).ConfigureAwait(false);
                }
                finally { _send.Release(); }
                var result = await completion.Task.WaitAsync(timeout.Token).ConfigureAwait(false);
                if (result.GetProperty("type").GetString() == "error")
                    throw new SessionProtocolException(result.GetProperty("code").GetString() ?? "invalid_response");
                return result;
            }
            catch (OperationCanceledException)
            {
                Abort();
                throw new SessionProtocolException("request_interrupted");
            }
            finally { _pending.TryRemove(id, out _); }
        }

        private async Task ReceiveAsync()
        {
            var buffer = new byte[4096];
            try
            {
                while (!_token.IsCancellationRequested)
                {
                    using var frame = new MemoryStream();
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await _socket.ReceiveAsync(new ArraySegment<byte>(buffer), _token).ConfigureAwait(false);
                        if (result.MessageType == WebSocketMessageType.Close) return;
                        if (result.MessageType != WebSocketMessageType.Text || frame.Length + result.Count > 16384)
                            throw new SessionProtocolException("invalid_message");
                        frame.Write(buffer, 0, result.Count);
                    } while (!result.EndOfMessage);
                    using var document = JsonDocument.Parse(frame.ToArray());
                    var message = document.RootElement;
                    var type = message.GetProperty("type").GetString();
                    if (message.TryGetProperty("id", out var id))
                    {
                        if (type is not ("result" or "error")) throw new SessionProtocolException("invalid_message");
                        if (_pending.TryGetValue(id.GetString() ?? "", out var pending))
                            pending.TrySetResult(message.Clone());
                    }
                    else if (type == "session")
                    {
                        var snapshot = ReadSnapshot(message);
                        Volatile.Write(ref _latestSnapshot, snapshot);
                        _update(this, snapshot);
                    }
                    else if (type is "revoked" or "session_closed")
                    {
                        TerminalError = type;
                        return;
                    }
                }
            }
            catch (Exception ex) when (ex is WebSocketException or IOException or OperationCanceledException or JsonException or SessionProtocolException or InvalidOperationException or KeyNotFoundException)
            {
                if (ex is JsonException or SessionProtocolException or InvalidOperationException or KeyNotFoundException)
                    TerminalError = "invalid_message";
            }
            finally { Abort(); }
        }

        public void Abort()
        {
            if (!_token.IsCancellationRequested) _lifetime.Cancel();
            _socket.Abort();
        }

        public void Dispose()
        {
            Abort();
            _socket.Dispose();
            _lifetime.Dispose();
        }
    }
}
