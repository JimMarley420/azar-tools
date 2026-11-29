using System.Diagnostics;
using System.Windows;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class UpdateConfirmationWindow : Window
{
    private readonly string _releaseUrl;
    private readonly string _language;

    public bool SkipVersion { get; private set; }

    public UpdateConfirmationWindow(Window owner, string language, string installed,
        AuthenticatedUpdates.VerifiedUpdate available, bool required)
    {
        InitializeComponent();
        Owner = owner;
        _language = language;
        Language = System.Windows.Markup.XmlLanguage.GetLanguage(SessionLanguage.Normalize(language));
        Title = L("updates");
        foreach (var key in new[] { "Canvas", "RailBrush", "Surface", "Line", "Ink", "Muted", "Accent", "AccentInk", "Hover", "Online", "Warning", "Disabled" })
            Resources[key] = owner.FindResource(key);
        foreach (var key in SessionLanguage.Keys) Resources["L_" + key] = L(key);
        NotesText.Text = string.IsNullOrWhiteSpace(available.ReleaseNotes) ? L("notesMissing") : available.ReleaseNotes;
        PackageText.Text = string.Format(Language.GetSpecificCulture(), L("updatePackage"), available.Size / 1_000_000d);
        InstalledText.Text = installed;
        AvailableText.Text = available.Version.ToString();
        var channel = L(available.Channel == "preview" ? "previewRelease" : "stableRelease");
        var policy = L((required ? "required" : available.Policy) switch
        {
            "required" => "updateRequired",
            "recommended" => "updateRecommended",
            _ => "updateOptional"
        });
        PolicyText.Text = channel + " · " + policy;
        PolicyText.Foreground = (System.Windows.Media.Brush)FindResource(
            required || available.Channel == "preview" || available.Policy != "optional" ? "Warning" : "Muted");
        MinimumText.Text = string.Format(L("updateMinimum"), available.MinimumSupportedVersion);
        MinimumText.Visibility = available.MinimumSupportedVersion == "0.0.0" ? Visibility.Collapsed : Visibility.Visible;
        _releaseUrl = "https://github.com/JimMarley420/azar-tools/releases/tag/v" + available.Version;
        SkipButton.Visibility = !required && available.Channel == "stable" && available.Policy == "optional"
            ? Visibility.Visible : Visibility.Collapsed;
        LaterButton.Content = L(required ? "updateExit" :
            available.Channel == "stable" && available.Policy == "recommended" ? "updateRemind" : "updateLater");
        Loaded += (_, _) => LaterButton.Focus();
    }

    private void ReleaseLayout_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        bool narrow = e.NewSize.Width < 520;
        DetailColumn.Width = narrow ? new GridLength(0) : new GridLength(2, GridUnitType.Star);
        System.Windows.Controls.Grid.SetColumn(ReleaseDetails, narrow ? 0 : 1);
        System.Windows.Controls.Grid.SetRow(ReleaseDetails, narrow ? 1 : 0);
        ReleaseDetails.Margin = narrow ? new Thickness(0, 14, 0, 0) : new Thickness(16, 0, 0, 0);
    }

    private string L(string key) => SessionLanguage.Text(_language, key);

    private void ReleaseNotes_Click(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo(_releaseUrl) { UseShellExecute = true }); }
        catch (Exception) { NotesFeedback.Text = L("browserError"); }
    }

    private void Skip_Click(object sender, RoutedEventArgs e)
    {
        SkipVersion = true;
        DialogResult = false;
    }

    private void Install_Click(object sender, RoutedEventArgs e) => DialogResult = true;
}
