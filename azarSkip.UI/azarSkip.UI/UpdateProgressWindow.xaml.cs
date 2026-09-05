using System.ComponentModel;
using System.Windows;
using Wpf.Ui.Controls;

namespace azarSkip.UI;

public partial class UpdateProgressWindow : FluentWindow
{
    public UpdateProgressWindow()
    {
        InitializeComponent();
    }

    public void UpdateProgress(double percent, string statusText)
    {
        Dispatcher.BeginInvoke(() =>
        {
            DownloadProgress.Value = percent;
            StatusText.Text = statusText;
        });
    }

    private void Window_Closing(object? sender, CancelEventArgs e)
    {
        e.Cancel = true;
        Hide();
    }
}
