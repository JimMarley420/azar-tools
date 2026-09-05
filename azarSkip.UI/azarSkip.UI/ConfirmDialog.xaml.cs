using System.ComponentModel;
using System.Windows;
using Wpf.Ui.Controls;

namespace azarSkip.UI;

public partial class ConfirmDialog : FluentWindow
{
    public bool Result { get; private set; }

    public ConfirmDialog(string message)
    {
        InitializeComponent();
        MessageText.Text = message;
    }

    private void YesButton_Click(object sender, RoutedEventArgs e)
    {
        Result = true;
        Close();
    }

    private void NoButton_Click(object sender, RoutedEventArgs e)
    {
        Result = false;
        Close();
    }

    private void Window_Closing(object? sender, CancelEventArgs e)
    {
    }
}
