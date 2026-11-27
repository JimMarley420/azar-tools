using System.ComponentModel;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using azarSkip.UI.Core;

namespace azarSkip.UI;

public partial class GuestSessionWindow : Window
{
    private GuestSessionClient? _client;
    private CancellationTokenSource? _lifetime;
    private Task? _run;
    private bool _busy;
    private bool _leaving;
    private bool _closing;
    private bool _canClose;

    public GuestSessionWindow() { InitializeComponent(); }

    private async void Join_Click(object sender, RoutedEventArgs e)
    {
        if (_run is not null || _closing) return;
        var token = InvitationBox.Password.Trim();
        if (!Regex.IsMatch(token, "^[a-f0-9]{64}$"))
        {
            FeedbackText.Text = "Invitation invalide.";
            return;
        }
        GuestSessionClient client;
        try { client = new GuestSessionClient(EndpointBox.Text.Trim()); }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); return; }

        _client = client;
        var lifetime = new CancellationTokenSource();
        _lifetime = lifetime;
        client.StateChanged += state => Dispatcher.BeginInvoke(() =>
        {
            if (_client == client && !_canClose) Render(state);
        });
        InvitationBox.Clear();
        FeedbackText.Text = "";
        Render(new("connecting"));
        var run = Task.Run(() => client.RunAsync(token, lifetime.Token));
        _run = run;
        try { await run; }
        catch (Exception) { FeedbackText.Text = "Connexion interrompue."; }
        finally
        {
            if (_client == client)
            {
                _run = null;
                _client = null;
                _lifetime = null;
                lifetime.Dispose();
                Render(client.State);
            }
        }
    }

    private async void Command_Click(object sender, RoutedEventArgs e)
    {
        if (_busy || _leaving || _closing || _client is not { } client || sender is not Button { Tag: string action }) return;
        _busy = true;
        FeedbackText.Text = "";
        Render(client.State);
        try
        {
            await client.CommandAsync(action);
            FeedbackText.Text = "Commande transmise au relais.";
        }
        catch (SessionProtocolException ex) { FeedbackText.Text = ErrorText(ex.Message); }
        catch (Exception) { FeedbackText.Text = "Transmission non confirmée. Réessayez manuellement."; }
        finally { _busy = false; Render(_client?.State ?? new("idle")); }
    }

    private async void Leave_Click(object sender, RoutedEventArgs e) => await LeaveAsync();

    private async Task LeaveAsync()
    {
        if (_client is not { } client || _lifetime is not { } lifetime) return;
        if (_leaving) { if (_run is { } pending) await pending; return; }
        _leaving = true;
        Render(client.State);
        try { await client.LeaveAsync(); }
        catch (Exception) { FeedbackText.Text = "Déconnexion locale ; le serveur peut conserver brièvement la session."; }
        finally { if (_lifetime == lifetime) lifetime.Cancel(); }
        try { if (_run is { } run) await run; }
        catch (Exception) { FeedbackText.Text = "Connexion interrompue."; }
        finally { _leaving = false; Render(_client?.State ?? client.State); }
    }

    protected override async void OnClosing(CancelEventArgs e)
    {
        if (_canClose) { base.OnClosing(e); return; }
        if (_run is null) { base.OnClosing(e); return; }
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        try { await LeaveAsync(); }
        finally { _canClose = true; Close(); }
    }

    private void Render(GuestState state)
    {
        var idle = state.Status == "idle";
        JoinButton.IsEnabled = idle && _run is null && !_leaving && !_closing;
        EndpointBox.IsEnabled = idle && !_closing;
        InvitationBox.IsEnabled = idle && !_closing;
        LeaveButton.IsEnabled = !idle && !_leaving && !_closing;
        NextButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("next");
        StartButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("start");
        StopButton.IsEnabled = !_busy && !_leaving && !_closing && state.CanCommand("stop");
        StatusText.Text = state.Error is { } error ? ErrorText(error) : state.Status switch
        {
            "connecting" => "Connexion…",
            "reconnecting" => "Reconnexion…",
            "active" when state.Session?.Paused == true => "Contrôle suspendu par l’hôte",
            "active" when state.Session?.Members.Any(m => m.Role == "host" && m.Connected) != true => "Hôte hors ligne",
            "active" => "Session active",
            _ => "Hors ligne"
        };
        PermissionText.Text = state.Status == "active" && state.Session?.Paused == false &&
            !new[] { "next", "start", "stop" }.Any(state.CanCommand)
            ? "En attente des autorisations de l’hôte." : "";
    }

    private static string ErrorText(string code) => code switch
    {
        "invalid_endpoint" => "Adresse du serveur invalide.",
        "invalid_invite" => "Invitation invalide ou expirée.",
        "host_unavailable" => "Hôte hors ligne.",
        "forbidden" => "Action non autorisée.",
        "paused" => "Contrôle suspendu par l’hôte.",
        "revoked" => "L’hôte a révoqué votre accès.",
        "session_closed" => "La session est terminée.",
        "resume_expired" => "Reconnexion impossible. Demandez une nouvelle invitation.",
        "connection_failed" => "Serveur injoignable.",
        "request_interrupted" => "Transmission non confirmée. Ne pas rejouer automatiquement.",
        "capacity" => "Session complète.",
        _ => "Action impossible."
    };
}
