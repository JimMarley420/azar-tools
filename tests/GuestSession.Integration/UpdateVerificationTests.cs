using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using azarSkip.UI.Core;

internal static class UpdateVerificationTests
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> response) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            return Task.FromResult(response(request));
        }
    }

    private static async Task Reject(Func<Task> action)
    {
        try { await action(); }
        catch (Exception ex) when (ex is InvalidDataException or HttpRequestException or JsonException or FormatException or CryptographicException or OperationCanceledException or IOException) { return; }
        throw new Exception("Unsafe update accepted.");
    }

    public static async Task RunAsync()
    {
        using var key = RSA.Create(3072);
        using var other = RSA.Create(3072);
        var publicKey = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
        var now = DateTimeOffset.FromUnixTimeSeconds(1800000000);
        var installer = new byte[] { 1, 2, 3, 4, 5 };
        var sha = Convert.ToHexString(SHA256.HashData(installer)).ToLowerInvariant();
        byte[] Envelope(string version = "2.0.0-preview.2", string channel = "preview", long? expiry = null,
            RSA? signer = null, long? size = null, string? digest = null, string policy = "optional", string minimum = "0.0.0", int schema = 2, string? source = null)
        {
            var payload = JsonSerializer.SerializeToUtf8Bytes(new {
                schema, product = "AzarRemote-win-x64", channel, version, source = source ?? new string('a', 40), policy, minimum_supported_version = minimum,
                size = size ?? installer.Length, sha256 = digest ?? sha, expires = expiry ?? now.AddDays(3).ToUnixTimeSeconds()
            });
            var signature = (signer ?? key).SignData(payload, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
            return JsonSerializer.SerializeToUtf8Bytes(new { payload, signature });
        }
        byte[] metadata = Envelope(), body = installer;
        HttpStatusCode status = HttpStatusCode.OK;
        string? requested = null;
        using var updates = new AuthenticatedUpdates("https://updates.example/preview/", publicKey, "2.0.0-preview.1",
            new Handler(request => {
                requested = request.RequestUri!.AbsoluteUri;
                return new HttpResponseMessage(status) {
                    Content = new ByteArrayContent(request.RequestUri.AbsolutePath.EndsWith("/preview.json") ? metadata : body)
                };
            }), () => now, "preview");
        Check(UpdateVersion.Parse("2.0.0-preview.10").CompareTo(UpdateVersion.Parse("2.0.0-preview.9")) > 0, "Numeric version ordering");
        Check(UpdateVersion.Parse("2.0.0").CompareTo(UpdateVersion.Parse("2.0.0-preview.999")) > 0, "Stable version must follow suffixed preview");
        Check(UpdateVersion.Parse("2.0.1").CompareTo(UpdateVersion.Parse("2.0.0")) > 0, "Rollback build must be newer");
        Check(UpdateVersion.Parse("3.0.0").CompareTo(UpdateVersion.Parse("2.65534.65534")) > 0, "Major version ordering");
        Check(UpdateVersion.Parse("12.10.3").ToString() == "12.10.3", "Major version round trip");
        foreach (var invalidVersion in new[] { "1.0.0", "02.0.0", "2.65535.0", "65535.0.0", "2.0.0\n" })
            await Reject(() => Task.FromResult(UpdateVersion.Parse(invalidVersion)));
        using (var stable = new AuthenticatedUpdates("https://updates.example/preview/", publicKey, "2.0.0-preview.1",
            new Handler(request => {
                Check(request.RequestUri!.AbsolutePath.EndsWith("/stable.json"), "Stable client fetched wrong channel");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(metadata) };
            }), () => now))
        {
            await Reject(async () => { _ = await stable.CheckAsync(); });
            metadata = Envelope(channel: "stable");
            await Reject(async () => { _ = await stable.CheckAsync(); });
            metadata = Envelope(version: "2.0.0", channel: "stable");
            Check((await stable.CheckAsync())?.FileName == "AzarRemote-2.0.0-Setup.exe", "Stable candidate not offered");
            metadata = Envelope(version: "3.0.0", channel: "stable");
            Check((await stable.CheckAsync())?.FileName == "AzarRemote-3.0.0-Setup.exe", "Major stable release not offered");
            metadata = Envelope();
        }
        var update = await updates.CheckAsync() ?? throw new Exception("Valid update rejected.");
        Check(requested == "https://updates.example/preview/preview.json" && update.FileName == "AzarRemote-2.0.0-preview.2-Setup.exe", "Wrong endpoint or filename");
        var root = Path.Combine(Path.GetTempPath(), "azar-update-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var destination = Path.Combine(root, update.FileName);
        try
        {
            await updates.DownloadAsync(update, destination);
            Check(File.ReadAllBytes(destination).SequenceEqual(installer), "Wrong verified output");
            Check(requested == "https://updates.example/preview/" + update.FileName, "Wrong installer URL");
            await Reject(() => updates.DownloadAsync(update, destination));
            Check(File.ReadAllBytes(destination).SequenceEqual(installer), "Existing file overwritten");
            File.Delete(destination);
            body = [9, 2, 3, 4, 5];
            await Reject(() => updates.DownloadAsync(update, destination));
            body = [1, 2];
            await Reject(() => updates.DownloadAsync(update, destination));
            body = [1, 2, 3, 4, 5, 6];
            await Reject(() => updates.DownloadAsync(update, destination));
            Check(Directory.GetFiles(root).Length == 0, "Failed download left files");
            body = installer;
            await Reject(() => updates.DownloadAsync(update, Path.Combine(root, "different.exe")));
            using var cancelled = new CancellationTokenSource();
            cancelled.Cancel();
            await Reject(() => updates.DownloadAsync(update, destination, cancelled.Token));
            Check(Directory.GetFiles(root).Length == 0, "Cancelled download left files");
            foreach (var invalid in new[] {
                Envelope(signer: other), Envelope(channel: "stable"), Envelope(expiry: now.ToUnixTimeSeconds()),
                Envelope(expiry: now.AddDays(8).ToUnixTimeSeconds()), Envelope(version: "2.0.0-preview.02"),
                Envelope(size: AuthenticatedUpdates.MaxInstallerBytes + 1), Envelope(digest: "bad"),
                Envelope(schema: 1), Envelope(source: "invalid"), Envelope(policy: "unknown"), Envelope(policy: "required"),
                Envelope(minimum: "3.0.0"), Envelope(minimum: "2.0.0-preview.1"),
                new byte[16385], new byte[] { 1, 2, 3 }
            })
            {
                metadata = invalid;
                await Reject(async () => { _ = await updates.CheckAsync(); });
            }
            metadata = Envelope(version: "2.0.0-preview.1");
            Check(await updates.CheckAsync() is null, "Same version offered");
            metadata = Envelope();
            status = HttpStatusCode.Redirect;
            await Reject(async () => { _ = await updates.CheckAsync(); });
            status = HttpStatusCode.OK;
            now = now.AddDays(4);
            await Reject(() => updates.DownloadAsync(update, destination));
            Check(Directory.GetFiles(root).Length == 0, "Expired download left files");
        }
        finally { Directory.Delete(root, recursive: true); }
        now = DateTimeOffset.FromUnixTimeSeconds(1800000000);
        var stateRoot = Path.Combine(Path.GetTempPath(), "azar-policy-tests-" + Guid.NewGuid().ToString("N"));
        try
        {
            // Authenticate persisted bytes independently of Windows DPAPI for cross-platform CI.
            var secret = RandomNumberGenerator.GetBytes(32);
            byte[] Protect(byte[] bytes, string channel) =>
                HMACSHA256.HashData(secret, System.Text.Encoding.UTF8.GetBytes(channel).Concat(bytes).ToArray()).Concat(bytes).ToArray();
            byte[] Unprotect(byte[] bytes, string channel)
            {
                if (bytes.Length < 32 || !CryptographicOperations.FixedTimeEquals(bytes.AsSpan(0, 32),
                    Protect(bytes[32..], channel).AsSpan(0, 32))) throw new CryptographicException("Invalid protected state");
                return bytes[32..];
            }
            UpdatePolicyStore Store() => new(stateRoot, Protect, Unprotect);
            AuthenticatedUpdates Client(string channel = "stable") => new("https://updates.example/preview/", publicKey, "2.0.0",
                new Handler(request => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(request.RequestUri!.AbsolutePath.EndsWith(".json") ? metadata : installer) }),
                () => now, channel, Store());
            metadata = Envelope(version: "2.1.0", channel: "stable", policy: "required", minimum: "2.1.0");
            using var first = Client();
            var verified = await first.CheckAsync() ?? throw new Exception("Required update missing");
            Check(verified.Policy == "required" && verified.MinimumSupportedVersion == "2.1.0", "Wrong signed policy");
            Check(Store().Load("stable")?.Minimum == "2.1.0", "Minimum not persisted");
            using (var second = Client())
            {
                metadata = Envelope(version: "2.0.1", channel: "stable");
                await Reject(async () => { _ = await second.CheckAsync(); });
                metadata = Envelope(version: "2.2.0", channel: "stable");
                await Reject(async () => { _ = await second.CheckAsync(); });
                metadata = Envelope(version: "2.1.0", channel: "stable", policy: "optional", minimum: "2.1.0");
                await Reject(async () => { _ = await second.CheckAsync(); });
                metadata = Envelope(version: "2.1.0", channel: "stable", policy: "required", minimum: "2.1.0", digest: new string('a', 64));
                await Reject(async () => { _ = await second.CheckAsync(); });
                metadata = Envelope(version: "2.2.0", channel: "stable", policy: "recommended", minimum: "2.1.0");
                Check((await second.CheckAsync())?.Policy == "recommended", "Valid release preserving minimum refused");
                metadata = Envelope(version: "2.2.0", channel: "stable", policy: "recommended", minimum: "2.1.0", expiry: now.AddDays(4).ToUnixTimeSeconds());
                Check(await second.CheckAsync() is not null, "Renewal of identical policy refused");
            }
            var outdated = Path.Combine(stateRoot, verified.FileName);
            await Reject(() => first.DownloadAsync(verified, outdated));
            Check(!File.Exists(outdated), "Superseded verified installer was downloaded");
            using (var preview = Client("preview"))
            {
                metadata = Envelope(version: "3.0.0", channel: "preview", policy: "required", minimum: "3.0.0");
                Check(await preview.CheckAsync() is not null, "Preview update rejected");
                Check(Store().Load("stable")?.Minimum == "2.1.0", "Preview raised stable minimum");
            }
            var statePath = Path.Combine(stateRoot, "stable.dat");
            var saved = File.ReadAllBytes(statePath);
            File.WriteAllBytes(statePath, [1, 2, 3]);
            await Reject(() => Task.FromResult(Store().Load("stable")));
            File.WriteAllBytes(statePath, saved);
            File.Delete(statePath);
            await Reject(() => Task.FromResult(Store().Load("stable")));
        }
        finally { Directory.Delete(stateRoot, recursive: true); }
        Console.WriteLine("PASS: signed policy, version, expiry, download integrity, persistence and rollback rejection");
    }
}
