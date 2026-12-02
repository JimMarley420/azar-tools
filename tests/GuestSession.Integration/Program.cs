using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using azarSkip.UI.Core;

static void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

static async Task<GuestState> WaitState(GuestSessionClient client, Func<GuestState, bool> predicate)
{
    var completion = new TaskCompletionSource<GuestState>(TaskCreationOptions.RunContinuationsAsynchronously);
    void Observe(GuestState state) { if (predicate(state)) completion.TrySetResult(state); }
    client.StateChanged += Observe;
    try
    {
        Observe(client.State);
        return await completion.Task.WaitAsync(TimeSpan.FromSeconds(10));
    }
    finally { client.StateChanged -= Observe; }
}

static async Task ExpectCode(Func<Task> operation, string code)
{
    try { await operation(); }
    catch (SessionProtocolException ex) when (ex.Message == code) { return; }
    throw new Exception("Expected protocol error: " + code);
}

if (args.Length == 2 && args[0] == "--inspect-distribution")
{
    DistributionInspection.Run(args[1]);
    return;
}

if (args.Length == 3 && args[0] == "--inspect-payload")
{
    DistributionInspection.CheckPayload(args[1], args[2], Environment.GetEnvironmentVariable("V2UpdatePublicKey") ?? "");
    return;
}

await UpdateVerificationTests.RunAsync();

foreach (var endpoint in new[] { "ws://example.com/v2", "wss://user:pass@example.com/v2", "wss://example.com/v2?token=x", "wss://example.com/v2#x", "wss://example.com/legacy" })
{
    try { _ = new GuestSessionClient(endpoint); }
    catch (SessionProtocolException ex) when (ex.Message == "invalid_endpoint") { continue; }
    throw new Exception("Accepted unsafe endpoint");
}
Console.WriteLine("PASS: endpoint validation");

var preferencesDirectory = Path.Combine(Path.GetTempPath(), "azar-preferences-" + Guid.NewGuid().ToString("N"));
var preferencesPath = Path.Combine(preferencesDirectory, "preferences.json");
try
{
    var defaults = SessionPreferences.Load(preferencesPath, out var loadedDefaults);
    Check(loadedDefaults && !defaults.AlwaysOnTop && defaults.Language == "fr" && defaults.Theme == "dark" && !defaults.IncludeTestReleases, "Wrong first-run defaults");
    var selected = new SessionPreferences(true, "en", "light", IncludeTestReleases: true);
    Check(selected.TrySave(preferencesPath), "Preference write failed");
    Check(SessionPreferences.Load(preferencesPath, out var loadedSaved) == selected && loadedSaved, "Preferences did not survive reload");
    using (var stored = JsonDocument.Parse(File.ReadAllText(preferencesPath)))
    {
        var names = stored.RootElement.EnumerateObject().Select(p => p.Name).OrderBy(n => n).ToArray();
        Check(names.SequenceEqual(new[] { "AlwaysOnTop", "IncludeTestReleases", "Language", "RemindAfter", "RemindedUpdate", "SkippedUpdate", "Theme" }), "Unexpected persisted fields");
    }
    var now = DateTimeOffset.Parse("2026-01-01T12:00:00Z");
    var dismissed = selected with { SkippedUpdate = "2.4.0", RemindedUpdate = "2.5.0", RemindAfter = now.AddHours(24) };
    Check(dismissed.TrySave(preferencesPath), "Update preferences could not be saved");
    var restored = SessionPreferences.Load(preferencesPath, out var loadedDismissals);
    Check(loadedDismissals && restored.SuppressesUpdate("2.4.0", "optional", now), "Skipped version was not remembered");
    Check(restored.SuppressesUpdate("2.5.0", "recommended", now.AddHours(23)), "Reminder fired too early");
    Check(!restored.SuppressesUpdate("2.5.0", "recommended", now.AddHours(24)), "Expired reminder still suppresses update");
    Check(!restored.SuppressesUpdate("2.6.0", "optional", now) &&
          !restored.SuppressesUpdate("2.6.0", "recommended", now) &&
          !restored.SuppressesUpdate("2.5.0", "required", now), "Dismissal affected a new or required update");
    Check(restored.IncludeTestReleases, "Saving update reminders lost the test-release preference");
    var disabled = restored with { IncludeTestReleases = false };
    Check(disabled.TrySave(preferencesPath), "Test-release opt-out could not be saved");
    Check(SessionPreferences.Load(preferencesPath, out var loadedDisabled) == disabled && loadedDisabled,
        "Test-release opt-out did not survive reload");
    var unpinned = selected with { AlwaysOnTop = false, IncludeTestReleases = false };
    Check(unpinned.TrySave(preferencesPath), "Second preference write failed");
    Check(SessionPreferences.Load(preferencesPath, out var loadedUnpinned) == unpinned && loadedUnpinned, "Updated preferences not persisted");
    Check(Directory.GetFiles(preferencesDirectory).Length == 1, "Temporary files remain");
    File.WriteAllText(preferencesPath, """{"AlwaysOnTop":true,"GuideDismissed":true}""");
    var migrated = SessionPreferences.Load(preferencesPath, out var loadedOld);
    Check(loadedOld && migrated.AlwaysOnTop && migrated.Language == "fr" && migrated.Theme == "dark" && !migrated.IncludeTestReleases, "Old preferences lost");
    Check(migrated.TrySave(preferencesPath), "Legacy preferences could not be saved");
    using (var migratedJson = JsonDocument.Parse(File.ReadAllText(preferencesPath)))
        Check(!migratedJson.RootElement.TryGetProperty("GuideDismissed", out _), "Obsolete preference persisted");
    File.WriteAllText(preferencesPath, """{"Language":"invalid","Theme":"invalid"}""");
    var fallback = SessionPreferences.Load(preferencesPath, out var loadedFallback);
    Check(loadedFallback && fallback.Language == "fr" && fallback.Theme == "dark", "Invalid appearance preferences did not fall back");
    File.WriteAllText(preferencesPath, "{broken");
    Check(SessionPreferences.Load(preferencesPath, out var loadedCorrupt) == defaults && !loadedCorrupt, "Corrupt preferences not handled");
    Check(!selected.TrySave(preferencesDirectory), "Invalid destination reported success");
}
finally
{
    if (Directory.Exists(preferencesDirectory)) Directory.Delete(preferencesDirectory, recursive: true);
}
Console.WriteLine("PASS: local preferences defaults, reload, schema and failure handling");

var owner = new SessionMember("host", "host", true, []);
var member = new SessionMember("guest", "guest", true, []);
var room = new SessionSnapshot("session", false, [owner, member]);
var idleView = SessionPresentation.From(new("idle"));
Check(idleView.ShowJoin && !idleView.ShowControls && !idleView.ShowWaiting, "Idle view exposes session controls");
var connectingView = SessionPresentation.From(new("connecting"));
Check(connectingView.ShowWaiting && !connectingView.ShowJoin && !connectingView.ShowControls, "Connecting view exposes join or controls");
var activeState = new GuestState("active", room, member.Id);
var waitingForPermissions = SessionPresentation.From(activeState);
Check(waitingForPermissions.ShowControls && waitingForPermissions.Status == "Session active" &&
    waitingForPermissions.Permission.Contains("En attente"), "Missing permission state");
Check(!activeState.CanCommand("next"), "Unauthorized next action");
var grantedRoom = room with { Members = [owner, member with { Capabilities = ["next"] }] };
var grantedState = activeState with { Session = grantedRoom };
Check(SessionPresentation.From(grantedState).Permission == "1 commande autorisée.", "Grant count wrong");
Check(grantedState.CanCommand("next") && !grantedState.CanCommand("start"), "Wrong command availability");
var pausedState = grantedState with { Session = grantedRoom with { Paused = true } };
Check(SessionPresentation.From(pausedState).Status == "Contrôle suspendu" && !pausedState.CanCommand("next"), "Paused state mismatch");
var offlineState = grantedState with { Session = grantedRoom with { Members = [owner with { Connected = false }, grantedRoom.Members[1]] } };
Check(SessionPresentation.From(offlineState).Status == "Hôte hors ligne" && !offlineState.CanCommand("next"), "Offline state mismatch");
var reconnectState = grantedState with { Status = "reconnecting" };
Check(SessionPresentation.From(reconnectState).Status == "Reconnexion…" &&
    SessionPresentation.From(reconnectState).ShowControls && !reconnectState.CanCommand("next"), "Reconnecting state exposes active commands");
Check(SessionPresentation.From(grantedState, "en").Status == "Active session" &&
    SessionPresentation.From(grantedState, "en").Permission == "1 command allowed.", "English grant state incorrect");
Check(SessionPresentation.From(pausedState, "en").Status == "Control paused" && !pausedState.CanCommand("next"), "English pause state incorrect");
Check(SessionPresentation.From(reconnectState, "en").Status == "Reconnecting…", "English reconnect state incorrect");
Check(SessionPresentation.From(offlineState, "invalid").Status == "Hôte hors ligne", "Unknown language fallback incorrect");
Console.WriteLine("PASS: session presentation states and command availability");

var start = new ProcessStartInfo("node") { RedirectStandardOutput = true, UseShellExecute = false };
start.ArgumentList.Add(Path.GetFullPath(args[0]));
start.Environment["V2_PORT"] = "0";
using var relay = Process.Start(start) ?? throw new Exception("Unable to start relay");
try
{
    var line = await relay.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(10));
    Check(line?.StartsWith("v2 development relay listening on 127.0.0.1:") == true, "Relay failed to start");
    var port = int.Parse(line![(line.LastIndexOf(':') + 1)..]);
    var direct = $"ws://127.0.0.1:{port}/v2";
    using var host = new Wire();
    await host.Open(direct);
    await host.Request("create");
    var invitation = (await host.Request("invite")).GetProperty("token").GetString()!;

    await using var proxy = new RelayProxy(port);
    var guest = new GuestSessionClient($"ws://127.0.0.1:{proxy.Port}/v2");
    using var lifetime = new CancellationTokenSource(TimeSpan.FromSeconds(45));
    var run = guest.RunAsync(invitation, lifetime.Token);
    try
    {
        var active = await WaitState(guest, s => s.Status == "active");
        var memberId = active.MemberId!;
        Check(!active.CanCommand("next"), "Guest had default permission");
        await ExpectCode(() => guest.CommandAsync("next"), "forbidden");
        await host.Request("permissions", new { memberId, capabilities = new[] { "next" } });
        await WaitState(guest, s => s.CanCommand("next"));
        Check(!guest.State.CanCommand("start"), "Unrelated permission granted");
        await guest.CommandAsync("next");
        var command = await host.Next(m => m.GetProperty("type").GetString() == "command");
        Check(command.GetProperty("memberId").GetString() == memberId && command.GetProperty("action").GetString() == "next", "Wrong command");
        await host.Request("pause", new { paused = true });
        await WaitState(guest, s => s.Session?.Paused == true);
        await ExpectCode(() => guest.CommandAsync("next"), "forbidden");
        await host.Request("pause", new { paused = false });
        await WaitState(guest, s => s.CanCommand("next"));
        Console.WriteLine("PASS: join, permissions, command, pause");
        await ExpectCode(() => guest.ChangeCountryAsync("FR"), "forbidden");
        await host.Request("permissions", new { memberId, capabilities = new[] { "country" } });
        await WaitState(guest, s => s.CanCommand("country"));
        await ExpectCode(() => guest.ChangeCountryAsync("ZZ"), "invalid_country");
        await guest.ChangeCountryAsync("FR");
        var countryCommand = await host.Next(m => m.GetProperty("type").GetString() == "command");
        Check(countryCommand.GetProperty("action").GetString() == "country" &&
            countryCommand.GetProperty("country").GetString() == "FR" &&
            countryCommand.GetProperty("memberId").GetString() == memberId, "Country selection was not relayed");
        await host.Request("permissions", new { memberId, capabilities = new[] { "next" } });
        await WaitState(guest, s => s.CanCommand("next") && !s.CanCommand("country"));

        var reconnecting = WaitState(guest, s => s.Status == "reconnecting");
        proxy.Drop();
        await reconnecting;
        var resumed = await WaitState(guest, s => s.Status == "active");
        Check(resumed.MemberId == memberId && resumed.Session?.Id == active.Session?.Id, "Membership changed after resume");
        Check(resumed.CanCommand("next"), "Permission lost after resume");
        await host.Request("snapshot");
        Check(host.UnexpectedCommands == 0, "A command was replayed");
        await guest.CommandAsync("next");
        await host.Next(m => m.GetProperty("type").GetString() == "command");
        Console.WriteLine("PASS: automatic resume without command replay");

        await ExpectCode(() => guest.SendMessageAsync("private"), "forbidden");
        await host.Request("permissions", new { memberId, capabilities = new[] { "message" } });
        await WaitState(guest, s => s.CanCommand("message"));
        Check(guest.State.HasCapability("message") && !guest.State.CanCommand("next"), "Message grant incorrectly enables other controls");
        await ExpectCode(() => guest.SendMessageAsync(" "), "invalid_text");
        await guest.SendMessageAsync("private");
        var privateMessage = await host.Next(m => m.GetProperty("type").GetString() == "command");
        Check(privateMessage.GetProperty("action").GetString() == "message" &&
            privateMessage.GetProperty("text").GetString() == "private", "Private message not relayed");
        await host.Request("pause", new { paused = true });
        await WaitState(guest, s => s.Session?.Paused == true);
        await ExpectCode(() => guest.SendMessageAsync("paused"), "forbidden");
        Console.WriteLine("PASS: optional private messages");
        await host.Request("pause", new { paused = false });
        await WaitState(guest, s => s.Session?.Paused == false);
        await ExpectCode(() => guest.RequestSpotifyAsync("next"), "forbidden");
        await host.Request("permissions", new { memberId, capabilities = new[] { "spotify_request" } });
        await WaitState(guest, s => s.HasCapability("spotify_request"));
        Check(!guest.State.CanCommand("spotify_request"), "Spotify enabled without host player readiness");
        await host.Request("spotify_ready", new { ready = true });
        await WaitState(guest, s => s.CanCommand("spotify_request"));
        Check(!guest.State.CanCommand("next"), "Spotify grant enabled Azar next");
        await ExpectCode(() => guest.RequestSpotifyAsync("unknown"), "spotify_action");
        await ExpectCode(() => guest.RequestSpotifyTrackAsync(" "), "spotify_query");
        await guest.RequestSpotifyAsync("previous");
        var spotifyRequest = await host.Next(m => m.GetProperty("type").GetString() == "command");
        Check(spotifyRequest.GetProperty("action").GetString() == "spotify_request" &&
            spotifyRequest.GetProperty("operation").GetString() == "previous" &&
            spotifyRequest.GetProperty("memberId").GetString() == memberId, "Wrong Spotify request");
        var requestId = spotifyRequest.GetProperty("requestId").GetString();
        var decision = await host.Request("spotify_decide", new { memberId, requestId, accept = true });
        Check(decision.GetProperty("operation").GetString() == "previous", "Wrong approved Spotify operation");
        await ExpectCode(() => guest.RequestSpotifyAsync("next"), "spotify_request_rate");
        await ExpectCode(() => guest.RequestSpotifyTrackAsync("Another Love"), "spotify_request_rate");
        await host.Request("spotify_ready", new { ready = false });
        await WaitState(guest, s => s.Session?.SpotifyReady == false);
        await ExpectCode(() => guest.RequestSpotifyAsync("pause"), "forbidden");
        await ExpectCode(() => guest.RequestSpotifyTrackAsync("Another Love"), "forbidden");
        Console.WriteLine("PASS: Spotify requests require readiness and permission; host decision is separate");
        await host.Request("revoke", new { memberId });
        await WaitState(guest, s => s.Status == "idle" && s.Error == "revoked");
        await run.WaitAsync(TimeSpan.FromSeconds(10));
        Check(guest.State.Session is null && guest.State.MemberId is null, "Revoked membership remained");
        Console.WriteLine("PASS: revocation clears guest state");

        var rejected = new GuestSessionClient(direct);
        await rejected.RunAsync(invitation, lifetime.Token).WaitAsync(TimeSpan.FromSeconds(10));
        Check(rejected.State.Status == "idle" && rejected.State.Error == "invalid_invite", "Used invitation accepted or wrong error");
        Console.WriteLine("PASS: invitation reuse rejected");

        var secondToken = (await host.Request("invite")).GetProperty("token").GetString()!;
        var second = new GuestSessionClient(direct);
        using var secondLifetime = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var secondRun = second.RunAsync(secondToken, secondLifetime.Token);
        try
        {
            var joined = await WaitState(second, s => s.Status == "active");
            await ExpectCode(() => second.RequestSpotifyTrackAsync("A & B"), "forbidden");
            await host.Request("permissions", new { memberId = joined.MemberId, capabilities = new[] { "spotify_request" } });
            await host.Request("spotify_ready", new { ready = true });
            await WaitState(second, s => s.CanCommand("spotify_request"));
            await second.RequestSpotifyTrackAsync("  A & B  ");
            var track = await host.Next(m => m.GetProperty("type").GetString() == "command");
            Check(track.GetProperty("action").GetString() == "spotify_request" &&
                track.GetProperty("operation").GetString() == "track" &&
                track.GetProperty("query").GetString() == "A & B" &&
                track.GetProperty("memberId").GetString() == joined.MemberId, "Track proposal not relayed");
            await host.Request("spotify_decide", new { memberId = joined.MemberId,
                requestId = track.GetProperty("requestId").GetString(), accept = false });
            await second.LeaveAsync();
            var snap = await host.Request("snapshot");
            Check(!snap.GetProperty("session").GetProperty("members").EnumerateArray()
                .Any(m => m.GetProperty("id").GetString() == joined.MemberId), "Explicit leave did not remove member");
        }
        finally
        {
            secondLifetime.Cancel();
            await secondRun;
        }
        Console.WriteLine("PASS: explicit leave removes membership");
    }
    finally
    {
        lifetime.Cancel();
        await run;
    }
}
finally
{
    if (!relay.HasExited) relay.Kill(entireProcessTree: true);
    await relay.WaitForExitAsync();
}

sealed class Wire : IDisposable
{
    private readonly ClientWebSocket _socket = new();
    public int UnexpectedCommands { get; private set; }

    public Task Open(string url) => _socket.ConnectAsync(new Uri(url), CancellationToken.None)
        .WaitAsync(TimeSpan.FromSeconds(5));

    public async Task<JsonElement> Request(string type, object? payload = null)
    {
        var id = Guid.NewGuid().ToString("N");
        var request = new Dictionary<string, object?> { ["id"] = id, ["type"] = type };
        if (payload is not null)
            foreach (var field in JsonSerializer.SerializeToElement(payload).EnumerateObject())
                request.Add(field.Name, field.Value.Clone());
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await _socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(request).AsMemory(), WebSocketMessageType.Text, true, timeout.Token);
        var response = await Next(m => m.TryGetProperty("id", out var value) && value.GetString() == id);
        if (response.GetProperty("type").GetString() != "result") throw new Exception(response.ToString());
        return response;
    }

    public async Task<JsonElement> Next(Func<JsonElement, bool> predicate)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var buffer = new byte[8192];
        while (true)
        {
            using var frame = new MemoryStream();
            WebSocketReceiveResult result;
            do
            {
                result = await _socket.ReceiveAsync(new ArraySegment<byte>(buffer), timeout.Token);
                if (result.MessageType == WebSocketMessageType.Close) throw new Exception("Host connection closed");
                frame.Write(buffer, 0, result.Count);
            } while (!result.EndOfMessage);
            using var document = JsonDocument.Parse(frame.ToArray());
            var value = document.RootElement;
            if (predicate(value)) return value.Clone();
            if (value.GetProperty("type").GetString() == "command") UnexpectedCommands++;
        }
    }

    public void Dispose() => _socket.Dispose();
}

sealed class RelayProxy : IAsyncDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource _stop = new();
    private readonly object _gate = new();
    private readonly Task _loop;
    private TcpClient? _downstream;
    private TcpClient? _upstream;
    public int Port => ((IPEndPoint)_listener.LocalEndpoint).Port;

    public RelayProxy(int targetPort)
    {
        _listener.Start();
        _loop = Loop(targetPort);
    }

    private async Task Loop(int port)
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                using var down = await _listener.AcceptTcpClientAsync(_stop.Token);
                using var up = new TcpClient();
                lock (_gate) { _downstream = down; _upstream = up; }
                try
                {
                    await up.ConnectAsync(IPAddress.Loopback, port, _stop.Token);
                    var forward = down.GetStream().CopyToAsync(up.GetStream(), _stop.Token);
                    var backward = up.GetStream().CopyToAsync(down.GetStream(), _stop.Token);
                    await Task.WhenAny(forward, backward);
                    down.Dispose();
                    up.Dispose();
                    try { await Task.WhenAll(forward, backward); }
                    catch (Exception ex) when (ex is IOException or SocketException or ObjectDisposedException or OperationCanceledException) { }
                }
                finally { lock (_gate) { _downstream = null; _upstream = null; } }
            }
            catch (Exception ex) when (ex is IOException or SocketException or ObjectDisposedException or OperationCanceledException)
            {
                if (_stop.IsCancellationRequested) return;
            }
        }
    }

    public void Drop()
    {
        lock (_gate)
        {
            _downstream?.Dispose();
            _upstream?.Dispose();
        }
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        _listener.Stop();
        Drop();
        await _loop;
        _stop.Dispose();
    }
}
