namespace azarSkip.UI.Core;

public sealed record SessionPresentation(
    string Status, string Tone, bool ShowJoin, bool ShowWaiting, bool ShowControls,
    string Host, string Permission, string Detail, string Hint)
{
    public static SessionPresentation From(GuestState state)
    {
        if (state.Status == "idle")
            return new("Hors ligne", "muted", true, false, false, "", "", "", "");
        if (state.Status == "connecting")
            return new("Connexion…", "warning", false, true, false, "", "", "", "");
        if (state.Session is not { } session)
            return new("Reconnexion…", "warning", false, true, false, "", "", "", "");

        var connected = session.Members.Any(m => m.Role == "host" && m.Connected);
        var guest = session.Members.FirstOrDefault(m => m.Id == state.MemberId && m.Role == "guest");
        var count = new[] { "next", "start", "stop" }.Count(action => guest?.Capabilities.Contains(action) == true);
        var status = state.Status != "active" ? "Reconnexion…" : !connected ? "Hôte hors ligne" :
            session.Paused ? "Contrôle suspendu" : "Session active";
        var tone = state.Status == "active" && connected && !session.Paused ? "online" : "warning";
        var host = state.Status != "active" ? "État en attente" : connected ? "Connecté" : "Hors ligne";
        var permission = count == 0 ? "En attente des autorisations de l’hôte." :
            count == 1 ? "1 commande autorisée." : $"{count} commandes autorisées.";
        var hint = state.Status != "active" ? "Les commandes restent indisponibles pendant la reconnexion." :
            !connected ? "Attendez le retour de l’hôte." : session.Paused ? "L’hôte a suspendu le contrôle." :
            count == 0 ? "L’hôte doit vous autoriser à utiliser les commandes." :
            "Seules les commandes autorisées sont disponibles.";
        var members = session.Members.Length;
        var detail = members == 1 ? "1 participant" : $"{members} participants";
        return new(status, tone, false, false, true, host, permission, detail, hint);
    }
}
