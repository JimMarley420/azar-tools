namespace azarSkip.UI.Core;

public sealed record SessionPresentation(
    string Status, string Tone, bool ShowJoin, bool ShowWaiting, bool ShowControls,
    string Host, string Permission, string Detail, string Hint)
{
    public static SessionPresentation From(GuestState state, string language = "fr")
    {
        string L(string key) => SessionLanguage.Text(language, key);
        if (state.Status == "idle")
            return new(L("offline"), "muted", true, false, false, "", "", "", "");
        if (state.Status == "connecting")
            return new(L("connecting"), "warning", false, true, false, "", "", "", "");
        if (state.Session is not { } session)
            return new(L("reconnecting"), "warning", false, true, false, "", "", "", "");

        var connected = session.Members.Any(m => m.Role == "host" && m.Connected);
        var guest = session.Members.FirstOrDefault(m => m.Id == state.MemberId && m.Role == "guest");
        var count = new[] { "next", "start", "stop", "message", "spotify_request", "country" }.Count(action =>
            guest?.Capabilities.Contains(action) == true && (action != "spotify_request" || session.SpotifyReady));
        var status = state.Status != "active" ? L("reconnecting") : !connected ? L("hostOffline") :
            session.Paused ? L("paused") : L("active");
        var tone = state.Status == "active" && connected && !session.Paused ? "online" : "warning";
        var host = state.Status != "active" ? L("pendingState") : connected ? L("connected") : L("offline");
        var permission = count == 0 ? L("waitingPermission") :
            count == 1 ? L("onePermission") : string.Format(L("manyPermissions"), count);
        var hint = state.Status != "active" ? L("reconnectHint") :
            !connected ? L("waitHost") : session.Paused ? L("hostPaused") :
            count == 0 ? L("hostGrant") :
            L("allowedOnly");
        var members = session.Members.Length;
        var detail = members == 1 ? L("oneParticipant") : string.Format(L("manyParticipants"), members);
        return new(status, tone, false, false, true, host, permission, detail, hint);
    }
}
