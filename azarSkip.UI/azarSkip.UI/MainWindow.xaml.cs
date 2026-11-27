using System.Windows;
using System.Windows.Input;
using azarSkip.UI.Core;
using azarSkip.UI.ViewModels;
using Wpf.Ui.Controls;

namespace azarSkip.UI;

public partial class MainWindow : FluentWindow
{
    private readonly MainViewModel _vm;
    private bool _openingV2;

    public MainWindow()
    {
        InitializeComponent();
        _vm = new MainViewModel();
        DataContext = _vm;

        PasswordBox.Password = _vm.Password;
        PasswordBox.PasswordChanged += (_, _) => _vm.Password = PasswordBox.Password;
        Loaded += OnLoaded;
    }

    private async void OpenV2Session_Click(object sender, RoutedEventArgs e)
    {
        if (_openingV2 || _vm.IsConnecting || _vm.DisconnectCommand.IsRunning) return;
        _openingV2 = true;
        try
        {
            await _vm.DisconnectCommand.ExecuteAsync(null);
            new GuestSessionWindow { Owner = this }.ShowDialog();
        }
        catch (Exception)
        {
            System.Windows.MessageBox.Show(this, "Impossible d’ouvrir la session.", "Azar Remote");
        }
        finally { _openingV2 = false; }
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        await UpdateChecker.CheckAndPromptAsync(this);
    }

    private void FlashButton_PreviewMouseDown(object sender, MouseButtonEventArgs e)
    {
        _vm.FlashMouseDown();
    }

    private void FlashButton_PreviewMouseUp(object sender, MouseButtonEventArgs e)
    {
        _vm.FlashMouseUp();
    }

    private void SpotifySearchBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
            _vm.SpotifySearchCommand.Execute(null);
    }

    private void SpotifyResultsList_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        _vm.SpotifyPlaySelectedCommand.Execute(null);
    }

    private void TtsTextBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
            _vm.SendTtsCommand.Execute(null);
    }

    protected override async void OnClosed(EventArgs e)
    {
        await _vm.OnClosingAsync();
        base.OnClosed(e);
    }
}
