using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace azarSkip.UI.Core;

internal sealed record WindowsDistribution([property: JsonPropertyName("rid")] string Runtime,
    [property: JsonPropertyName("suffix")] string Suffix,
    [property: JsonPropertyName("machine")] string Machine)
{
    internal static readonly IReadOnlyDictionary<string, WindowsDistribution> All = Read();

    private static Dictionary<string, WindowsDistribution> Read()
    {
        using var stream = typeof(WindowsDistribution).Assembly.GetManifestResourceStream("AzarRemote.architectures.json")
            ?? throw new InvalidDataException("Missing distribution configuration.");
        return JsonSerializer.Deserialize<Dictionary<string, WindowsDistribution>>(stream)
            ?? throw new InvalidDataException("Invalid distribution configuration.");
    }

    internal static WindowsDistribution For(Architecture architecture) =>
        All.TryGetValue(architecture.ToString().ToLowerInvariant(), out var distribution) ? distribution :
            throw new PlatformNotSupportedException($"Unsupported Windows process architecture: {architecture}");

    internal string Product => "AzarRemote-" + Runtime;
    internal string Manifest(string channel) => channel + Suffix + ".json";
    internal string Installer(UpdateVersion version) => $"AzarRemote-{version}-Setup{Suffix}.exe";
}
