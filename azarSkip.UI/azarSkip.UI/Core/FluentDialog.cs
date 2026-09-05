using System.Windows;
using Wpf.Ui.Controls;

namespace azarSkip.UI.Core;

public static class FluentDialog
{
    public static bool ShowConfirm(Window owner, string message)
    {
        var dialog = new azarSkip.UI.ConfirmDialog(message)
        {
            Owner = owner
        };
        dialog.ShowDialog();
        return dialog.Result;
    }

    public static void ShowError(Window owner, string title, string message)
    {
        var box = new Wpf.Ui.Controls.MessageBox
        {
            Title = title,
            ShowTitle = true,
            Content = message,
            CloseButtonText = "OK",
            MinWidth = 420
        };

        var task = box.ShowDialogAsync();
        task.Wait();
    }
}
