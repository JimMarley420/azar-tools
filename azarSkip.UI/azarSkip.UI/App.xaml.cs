using System.Windows;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if (e.Args.FirstOrDefault() == "--update-host")
        {
            if (e.Args.Length != 6 || !Guid.TryParseExact(e.Args[1], "N", out var id) ||
                !int.TryParse(e.Args[2], out var parentId))
            {
                Shutdown(1);
                return;
            }

            MainWindow = new UpdateProgressWindow(id, parentId, e.Args[3], e.Args[4], e.Args[5]);
        }
        else
        {
            MainWindow = new GuestSessionWindow();
            if (e.Args.Length == 3 && e.Args[0] == "--cleanup-update" &&
                Guid.TryParseExact(e.Args[1], "N", out var updateId) &&
                int.TryParse(e.Args[2], out var hostId))
                _ = UpdateHost.CleanupAfterExitAsync(updateId, hostId);
        }
        MainWindow.Show();
    }
}
