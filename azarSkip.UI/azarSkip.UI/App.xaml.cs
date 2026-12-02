using System.Windows;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class App : Application
{
    private SingleInstance? _instance;

    protected override void OnStartup(StartupEventArgs e)
    {
        if (e.Args.FirstOrDefault() == "--update-host")
        {
            if (e.Args.Length != 6 || !Guid.TryParseExact(e.Args[1], "N", out var id) ||
                !int.TryParse(e.Args[2], out var parentId))
            {
                Shutdown(1);
                return;
            }

            if (!AcquireInstance(updateHost: true)) return;
            base.OnStartup(e);
            MainWindow = new UpdateProgressWindow(id, parentId, e.Args[3], e.Args[4], e.Args[5]);
            _instance!.Listen(Dispatcher, () => SingleInstance.Activate(MainWindow));
            MainWindow.Show();
            return;
        }

        Guid updateId = default;
        int hostId = 0;
        bool restarting = e.Args.Length == 3 && e.Args[0] == "--cleanup-update" &&
            Guid.TryParseExact(e.Args[1], "N", out updateId) &&
            int.TryParse(e.Args[2], out hostId);

        // A normal launch during an update should activate the progress window.
        // The verified restart must be able to start while its update host exits.
        if (!restarting)
        {
            using var update = new SingleInstance(updateHost: true);
            if (!update.TryAcquire())
            {
                if (update.Redirect())
                {
                    Shutdown();
                    return;
                }
                if (!update.TryAcquire())
                {
                    Shutdown(1);
                    return;
                }
            }
        }

        if (!AcquireInstance(updateHost: false)) return;
        base.OnStartup(e);
        MainWindow = new GuestSessionWindow();
        _instance!.Listen(Dispatcher, () =>
        {
            // The old window is deliberately hidden during the update handoff.
            if (MainWindow.IsVisible) SingleInstance.Activate(MainWindow);
        });
        MainWindow.Show();
        if (restarting) _ = UpdateHost.CleanupAfterExitAsync(updateId, hostId);
    }

    private bool AcquireInstance(bool updateHost)
    {
        _instance = new SingleInstance(updateHost);
        if (_instance.TryAcquire()) return true;
        if (_instance.Redirect())
        {
            Shutdown();
            return false;
        }
        if (_instance.TryAcquire()) return true;
        Shutdown(1);
        return false;
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _instance?.Dispose();
        base.OnExit(e);
    }
}
