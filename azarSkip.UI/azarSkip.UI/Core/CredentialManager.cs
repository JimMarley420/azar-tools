using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace azarSkip.UI.Core;

public static class CredentialManager
{
    private static readonly string AppFolder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "AzarRemote");

    private static readonly string PasswordFile = Path.Combine(AppFolder, "cred.dat");

    public static void SavePassword(string password)
    {
        Directory.CreateDirectory(AppFolder);
        var bytes = Encoding.UTF8.GetBytes(password);
        var encrypted = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(PasswordFile, encrypted);
    }

    public static string LoadPassword()
    {
        if (!File.Exists(PasswordFile)) return string.Empty;

        try
        {
            var encrypted = File.ReadAllBytes(PasswordFile);
            var bytes = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(bytes);
        }
        catch
        {
            return string.Empty;
        }
    }

    public static void ClearPassword()
    {
        if (File.Exists(PasswordFile))
            File.Delete(PasswordFile);
    }
}
