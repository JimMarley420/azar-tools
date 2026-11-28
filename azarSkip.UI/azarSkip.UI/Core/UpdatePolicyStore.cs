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

    private string PathFor(string channel)
    {
        if (channel is not ("stable" or "preview")) throw new InvalidDataException("Unknown update channel.");
        Directory.CreateDirectory(directory);
        return Path.Combine(directory, channel + ".dat");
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
        var path = PathFor(channel);
        using var guard = Lock(path);
        var state = Read(path, channel, guard);
        if (state is not null) MarkInitialized(guard);
        return state;
    }

    internal void Observe(string channel, KnownUpdatePolicy observed)
    {
        observed.Validate();
        var path = PathFor(channel);
        using var guard = Lock(path);
        var previous = Read(path, channel, guard);
        if (previous is not null)
        {
            int order = UpdateVersion.Parse(observed.Version).CompareTo(UpdateVersion.Parse(previous.Version));
            if (order < 0 || (channel == "stable" && KnownUpdatePolicy.Floor(observed.Minimum).CompareTo(KnownUpdatePolicy.Floor(previous.Minimum)) < 0) ||
                (order == 0 && observed != previous))
                throw new InvalidDataException("Update policy rollback or version reuse detected.");
        }
        if (observed != previous) Write(path, channel, observed);
        MarkInitialized(guard);
    }

    internal void AssertCurrent(string channel, KnownUpdatePolicy expected)
    {
        var path = PathFor(channel);
        using var guard = Lock(path);
        if (Read(path, channel, guard) != expected)
            throw new InvalidDataException("Update policy changed since verification.");
    }
}
