using System.Windows;

namespace azarSkip.UI;

public partial class App : Application
{
    private SingleInstance? _instance;

    protected override void OnStartup(StartupEventArgs e)
    {
        _instance = new SingleInstance();
        if (!_instance.TryAcquire())
        {
            if (_instance.Redirect())
            {
                Shutdown();
                return;
            }

            // The previous owner may have exited during the redirect.
            if (!_instance.TryAcquire())
            {
                Shutdown(1);
                return;
            }
        }

        base.OnStartup(e);
        MainWindow = new GuestSessionWindow();
        _instance.Listen(Dispatcher, () => SingleInstance.Activate(MainWindow));
        MainWindow.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _instance?.Dispose();
        base.OnExit(e);
    }
}
