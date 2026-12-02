using System.IO;
using System.Text.Json;

namespace azarSkip.UI.Core;

public sealed record SessionPreferences(bool AlwaysOnTop = false, string Language = "fr", string Theme = "dark",
    string? SkippedUpdate = null, string? RemindedUpdate = null, DateTimeOffset? RemindAfter = null, bool IncludeTestReleases = false)
{
    internal bool SuppressesUpdate(string version, string policy, DateTimeOffset now) => policy switch
    {
        "optional" => SkippedUpdate == version,
        "recommended" => RemindedUpdate == version && RemindAfter is { } until && until > now,
        _ => false
    };

    public static SessionPreferences Load(string path, out bool success)
    {
        try
        {
            var result = JsonSerializer.Deserialize<SessionPreferences>(File.ReadAllText(path));
            success = result is not null;
            return result is null ? new() : result with
            {
                Language = SessionLanguage.Normalize(result.Language),
                Theme = result.Theme == "light" ? "light" : "dark"
            };
        }
        catch (FileNotFoundException) { success = true; return new(); }
        catch (DirectoryNotFoundException) { success = true; return new(); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            success = false;
            return new();
        }
    }

    public bool TrySave(string path)
    {
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            File.WriteAllText(temporary, JsonSerializer.Serialize(this));
            File.Move(temporary, path, overwrite: true);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        finally
        {
            try { File.Delete(temporary); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // A failed cleanup must not replace the original save result.
            }
        }
    }
}
