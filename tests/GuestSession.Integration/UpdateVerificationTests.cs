using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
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

    private sealed class ProgressRecorder : IProgress<int>
    {
        public List<int> Values { get; } = [];
        public void Report(int value) => Values.Add(value);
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
        byte[] Envelope(string version = "2.0.2", string channel = "preview", long? expiry = null,
            RSA? signer = null, long? size = null, string? digest = null, string policy = "optional", string minimum = "0.0.0", int schema = 2, string? source = null, string product = "AzarRemote-win-x64")
        {
            var payload = JsonSerializer.SerializeToUtf8Bytes(new {
                schema, product, channel, version, source = source ?? new string('a', 40), policy, minimum_supported_version = minimum,
                size = size ?? installer.Length, sha256 = digest ?? sha, expires = expiry ?? now.AddDays(3).ToUnixTimeSeconds()
            });
            var signature = (signer ?? key).SignData(payload, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
            return JsonSerializer.SerializeToUtf8Bytes(new { payload, signature });
        }
        byte[] metadata = Envelope(), body = installer;
        string tag = "v2.0.2";
        bool prerelease = true;
        bool draft = false;
        string? redirect = null;
        const string downloads = "https://github.com/JimMarley420/azar-tools/releases/download/";
        object Asset(string name, long size = 5) => new { name, state = "uploaded", size };
        HttpResponseMessage Listing(object[]? assets = null) => new(HttpStatusCode.OK)
        {
            Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(new object[] {
                new { tag_name = "extension-v99.0.0", prerelease = false, draft = false, body = "- Extension only" },
                new { tag_name = tag, prerelease, draft, body = "## Changes\n\n- Improve session layout (#73)",
                    assets = assets ?? [Asset("stable.json"), Asset("preview.json"), Asset($"AzarRemote-{tag[1..]}-Setup.exe")] }
            }))
        };
        foreach (var (process, product, manifest, setup) in new[] {
            (Architecture.X64, "AzarRemote-win-x64", "preview.json", "AzarRemote-2.0.2-Setup.exe"),
            (Architecture.X86, "AzarRemote-win-x86", "preview_x86.json", "AzarRemote-2.0.2-Setup_x86.exe"),
            (Architecture.Arm64, "AzarRemote-win-arm64", "preview_arm64.json", "AzarRemote-2.0.2-Setup_arm64.exe")
        })
        {
            object[] listed = [Asset(manifest), Asset(setup)];
            byte[] envelope = Envelope(product: product);
            var requests = new List<string>();
            using var client = new AuthenticatedUpdates(publicKey, "2.0.1", new Handler(request =>
            {
                if (request.RequestUri!.Host == "api.github.com") return Listing(listed);
                var name = request.RequestUri.Segments[^1];
                requests.Add(name);
                Check(name == manifest, "Client attempted an unexpected architecture endpoint");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(envelope) };
            }), () => now, "preview", processArchitecture: process);
            var available = await client.CheckAsync();
            Check(available?.FileName == setup && available.Size == installer.Length && available.Sha256 == sha,
                "Process architecture did not select the expected signed installer");
            Check(requests.SequenceEqual([manifest]), "Wrong manifest requested");
            envelope = Envelope(product: process == Architecture.X64 ? "AzarRemote-win-arm64" : "AzarRemote-win-x64");
            await Reject(async () => { _ = await client.CheckAsync(); });
            envelope = Envelope(product: product);
            foreach (object[] invalid in new object[][] {
                [Asset(manifest)], [Asset(setup)], [Asset(manifest), Asset(manifest), Asset(setup)],
                [Asset(manifest), Asset(setup), Asset(setup)], [Asset(manifest), Asset("AzarRemote-2.0.2-Wrong.exe")],
                [Asset(manifest), Asset(setup, 99)]
            })
            {
                listed = invalid;
                await Reject(async () => { _ = await client.CheckAsync(); });
            }
        }
        try
        {
            using var handler = new Handler(_ => throw new Exception("Unexpected architecture reached the network."));
            using var invalid = new AuthenticatedUpdates(publicKey, "2.0.1", handler, () => now, processArchitecture: Architecture.Arm);
            throw new Exception("Unsupported process architecture accepted.");
        }
        catch (PlatformNotSupportedException) { }
        HttpStatusCode status = HttpStatusCode.OK;
        string? requested = null;
        using var updates = new AuthenticatedUpdates(publicKey, "2.0.1",
            new Handler(request => {
                requested = request.RequestUri!.AbsoluteUri;
                if (request.RequestUri.Host == "api.github.com") return Listing();
                if (redirect is not null && request.RequestUri.Host == "github.com")
                {
                    var response = new HttpResponseMessage(HttpStatusCode.Redirect);
                    response.Headers.Location = new Uri(redirect);
                    return response;
                }
                return new HttpResponseMessage(status) {
                    Content = new ByteArrayContent(request.RequestUri.AbsolutePath.EndsWith("/preview.json") || request.RequestUri.Host == "release-assets.githubusercontent.com" ? metadata : body)
                };
            }), () => now, "preview", processArchitecture: Architecture.X64);
        Check(UpdateVersion.Parse("2.0.0-preview.10").CompareTo(UpdateVersion.Parse("2.0.0-preview.9")) > 0, "Numeric version ordering");
        Check(UpdateVersion.Parse("2.0.0").CompareTo(UpdateVersion.Parse("2.0.0-preview.999")) > 0, "Stable version must follow suffixed preview");
        Check(UpdateVersion.Parse("2.0.1").CompareTo(UpdateVersion.Parse("2.0.0")) > 0, "Rollback build must be newer");
        Check(UpdateVersion.Parse("3.0.0").CompareTo(UpdateVersion.Parse("2.65534.65534")) > 0, "Major version ordering");
        Check(UpdateVersion.Parse("12.10.3").ToString() == "12.10.3", "Major version round trip");
        foreach (var invalidVersion in new[] { "1.0.0", "02.0.0", "2.65535.0", "65535.0.0", "2.0.0\n" })
            await Reject(() => Task.FromResult(UpdateVersion.Parse(invalidVersion)));
        using (var stable = new AuthenticatedUpdates(publicKey, "2.0.0-preview.1",
            new Handler(request => {
                if (request.RequestUri!.Host == "api.github.com") return Listing();
                Check(request.RequestUri.AbsolutePath.EndsWith("/stable.json"), "Stable client fetched wrong channel");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(metadata) };
            }), () => now, processArchitecture: Architecture.X64))
        {
            Check(await stable.CheckAsync() is null, "Stable channel selected a prerelease");
            prerelease = false;
            await Reject(async () => { _ = await stable.CheckAsync(); });
            metadata = Envelope(version: "2.0.0-preview.2", channel: "stable");
            await Reject(async () => { _ = await stable.CheckAsync(); });
            tag = "v2.0.0";
            metadata = Envelope(version: "2.0.0", channel: "stable");
            Check((await stable.CheckAsync())?.FileName == "AzarRemote-2.0.0-Setup.exe", "Stable candidate not offered");
            tag = "v3.0.0";
            metadata = Envelope(version: "3.0.0", channel: "stable");
            Check((await stable.CheckAsync())?.FileName == "AzarRemote-3.0.0-Setup.exe", "Major stable release not offered");
            metadata = Envelope();
            tag = "v2.0.2";
            prerelease = true;
        }
        using (var inclusive = new AuthenticatedUpdates(publicKey, "2.0.1",
            new Handler(request => {
                if (request.RequestUri!.Host == "api.github.com") return Listing();
                Check(request.RequestUri.AbsolutePath.EndsWith("/stable.json"), "Inclusive lookup must use the stable manifest for a stable release");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(metadata) };
            }), () => now, "preview", processArchitecture: Architecture.X64))
        {
            prerelease = false;
            metadata = Envelope(channel: "stable");
            var stableUpdate = await inclusive.CheckAsync();
            Check(stableUpdate?.Channel == "stable" && stableUpdate.Version.ToString() == "2.0.2",
                "Including test releases must still offer a newer stable release");
            metadata = Envelope(channel: "preview");
            await Reject(async () => { _ = await inclusive.CheckAsync(); });
            prerelease = true;
        }
        // The installed release status must not be inferred from the selected update feed.
        using (var installed = new AuthenticatedUpdates(publicKey, "2.0.2",
            new Handler(request => {
                if (request.RequestUri!.Host == "api.github.com") return Listing();
                Check(request.RequestUri.AbsolutePath.EndsWith("/stable.json"), "Unexpected installed-status manifest");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(metadata) };
            }), () => now, "stable", processArchitecture: Architecture.X64))
        {
            Check(installed.CurrentReleaseIsPrerelease is null, "Unverified release status must be unknown");
            Check(await installed.CheckAsync() is null, "Stable feed selected installed prerelease");
            Check(installed.CurrentReleaseIsPrerelease == true, "Installed prerelease was not identified");

            prerelease = false;
            metadata = Envelope(channel: "stable");
            Check(await installed.CheckAsync() is null, "Promoted version must not be offered again");
            Check(installed.CurrentReleaseIsPrerelease == false, "Promotion did not update installed release status");

            draft = true;
            Check(await installed.CheckAsync() is null, "Draft must not be selected");
            Check(installed.CurrentReleaseIsPrerelease is null, "Draft must not supply installed release status");
            draft = false;

            tag = "v2.0.3";
            metadata = Envelope(version: "2.0.3", channel: "stable");
            Check(await installed.CheckAsync() is not null, "Newer stable update was not offered");
            Check(installed.CurrentReleaseIsPrerelease is null, "Another release supplied installed release status");

            tag = "v2.0.2";
            prerelease = true;
            metadata = Envelope();
        }
        var update = await updates.CheckAsync() ?? throw new Exception("Valid update rejected.");
        Check(update.ReleaseNotes == "•  Improve session layout (#73)", "Release notes did not match the offered version");
        Check(requested == downloads + "v2.0.2/preview.json" && update.FileName == "AzarRemote-2.0.2-Setup.exe", "Wrong endpoint or filename");
        var root = Path.Combine(Path.GetTempPath(), "azar-update-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var destination = Path.Combine(root, update.FileName);
        try
        {
            var progress = new ProgressRecorder();
            await updates.DownloadAsync(update, destination, progress: progress);
            Check(progress.Values.SequenceEqual(new[] { 0, 99, 100 }), "Progress must finish only after verified output");
            Check(File.ReadAllBytes(destination).SequenceEqual(installer), "Wrong verified output");
            Check(requested == downloads + "v2.0.2/" + update.FileName, "Wrong installer URL");
            await Reject(() => updates.DownloadAsync(update, destination));
            Check(File.ReadAllBytes(destination).SequenceEqual(installer), "Existing file overwritten");
            File.Delete(destination);
            body = [9, 2, 3, 4, 5];
            var rejectedProgress = new ProgressRecorder();
            await Reject(() => updates.DownloadAsync(update, destination, progress: rejectedProgress));
            Check(!rejectedProgress.Values.Contains(100), "Unverified download reported completion");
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
            tag = "v2.0.1";
            metadata = Envelope(version: "2.0.1");
            Check(await updates.CheckAsync() is null, "Same version offered");
            tag = "v2.0.2";
            metadata = Envelope();
            draft = true;
            Check(await updates.CheckAsync() is null, "Draft selected");
            draft = false;
            tag = "v2.0.3";
            await Reject(async () => { _ = await updates.CheckAsync(); });
            tag = "v2.0.2";
            redirect = "https://evil.example/asset";
            await Reject(async () => { _ = await updates.CheckAsync(); });
            redirect = "http://release-assets.githubusercontent.com/asset";
            await Reject(async () => { _ = await updates.CheckAsync(); });
            redirect = "https://release-assets.githubusercontent.com/asset?sig=fixture";
            Check(await updates.CheckAsync() is not null, "Valid GitHub asset redirect rejected");
            redirect = null;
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
            AuthenticatedUpdates Client(string channel = "stable") => new(publicKey, "2.0.0",
                new Handler(request => request.RequestUri!.Host == "api.github.com" ? Listing() : new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(request.RequestUri.AbsolutePath.EndsWith(".json") ? metadata : installer) }),
                () => now, channel, Store(), Architecture.X64);
            prerelease = false;
            tag = "v2.1.0";
            metadata = Envelope(version: "2.1.0", channel: "stable", policy: "required", minimum: "2.1.0");
            using var first = Client();
            var verified = await first.CheckAsync() ?? throw new Exception("Required update missing");
            Check(verified.Policy == "required" && verified.MinimumSupportedVersion == "2.1.0", "Wrong signed policy");
            Check(Store().Load("stable")?.Minimum == "2.1.0", "Minimum not persisted");
            using (var second = Client())
            {
                tag = "v2.0.1";
                metadata = Envelope(version: "2.0.1", channel: "stable");
                await Reject(async () => { _ = await second.CheckAsync(); });
                tag = "v2.2.0";
                metadata = Envelope(version: "2.2.0", channel: "stable");
                await Reject(async () => { _ = await second.CheckAsync(); });
                tag = "v2.1.0";
                metadata = Envelope(version: "2.1.0", channel: "stable", policy: "optional", minimum: "2.1.0");
                await Reject(async () => { _ = await second.CheckAsync(); });
                metadata = Envelope(version: "2.1.0", channel: "stable", policy: "required", minimum: "2.1.0", digest: new string('a', 64));
                await Reject(async () => { _ = await second.CheckAsync(); });
                tag = "v2.2.0";
                metadata = Envelope(version: "2.2.0", channel: "stable", policy: "recommended", minimum: "2.1.0");
                Check((await second.CheckAsync())?.Policy == "recommended", "Valid release preserving minimum refused");
                var stablePolicy = Store().Load("stable")!;
                Check(stablePolicy.RequiresUpdate("2.0.0") && !stablePolicy.RequiresUpdate("2.1.0"),
                    "Known stable minimum was not enforced independently of the latest release policy");
                metadata = Envelope(version: "2.2.0", channel: "stable", policy: "recommended", minimum: "2.1.0", expiry: now.AddDays(4).ToUnixTimeSeconds());
                Check(await second.CheckAsync() is not null, "Renewal of identical policy refused");
            }
            var outdated = Path.Combine(stateRoot, verified.FileName);
            await Reject(() => first.DownloadAsync(verified, outdated));
            Check(!File.Exists(outdated), "Superseded verified installer was downloaded");
            using (var preview = Client("preview"))
            {
                prerelease = true;
                tag = "v3.0.0";
                metadata = Envelope(version: "3.0.0", channel: "preview", policy: "required", minimum: "3.0.0");
                Check(await preview.CheckAsync() is not null, "Preview update rejected");
                Check(Store().Load("stable")?.Minimum == "2.1.0", "Preview raised stable minimum");
                tag = "v3.0.1";
                metadata = Envelope(version: "3.0.1", channel: "preview", policy: "optional", minimum: "2.1.0");
                Check(await preview.CheckAsync() is not null, "Newer preview with a lower proposed floor rejected");
            }
            var statePath = Path.Combine(stateRoot, "stable.dat");
            var saved = File.ReadAllBytes(statePath);
            var x86 = new KnownUpdatePolicy("2.2.0", "2.1.0", "recommended", 110, new string('b', 64));
            var arm64 = x86 with { Size = 120, Sha256 = new string('c', 64) };
            Store().Observe("stable", x86, "_x86");
            Store().Observe("stable", arm64, "_arm64");
            Store().AssertCurrent("stable", x86, "_x86");
            Store().AssertCurrent("stable", arm64, "_arm64");
            Check(saved.SequenceEqual(File.ReadAllBytes(statePath)), "Architecture migration rewrote the legacy record.");
            await Reject(() => Task.Run(() => Store().Observe("stable", x86 with { Sha256 = new string('d', 64) }, "_x86")));
            await Reject(() => Task.Run(() => Store().Observe("stable", arm64 with { Policy = "optional" }, "_arm64")));
            await Reject(() => Task.Run(() => Store().Observe("stable", arm64 with { Version = "2.3.0", Minimum = "0.0.0" }, "_arm64")));
            var newer = arm64 with { Version = "2.3.0", Minimum = "2.3.0", Policy = "required" };
            Store().Observe("stable", newer, "_arm64");
            Check(Store().Load("stable")?.Minimum == "2.3.0", "Architecture switch hid a newer minimum.");
            await Reject(() => Task.Run(() => Store().AssertCurrent("stable", x86, "_x86")));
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
