using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;

internal static class DistributionInspection
{
    public static void Run(string assemblyPath)
    {
        using var stream = File.OpenRead(assemblyPath);
        using var pe = new PEReader(stream);
        var metadata = pe.GetMetadataReader();
        var names = metadata.TypeDefinitions.Select(handle =>
        {
            var type = metadata.GetTypeDefinition(handle);
            return metadata.GetString(type.Namespace) + "." + metadata.GetString(type.Name);
        }).ToHashSet(StringComparer.Ordinal);
        foreach (var required in new[] { "azarSkip.UI.GuestSessionWindow", "azarSkip.UI.Core.GuestSessionClient", "azarSkip.UI.Core.AuthenticatedUpdates", "azarSkip.UI.Core.UpdatePolicyStore" })
            if (!names.Contains(required)) throw new InvalidDataException("Missing distribution type: " + required);
        foreach (var forbidden in new[] {
            "azarSkip.UI.MainWindow", "azarSkip.UI.ConfirmDialog", "azarSkip.UI.UpdateProgressWindow",
            "azarSkip.UI.Core.CredentialManager", "azarSkip.UI.Core.FluentDialog", "azarSkip.UI.Core.SkipClient",
            "azarSkip.UI.Core.UpdateChecker", "azarSkip.UI.Core.WebSocketClient"
        })
            if (names.Contains(forbidden)) throw new InvalidDataException("Legacy type in distribution: " + forbidden);
        if (names.Any(name => name.StartsWith("azarSkip.UI.ViewModels.", StringComparison.Ordinal) ||
                              name.StartsWith("azarSkip.UI.Converters.", StringComparison.Ordinal)))
            throw new InvalidDataException("Legacy namespace in distribution.");
        var references = metadata.AssemblyReferences.Select(handle => metadata.GetString(metadata.GetAssemblyReference(handle).Name));
        if (references.Contains("CommunityToolkit.Mvvm"))
            throw new InvalidDataException("Legacy MVVM dependency in distribution.");
        Console.WriteLine("PASS: published v2 assembly includes session and verified updater, excludes legacy windows, transport, credentials and updater.");
    }
}
