using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace azarSkip.UI.Core;

public sealed record UpdateVersion(int Major, int Minor, int Patch, int? Revision) : IComparable<UpdateVersion>
{
    public static UpdateVersion Parse(string value)
    {
        var m = Regex.Match(value, @"\A([2-9]|[1-9][0-9]{1,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(?:-preview\.([1-9][0-9]{0,8}))?\z", RegexOptions.CultureInvariant);
        if (!m.Success) throw new InvalidDataException("Invalid update version.");
        var major = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
        var minor = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
        var patch = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
        if (major > 65534 || minor > 65534 || patch > 65534)
            throw new InvalidDataException("Windows version component exceeds 65534.");
        return new(major, minor, patch,
            m.Groups[4].Success ? int.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture) : null);
    }

    public int CompareTo(UpdateVersion? other) => other is null ? 1 :
        (Major, Minor, Patch, Revision ?? int.MaxValue).CompareTo((other.Major, other.Minor, other.Patch, other.Revision ?? int.MaxValue));

    public override string ToString() => Revision is null ? FormattableString.Invariant($"{Major}.{Minor}.{Patch}") :
        FormattableString.Invariant($"{Major}.{Minor}.{Patch}-preview.{Revision}");
}

public sealed class AuthenticatedUpdates : IDisposable
{
    public const long MaxInstallerBytes = 512L * 1024 * 1024;
    private const int MaxMetadataBytes = 16384;
    private readonly HttpClient _http;
    private readonly RSA _key;
    private const string Repository = "JimMarley420/azar-tools";
    private const string ReleaseApi = "https://api.github.com/repos/" + Repository + "/releases";
    private const string ReleaseDownload = "https://github.com/" + Repository + "/releases/download/";
    private const int MaxReleaseListBytes = 4 * 1024 * 1024;
    private readonly UpdateVersion _current;
    private readonly string _channel;
    private readonly Func<DateTimeOffset> _now;
    private readonly UpdatePolicyStore? _policyStore;
    private readonly WindowsDistribution _distribution;

    // Display-only metadata for the installed version, independent of update eligibility.
    public bool? CurrentReleaseIsPrerelease { get; private set; }

    public sealed class VerifiedUpdate
    {
        internal VerifiedUpdate(AuthenticatedUpdates owner, string channel, UpdateVersion version, long size, string sha256, DateTimeOffset expires, string policy, string minimum, string notes)
        { Owner = owner; Channel = channel; Version = version; Size = size; Sha256 = sha256; Expires = expires; Policy = policy; MinimumSupportedVersion = minimum; ReleaseNotes = notes; }
        internal AuthenticatedUpdates Owner { get; }
        public string Channel { get; }
        public UpdateVersion Version { get; }
        public string ReleaseNotes { get; }
        public long Size { get; }
        public string Sha256 { get; }
        public DateTimeOffset Expires { get; }
        public string Policy { get; }
        public string MinimumSupportedVersion { get; }
        internal KnownUpdatePolicy Snapshot => new(Version.ToString(), MinimumSupportedVersion, Policy, Size, Sha256);
        public string FileName => Owner._distribution.Installer(Version);
    }

    public AuthenticatedUpdates(string publicKey, string currentVersion, UpdatePolicyStore policyStore, string channel = "stable")
        : this(publicKey, currentVersion, new HttpClientHandler
        { AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.None, UseCookies = false }, () => DateTimeOffset.UtcNow, channel, policyStore ?? throw new ArgumentNullException(nameof(policyStore))) { }

    internal AuthenticatedUpdates(string publicKey, string currentVersion, HttpMessageHandler handler, Func<DateTimeOffset> now,
        string channel = "stable", UpdatePolicyStore? policyStore = null, Architecture? processArchitecture = null)
    {
        if (channel is not ("stable" or "preview")) throw new InvalidDataException("Invalid update channel.");
        _distribution = WindowsDistribution.For(processArchitecture ?? RuntimeInformation.ProcessArchitecture);
        _channel = channel;
        _policyStore = policyStore;
        _current = UpdateVersion.Parse(currentVersion);
        _now = now;
        _key = RSA.Create();
        try
        {
            var der = Convert.FromBase64String(publicKey);
            _key.ImportSubjectPublicKeyInfo(der, out int consumed);
            if (consumed != der.Length || _key.KeySize < 3072 || _key.KeySize > 4096)
                throw new InvalidDataException("Invalid update key.");
            _http = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
            _http.DefaultRequestHeaders.UserAgent.ParseAdd("AzarRemote/2.0");
        }
        catch { _key.Dispose(); handler.Dispose(); throw; }
    }

    private static void RequireFields(JsonElement element, params string[] names)
    {
        if (element.ValueKind != JsonValueKind.Object ||
            !element.EnumerateObject().Select(x => x.Name).Order(StringComparer.Ordinal)
                .SequenceEqual(names.Order(StringComparer.Ordinal)))
            throw new InvalidDataException("Invalid update metadata fields.");
    }

    private VerifiedUpdate Verify(byte[] envelope, string channel, string notes)
    {
        using var outer = JsonDocument.Parse(envelope);
        RequireFields(outer.RootElement, "payload", "signature");
        byte[] payload = outer.RootElement.GetProperty("payload").GetBytesFromBase64();
        byte[] signature = outer.RootElement.GetProperty("signature").GetBytesFromBase64();
        if (payload.Length > 4096 || signature.Length != _key.KeySize / 8 ||
            !_key.VerifyData(payload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pss))
            throw new InvalidDataException("Invalid update signature.");
        using var document = JsonDocument.Parse(payload);
        var root = document.RootElement;
        RequireFields(root, "schema", "product", "channel", "version", "size", "sha256", "expires", "policy", "minimum_supported_version", "source");
        if (root.GetProperty("schema").GetInt32() != 2 ||
            root.GetProperty("product").GetString() != _distribution.Product ||
            root.GetProperty("channel").GetString() != channel)
            throw new InvalidDataException("Wrong update product or channel.");
        if (!Regex.IsMatch(root.GetProperty("source").GetString() ?? "", @"\A[0-9a-f]{40}\z"))
            throw new InvalidDataException("Invalid release source revision.");
        var version = UpdateVersion.Parse(root.GetProperty("version").GetString() ?? "");
        if (channel == "stable" && version.Revision is not null)
            throw new InvalidDataException("Preview version on stable channel.");
        var size = root.GetProperty("size").GetInt64();
        var sha = root.GetProperty("sha256").GetString() ?? "";
        var expires = DateTimeOffset.FromUnixTimeSeconds(root.GetProperty("expires").GetInt64());
        var now = _now();
        if (size <= 0 || size > MaxInstallerBytes || !Regex.IsMatch(sha, @"\A[0-9a-f]{64}\z") ||
            expires <= now || expires > now.AddDays(7))
            throw new InvalidDataException("Invalid or expired update metadata.");
        var policy = root.GetProperty("policy").GetString() ?? "";
        var minimum = root.GetProperty("minimum_supported_version").GetString() ?? "";
        var result = new VerifiedUpdate(this, channel, version, size, sha, expires, policy, minimum, notes);
        result.Snapshot.Validate();
        return result;
    }

    private static Uri AssetUri(UpdateVersion version, string filename) =>
        new(ReleaseDownload + "v" + version + "/" + filename);

    private static async Task<byte[]> ReadBoundedAsync(HttpResponseMessage response, int limit, CancellationToken token)
    {
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength > limit)
            throw new InvalidDataException("Release response too large.");
        await using var stream = await response.Content.ReadAsStreamAsync(token);
        using var buffer = new MemoryStream();
        byte[] chunk = new byte[8192];
        int count;
        while ((count = await stream.ReadAsync(chunk, token)) != 0)
        {
            if (buffer.Length + count > limit) throw new InvalidDataException("Release response too large.");
            buffer.Write(chunk, 0, count);
        }
        return buffer.ToArray();
    }

    private async Task<(UpdateVersion Version, string Channel, string Notes, JsonElement Assets)?> FindReleaseAsync(CancellationToken token)
    {
        CurrentReleaseIsPrerelease = null;
        bool? currentPrerelease = null;
        UpdateVersion? newest = null;
        bool newestPreview = false;
        string notes = "";
        JsonElement assets = default;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (int page = 1; page <= 20; page++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, ReleaseApi + "?per_page=30&page=" + page.ToString(CultureInfo.InvariantCulture));
            request.Headers.Accept.ParseAdd("application/vnd.github+json");
            request.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
            using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
            using var json = JsonDocument.Parse(await ReadBoundedAsync(response, MaxReleaseListBytes, token));
            var entries = json.RootElement;
            if (entries.ValueKind != JsonValueKind.Array || entries.GetArrayLength() > 30)
                throw new InvalidDataException("Invalid release list.");
            foreach (var entry in entries.EnumerateArray())
            {
                if (entry.GetProperty("draft").GetBoolean()) continue;
                var tag = entry.GetProperty("tag_name").GetString() ?? "";
                if (!Regex.IsMatch(tag, @"\Av[0-9]+\.[0-9]+\.[0-9]+\z")) continue;
                var version = UpdateVersion.Parse(tag[1..]);
                if (!seen.Add(tag)) throw new InvalidDataException("Duplicate release tag.");
                bool preview = entry.GetProperty("prerelease").GetBoolean();
                if (version == _current) currentPrerelease = preview;
                if (_channel == "stable" && preview) continue;
                if (newest is null || version.CompareTo(newest) > 0)
                {
                    newest = version;
                    newestPreview = preview;
                    assets = entry.GetProperty("assets").Clone();
                    notes = entry.TryGetProperty("body", out var body) && body.ValueKind == JsonValueKind.String
                        ? string.Join("\n", (body.GetString() ?? "").Split('\n')
                            .Where(line => line.StartsWith("- ", StringComparison.Ordinal))
                            .Take(30).Select(line => "•  " + line[2..].TrimEnd()))
                        : "";
                }
            }
            if (entries.GetArrayLength() < 30)
            {
                CurrentReleaseIsPrerelease = currentPrerelease;
                return newest is null ? null : (newest, newestPreview ? "preview" : "stable", notes, assets);
            }
        }
        throw new InvalidDataException("Release list limit exceeded.");
    }

    private static JsonElement RequireAsset(JsonElement assets, string name)
    {
        if (assets.ValueKind != JsonValueKind.Array || assets.GetArrayLength() > 128)
            throw new InvalidDataException("Invalid release assets.");
        var matches = assets.EnumerateArray().Where(asset => asset.GetProperty("name").GetString() == name).ToArray();
        if (matches.Length != 1 || matches[0].GetProperty("state").GetString() != "uploaded")
            throw new InvalidDataException($"Missing or ambiguous release asset: {name}");
        return matches[0];
    }

    private async Task<HttpResponseMessage> GetAssetAsync(Uri uri, CancellationToken token)
    {
        // Never follow a redirect to login, another repository, or a non-GitHub host.
        var response = await _http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, token);
        if ((int)response.StatusCode is not (301 or 302 or 303 or 307 or 308)) return response;
        Uri? target = response.Headers.Location;
        response.Dispose();
        if (target is null || !target.IsAbsoluteUri || target.Scheme != Uri.UriSchemeHttps ||
            !target.IsDefaultPort || target.UserInfo.Length != 0 || target.Fragment.Length != 0 ||
            target.Host is not ("release-assets.githubusercontent.com" or "objects.githubusercontent.com"))
            throw new InvalidDataException("Untrusted release asset redirect.");
        return await _http.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, token);
    }

    public async Task<VerifiedUpdate?> CheckAsync(CancellationToken cancellationToken = default)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var release = await FindReleaseAsync(deadline.Token);
        if (release is not { } selected) return null;
        string manifest = _distribution.Manifest(selected.Channel);
        RequireAsset(selected.Assets, manifest);
        using var response = await GetAssetAsync(AssetUri(selected.Version, manifest), deadline.Token);
        var update = Verify(await ReadBoundedAsync(response, MaxMetadataBytes, deadline.Token), selected.Channel, selected.Notes);
        if (update.Version != selected.Version) throw new InvalidDataException("Signed version does not match release tag.");
        _policyStore?.Observe(selected.Channel, update.Snapshot, _distribution.Suffix);
        var installer = RequireAsset(selected.Assets, update.FileName);
        if (installer.GetProperty("size").GetInt64() != update.Size ||
            (installer.TryGetProperty("digest", out var digest) && digest.ValueKind != JsonValueKind.Null &&
                digest.GetString() != "sha256:" + update.Sha256))
            throw new InvalidDataException("Release installer does not match signed metadata.");
        return update.Version.CompareTo(_current) > 0 ? update : null;
    }

    public async Task DownloadAsync(VerifiedUpdate update, string destination, CancellationToken cancellationToken = default, IProgress<int>? progress = null)
    {
        if (!ReferenceEquals(update.Owner, this) || update.Version.CompareTo(_current) <= 0 || update.Expires <= _now())
            throw new InvalidDataException("Update is no longer eligible.");
        _policyStore?.AssertCurrent(update.Channel, update.Snapshot, _distribution.Suffix);
        var fullPath = Path.GetFullPath(destination);
        if (!string.Equals(Path.GetFileName(fullPath), update.FileName, StringComparison.Ordinal))
            throw new InvalidDataException("Unexpected installer filename.");
        var temporary = Path.Combine(Path.GetDirectoryName(fullPath)!, ".azar-" + Guid.NewGuid().ToString("N") + ".partial");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromMinutes(5));
        bool created = false;
        try
        {
            using var response = await GetAssetAsync(AssetUri(update.Version, update.FileName), deadline.Token);
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentLength is long length && length != update.Size)
                throw new InvalidDataException("Wrong installer size.");
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, FileOptions.Asynchronous))
            {
                created = true;
                await using var input = await response.Content.ReadAsStreamAsync(deadline.Token);
                var chunk = new byte[81920];
                long received = 0;
                int reported = 0;
                progress?.Report(0);
                int count;
                while ((count = await input.ReadAsync(chunk, deadline.Token)) != 0)
                {
                    received += count;
                    if (received > update.Size) throw new InvalidDataException("Installer too large.");
                    hash.AppendData(chunk, 0, count);
                    await file.WriteAsync(chunk.AsMemory(0, count), deadline.Token);
                    int percent = (int)Math.Min(99, received * 100 / update.Size);
                    if (percent > reported)
                    {
                        reported = percent;
                        progress?.Report(percent);
                    }
                }
                if (received != update.Size ||
                    !CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), Convert.FromHexString(update.Sha256)))
                    throw new InvalidDataException("Installer integrity verification failed.");
                await file.FlushAsync(deadline.Token);
            }
            deadline.Token.ThrowIfCancellationRequested();
            if (update.Expires <= _now()) throw new InvalidDataException("Update expired during download.");
            _policyStore?.AssertCurrent(update.Channel, update.Snapshot, _distribution.Suffix);
            File.Move(temporary, fullPath, overwrite: false);
            created = false;
            progress?.Report(100);
        }
        finally
        {
            if (created) File.Delete(temporary);
        }
    }

    public void Dispose() { _http.Dispose(); _key.Dispose(); }
}
