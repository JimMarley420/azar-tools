using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using azarSkip.UI.Core;

internal static class DistributionInspection
{
    internal static void CheckPayload(string directory, string architecture, string publicKey)
    {
        var machine = (Machine)Convert.ToUInt16(WindowsDistribution.All[architecture].Machine, 16);
        foreach (var name in new[] { "AzarRemote.exe", "AzarRemote.dll", "coreclr.dll", "clrjit.dll", "hostfxr.dll",
                     "hostpolicy.dll", "wpfgfx_cor3.dll", "PresentationNative_cor3.dll", "PenImc_cor3.dll",
                     "vcruntime140_cor3.dll", "Wpf.Ui.dll" })
            if (!File.Exists(Path.Combine(directory, name))) throw new InvalidDataException("Missing payload file: " + name);

        foreach (var path in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories)
                     .Where(path => Path.GetExtension(path) is ".dll" or ".exe"))
        {
            using var stream = File.OpenRead(path);
            using var pe = new PEReader(stream);
            var header = pe.PEHeaders.CorHeader;
            bool portableIL = header is not null && header.ManagedNativeHeaderDirectory.Size == 0 &&
                (header.Flags & (CorFlags.ILOnly | CorFlags.Requires32Bit)) == CorFlags.ILOnly &&
                pe.PEHeaders.CoffHeader.Machine == Machine.I386;
            if (pe.PEHeaders.CoffHeader.Machine != machine && !portableIL)
                throw new InvalidDataException($"Unexpected PE machine in {path} for {architecture}.");
        }

        string assemblyPath = Path.Combine(directory, "AzarRemote.dll");
        Run(assemblyPath);
        using var assembly = new PEReader(File.OpenRead(assemblyPath));
        var metadata = assembly.GetMetadataReader();
        var keys = new List<string?>();
        foreach (var handle in metadata.GetAssemblyDefinition().GetCustomAttributes())
        {
            var attribute = metadata.GetCustomAttribute(handle);
            if (attribute.Constructor.Kind != HandleKind.MemberReference) continue;
            var parent = metadata.GetMemberReference((MemberReferenceHandle)attribute.Constructor).Parent;
            if (parent.Kind != HandleKind.TypeReference) continue;
            var type = metadata.GetTypeReference((TypeReferenceHandle)parent);
            if (!metadata.StringComparer.Equals(type.Namespace, "System.Reflection") ||
                !metadata.StringComparer.Equals(type.Name, "AssemblyMetadataAttribute")) continue;
            var value = metadata.GetBlobReader(attribute.Value);
            if (value.ReadUInt16() == 1 && value.ReadSerializedString() == "V2UpdatePublicKey")
                keys.Add(value.ReadSerializedString());
        }
        if (keys.Count != 1 || keys[0] != publicKey)
            throw new InvalidDataException("Embedded update key does not match the build configuration.");
        Console.WriteLine($"PASS: {architecture} native and managed payload machines and embedded update trust.");
    }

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
        foreach (var required in new[] { "azarSkip.UI.GuestSessionWindow", "azarSkip.UI.Core.GuestSessionClient", "azarSkip.UI.Core.AuthenticatedUpdates", "azarSkip.UI.Core.UpdatePolicyStore", "azarSkip.UI.UpdateProgressWindow", "azarSkip.UI.Core.UpdateHost" })
            if (!names.Contains(required)) throw new InvalidDataException("Missing distribution type: " + required);
        foreach (var forbidden in new[] {
            "azarSkip.UI.MainWindow", "azarSkip.UI.ConfirmDialog",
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
