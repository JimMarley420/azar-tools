using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace azarSkip.UI.Core;

public sealed record KnownUpdatePolicy(string Version, string Minimum, string Policy, long Size, string Sha256)
{
    public bool RequiresUpdate(string installed) =>
        Floor(Minimum).CompareTo(UpdateVersion.Parse(installed)) > 0;

    internal static UpdateVersion Floor(string value)
    {
        if (value == "0.0.0") return new UpdateVersion(0, 0, 0, null);
        var parsed = UpdateVersion.Parse(value);
        if (parsed.Revision is not null) throw new InvalidDataException("Invalid minimum version.");
        return parsed;
    }

    internal void Validate()
    {
        if (Version is null || Minimum is null || Policy is null || Sha256 is null ||
            Policy is not ("optional" or "recommended" or "required") ||
            Size <= 0 || Size > AuthenticatedUpdates.MaxInstallerBytes ||
            !Regex.IsMatch(Sha256, @"\A[0-9a-f]{64}\z"))
            throw new InvalidDataException("Invalid update policy.");
        var version = UpdateVersion.Parse(Version);
        var minimum = Floor(Minimum);
        if (minimum.CompareTo(version) > 0 || (Policy == "required" && Minimum != Version))
            throw new InvalidDataException("Invalid minimum version.");
    }
}

// Protection is supplied by the Windows host (DPAPI CurrentUser). The storage
// logic is also exercised with an authenticated test protector on other OSes.
public sealed class UpdatePolicyStore(string directory,
    Func<byte[], string, byte[]> protect, Func<byte[], string, byte[]> unprotect)
{
    private const int MaxStateBytes = 16384;

    private string PathFor(string channel, string suffix = "")
    {
        if (channel is not ("stable" or "preview")) throw new InvalidDataException("Unknown update channel.");
        Directory.CreateDirectory(directory);
        return Path.Combine(directory, channel + suffix + ".dat");
    }

    private static FileStream Lock(string path) =>
        new(path + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    private KnownUpdatePolicy? Read(string path, string channel, FileStream guard)
    {
        if (!File.Exists(path))
        {
            if (guard.Length != 0) throw new InvalidDataException("Protected update policy is missing.");
            return null;
        }
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (file.Length is <= 0 or > MaxStateBytes) throw new InvalidDataException("Invalid protected policy size.");
        var bytes = new byte[(int)file.Length];
        file.ReadExactly(bytes);
        var value = JsonSerializer.Deserialize<KnownUpdatePolicy>(unprotect(bytes, channel))
            ?? throw new InvalidDataException("Invalid protected policy.");
        value.Validate();
        return value;
    }

    private static void MarkInitialized(FileStream guard)
    {
        if (guard.Length != 0) return;
        guard.WriteByte(1);
        guard.Flush(flushToDisk: true);
    }

    private void Write(string path, string channel, KnownUpdatePolicy state)
    {
        var bytes = protect(JsonSerializer.SerializeToUtf8Bytes(state), channel);
        if (bytes.Length is <= 0 or > MaxStateBytes) throw new InvalidDataException("Invalid protected policy size.");
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                file.Write(bytes);
                file.Flush(flushToDisk: true);
            }
            File.Move(temporary, path, overwrite: true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    public KnownUpdatePolicy? Load(string channel)
    {
        using var guard = Lock(PathFor(channel));
        var states = ReadAll(channel, guard).Values;
        return channel == "stable"
            ? states.MaxBy(value => (KnownUpdatePolicy.Floor(value.Minimum), UpdateVersion.Parse(value.Version)))
            : states.MaxBy(value => UpdateVersion.Parse(value.Version));
    }

    // The legacy lock and DPAPI entropy remain valid for deployed x64 clients.
    private Dictionary<string, KnownUpdatePolicy> ReadAll(string channel, FileStream guard)
    {
        var states = new Dictionary<string, KnownUpdatePolicy>(StringComparer.Ordinal);
        foreach (var distribution in WindowsDistribution.All.Values)
        {
            string suffix = distribution.Suffix;
            string path = PathFor(channel, suffix);
            if (suffix.Length != 0 && !File.Exists(path) && !File.Exists(path + ".lock")) continue;
            using var architectureGuard = suffix.Length == 0 ? null : Lock(path);
            var state = Read(path, channel + suffix, architectureGuard ?? guard);
            if (state is null) continue;
            states.Add(suffix, state);
            MarkInitialized(architectureGuard ?? guard);
        }
        return states;
    }

    private static void CheckHistory(string channel, KnownUpdatePolicy observed, string suffix,
        Dictionary<string, KnownUpdatePolicy> states)
    {
        foreach (var (previousSuffix, previous) in states)
        {
            int order = UpdateVersion.Parse(observed.Version).CompareTo(UpdateVersion.Parse(previous.Version));
            if (order < 0 || (channel == "stable" && KnownUpdatePolicy.Floor(observed.Minimum).CompareTo(KnownUpdatePolicy.Floor(previous.Minimum)) < 0) ||
                (order == 0 && (observed.Policy != previous.Policy || observed.Minimum != previous.Minimum ||
                    (suffix == previousSuffix && observed != previous))))
                throw new InvalidDataException("Update policy rollback or version reuse detected.");
        }
    }

    internal void Observe(string channel, KnownUpdatePolicy observed, string suffix = "")
    {
        observed.Validate();
        using var guard = Lock(PathFor(channel));
        var states = ReadAll(channel, guard);
        CheckHistory(channel, observed, suffix, states);
        if (states.GetValueOrDefault(suffix) == observed) return;
        var path = PathFor(channel, suffix);
        using var architectureGuard = suffix.Length == 0 ? null : Lock(path);
        Write(path, channel + suffix, observed);
        MarkInitialized(architectureGuard ?? guard);
    }

    internal void AssertCurrent(string channel, KnownUpdatePolicy expected, string suffix = "")
    {
        using var guard = Lock(PathFor(channel));
        var states = ReadAll(channel, guard);
        if (states.GetValueOrDefault(suffix) != expected)
            throw new InvalidDataException("Update policy changed since verification.");
        CheckHistory(channel, expected, suffix, states);
    }
}
