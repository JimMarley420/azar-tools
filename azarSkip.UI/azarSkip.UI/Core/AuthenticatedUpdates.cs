using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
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
    private readonly Uri _baseUri;
    private readonly UpdateVersion _current;
    private readonly string _channel;
    private readonly Func<DateTimeOffset> _now;
    private readonly UpdatePolicyStore? _policyStore;

    public sealed class VerifiedUpdate
    {
        internal VerifiedUpdate(AuthenticatedUpdates owner, UpdateVersion version, long size, string sha256, DateTimeOffset expires, string policy, string minimum)
        { Owner = owner; Version = version; Size = size; Sha256 = sha256; Expires = expires; Policy = policy; MinimumSupportedVersion = minimum; }
        internal AuthenticatedUpdates Owner { get; }
        public UpdateVersion Version { get; }
        public long Size { get; }
        public string Sha256 { get; }
        public DateTimeOffset Expires { get; }
        public string Policy { get; }
        public string MinimumSupportedVersion { get; }
        internal KnownUpdatePolicy Snapshot => new(Version.ToString(), MinimumSupportedVersion, Policy, Size, Sha256);
        public string FileName => $"AzarRemote-{Version}-Setup.exe";
    }

    public AuthenticatedUpdates(string baseUrl, string publicKey, string currentVersion, UpdatePolicyStore policyStore, string channel = "stable")
        : this(baseUrl, publicKey, currentVersion, new HttpClientHandler
        { AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.None, UseCookies = false }, () => DateTimeOffset.UtcNow, channel, policyStore ?? throw new ArgumentNullException(nameof(policyStore))) { }

    internal AuthenticatedUpdates(string baseUrl, string publicKey, string currentVersion, HttpMessageHandler handler, Func<DateTimeOffset> now, string channel = "stable", UpdatePolicyStore? policyStore = null)
    {
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
            !string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Query) ||
            !string.IsNullOrEmpty(uri.Fragment) || !uri.AbsolutePath.EndsWith('/'))
            throw new InvalidDataException("Invalid update endpoint.");
        if (channel is not ("stable" or "preview")) throw new InvalidDataException("Invalid update channel.");
        _channel = channel;
        _policyStore = policyStore;
        _current = UpdateVersion.Parse(currentVersion);
        _baseUri = uri;
        _now = now;
        _key = RSA.Create();
        try
        {
            var der = Convert.FromBase64String(publicKey);
            _key.ImportSubjectPublicKeyInfo(der, out int consumed);
            if (consumed != der.Length || _key.KeySize < 3072 || _key.KeySize > 4096)
                throw new InvalidDataException("Invalid update key.");
            _http = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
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

    private VerifiedUpdate Verify(byte[] envelope)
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
            root.GetProperty("product").GetString() != "AzarRemote-win-x64" ||
            root.GetProperty("channel").GetString() != _channel)
            throw new InvalidDataException("Wrong update product or channel.");
        if (!Regex.IsMatch(root.GetProperty("source").GetString() ?? "", @"\A[0-9a-f]{40}\z"))
            throw new InvalidDataException("Invalid release source revision.");
        var version = UpdateVersion.Parse(root.GetProperty("version").GetString() ?? "");
        if (_channel == "stable" && version.Revision is not null)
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
        var result = new VerifiedUpdate(this, version, size, sha, expires, policy, minimum);
        result.Snapshot.Validate();
        return result;
    }

    public async Task<VerifiedUpdate?> CheckAsync(CancellationToken cancellationToken = default)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        using var response = await _http.GetAsync(new Uri(_baseUri, _channel + ".json"), HttpCompletionOption.ResponseHeadersRead, deadline.Token);
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength > MaxMetadataBytes)
            throw new InvalidDataException("Update metadata too large.");
        await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
        using var buffer = new MemoryStream();
        byte[] chunk = new byte[4096];
        int count;
        while ((count = await stream.ReadAsync(chunk, deadline.Token)) != 0)
        {
            if (buffer.Length + count > MaxMetadataBytes) throw new InvalidDataException("Update metadata too large.");
            buffer.Write(chunk, 0, count);
        }
        var update = Verify(buffer.ToArray());
        _policyStore?.Observe(_channel, update.Snapshot);
        return update.Version.CompareTo(_current) > 0 ? update : null;
    }

    public async Task DownloadAsync(VerifiedUpdate update, string destination, CancellationToken cancellationToken = default)
    {
        if (!ReferenceEquals(update.Owner, this) || update.Version.CompareTo(_current) <= 0 || update.Expires <= _now())
            throw new InvalidDataException("Update is no longer eligible.");
        _policyStore?.AssertCurrent(_channel, update.Snapshot);
        var fullPath = Path.GetFullPath(destination);
        if (!string.Equals(Path.GetFileName(fullPath), update.FileName, StringComparison.Ordinal))
            throw new InvalidDataException("Unexpected installer filename.");
        var temporary = Path.Combine(Path.GetDirectoryName(fullPath)!, ".azar-" + Guid.NewGuid().ToString("N") + ".partial");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromMinutes(5));
        bool created = false;
        try
        {
            using var response = await _http.GetAsync(new Uri(_baseUri, update.FileName), HttpCompletionOption.ResponseHeadersRead, deadline.Token);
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
                int count;
                while ((count = await input.ReadAsync(chunk, deadline.Token)) != 0)
                {
                    received += count;
                    if (received > update.Size) throw new InvalidDataException("Installer too large.");
                    hash.AppendData(chunk, 0, count);
                    await file.WriteAsync(chunk.AsMemory(0, count), deadline.Token);
                }
                if (received != update.Size ||
                    !CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), Convert.FromHexString(update.Sha256)))
                    throw new InvalidDataException("Installer integrity verification failed.");
                await file.FlushAsync(deadline.Token);
            }
            deadline.Token.ThrowIfCancellationRequested();
            if (update.Expires <= _now()) throw new InvalidDataException("Update expired during download.");
            _policyStore?.AssertCurrent(_channel, update.Snapshot);
            File.Move(temporary, fullPath, overwrite: false);
            created = false;
        }
        finally
        {
            if (created) File.Delete(temporary);
        }
    }

    public void Dispose() { _http.Dispose(); _key.Dispose(); }
}
