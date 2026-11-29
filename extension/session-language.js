// v2 interface strings. Protocol identifiers are not translated.
const SessionLanguage = (() => {
  const strings = {
    country: ['Changer de pays', 'Change country'],
  "updateAvailable": ["Mise à jour disponible","Update available"],
  "updateDownload": ["Télécharger le ZIP","Download ZIP"],
  "updateLater": ["Plus tard","Later"],
  "updateDetails": ["Installation et notes de version","Installation and release notes"],
  "updateInstall": ["Terminez la session, sauvegardez le dossier de l’extension, extrayez le ZIP dans ce dossier en remplaçant les fichiers, puis rechargez l’extension depuis le navigateur.","End the session, back up the extension directory, extract the ZIP into that directory replacing the files, then reload the extension in your browser."],
  "updateNotes": ["Notes de version","Release notes"],
  "overlayTitle": ["Overlay OBS","OBS overlay"],
  "overlayConsent": ["Affichez un signal discret dans OBS. Informez les personnes concernées avant de l’activer. Aucun flash intense ou répété.","Display a discreet cue in OBS. Inform those affected before enabling it. No intense or repeated flashes."],
  "overlayEnable": ["Créer une source OBS","Create OBS source"],
  "overlayStop": ["Désactiver","Disable"],
  "overlayHint": ["Ajoutez le lien comme source navigateur dans OBS. Le lien est à usage unique et expire après cinq minutes.","Add the link as a browser source in OBS. The single-use link expires after five minutes."],
  "overlayCopy": ["Copier le lien privé","Copy private link"],
  "overlayCue": ["Signal visuel","Visual cue"],
  "overlayCreating": ["Création de la source…","Creating source…"],
  "overlayWaiting": ["En attente de la source OBS.","Waiting for OBS source."],
  "overlayConnected": ["Source OBS connectée.","OBS source connected."],
  "overlayStopping": ["Désactivation…","Disabling…"],
  "overlayEnded": ["Source terminée. Créez un nouveau lien si nécessaire.","Source ended. Create a new link if needed."],
  "overlayCopied": ["Lien privé copié.","Private link copied."],
  "overlaySent": ["Signal transmis à OBS.","Cue sent to OBS."],
  "overlayRate": ["Attendez dix secondes entre deux signaux.","Wait ten seconds between cues."],
  "overlayFailed": ["Impossible de terminer cette action OBS.","Could not complete this OBS action."],
  "audioTitle": ["Sortie audio de l’onglet","Tab audio output"],
  "audioConsent": ["Modifiez uniquement la sortie locale des médias actuels de l’onglet Azar. Choisissez un périphérique d’écoute privé ; ne transmettez pas le son sans accord.","Change only the local output of the current media in the Azar tab. Choose a private listening device; do not share audio without consent."],
  "audioEnable": ["Choisir une sortie audio","Choose audio output"],
  "audioOutput": ["Périphérique de sortie","Output device"],
  "audioApply": ["Appliquer à l’onglet","Apply to tab"],
  "audioStop": ["Rétablir la sortie initiale","Restore original output"],
  "audioListing": ["Recherche des sorties…","Finding outputs…"],
  "audioChoose": ["Sélectionner une sortie","Select an output"],
  "audioDefault": ["Sortie système par défaut","System default output"],
  "audioDefaultOnly": ["Seule la sortie par défaut est accessible au navigateur.","Only the default output is accessible to the browser."],
  "audioRouting": ["Changement de sortie…","Changing output…"],
  "audioRouted": ["Sortie appliquée aux médias actuels de l’onglet.","Output applied to current tab media."],
  "audioStopping": ["Rétablissement de la sortie…","Restoring output…"],
  "audioRestored": ["Sortie initiale rétablie.","Original output restored."],
  "audioUnsupported": ["Le navigateur ne permet pas ce routage.","The browser does not support this routing."],
  "audioOutputUnavailable": ["Cette sortie n’est plus disponible.","This output is no longer available."],
  "audioNoMedia": ["Aucun média à router dans cet onglet.","No media to route in this tab."],
  "audioFailed": ["Impossible de modifier la sortie audio.","Could not change audio output."],
  "audioRestoreUnknown": ["Rétablissement non confirmé. Réessayez ou rechargez l’onglet Azar.","Output restoration unconfirmed. Retry or reload the Azar tab."],
  "audioRestoreFailed": ["Rétablissement incomplet. Réessayez ou rechargez l’onglet Azar.","Output restoration incomplete. Retry or reload the Azar tab."],
  "spotifyTrack": ["Proposition de morceau","Track request"],
  "spotifySearch": ["Rechercher sur Spotify","Search Spotify"],
  "spotifySelectTrack": ["Sélectionner un morceau","Select a track"],
  "spotifyResults": ["Résultats Spotify","Spotify results"],
  "spotifyOpenTrack": ["Ouvrir le morceau sur Spotify","Open track on Spotify"],
  "spotifyQueue": ["Ajouter à la file","Add to queue"],
  "spotifyQueued": ["Ajout accepté par Spotify.","Queue request accepted by Spotify."],
  "spotifyNoTracks": ["Aucun morceau disponible.","No available tracks."],
  "spotifyAllowRequests": ["Demandes Spotify","Spotify requests"],
  "spotifyRequestTitle": ["Demande Spotify","Spotify request"],
  "spotifyRequestAccept": ["Accepter","Accept"],
  "spotifyRequestRefuse": ["Refuser","Decline"],
  "spotifyRequestGone": ["Cette demande n’est plus disponible.","This request is no longer available."],
  "spotifyRequestUnavailable": ["Lecteur connecté. Demandes invité indisponibles.","Player connected. Guest requests unavailable."],
  "spotifyClient": ["Identifiant client Spotify","Spotify client ID"],
  "spotifyRedirect": ["URI de redirection à enregistrer dans Spotify","Redirect URI to register with Spotify"],
  "spotifyHint": ["Contrôlez votre lecteur Spotify et choisissez quels invités peuvent envoyer des demandes.","Control your Spotify player and choose which guests can send requests."],
  "spotifyConnect": ["Connecter Spotify","Connect Spotify"],
  "spotifyDisconnect": ["Déconnecter","Disconnect"],
  "spotifyPrevious": ["Précédent","Previous"],
  "spotifyPlay": ["Lecture","Play"],
  "spotifyPause": ["Pause","Pause"],
  "spotifyNext": ["Suivant","Next"],
  "spotifyConnected": ["Spotify connecté pour cette session.","Spotify connected for this session."],
  "spotifySent": ["Commande acceptée par Spotify.","Command accepted by Spotify."],
  "spotify_client": ["Identifiant client invalide.","Invalid client ID."],
  "spotify_permission": ["Permissions Spotify refusées.","Spotify permissions denied."],
  "spotify_expired": ["Connexion Spotify expirée. Reconnectez le compte.","Spotify connection expired. Reconnect your account."],
  "spotify_forbidden": ["Spotify a refusé cette commande. Vérifiez votre accès Premium et les autorisations.","Spotify refused this command. Check Premium access and permissions."],
  "spotify_device": ["Aucun lecteur Spotify actif.","No active Spotify player."],
  "spotify_rate": ["Limite Spotify atteinte. Réessayez plus tard.","Spotify rate limit reached. Try again later."],
  "spotifyError": ["Connexion ou commande Spotify impossible.","Spotify connection or command failed."],
  "speechEnable": ["Lecture vocale locale", "Local speech playback"],
  "speechHint": ["Lecture manuelle des messages privés, avec une voix installée sur votre appareil.", "Manually read private messages with a voice installed on your device."],
  "speechRead": ["Lire à voix haute", "Read aloud"],
  "speechStop": ["Arrêter la lecture", "Stop playback"],
  "speechNoVoice": ["Aucune voix locale disponible dans cette langue.", "No local voice available in this language."],
  "speechError": ["Lecture vocale indisponible.", "Speech playback unavailable."],
  "invalidEndpoint": ["Adresse du serveur invalide.", "Invalid server address."],
  "allowMessage": ["Messages privés (hôte uniquement)", "Private messages (host only)"],
  "privateMessage": ["Message privé", "Private message"],
  "dismissMessage": ["Effacer", "Clear"],
  "offline": [
    "Hors ligne",
    "Offline"
  ],
  "yourSession": [
    "Votre session",
    "Your session"
  ],
  "start": [
    "Démarrer",
    "Start"
  ],
  "unreachable": [
    "Serveur injoignable.",
    "Server unreachable."
  ],
  "connecting": [
    "Connexion…",
    "Connecting…"
  ],
  "reconnecting": [
    "Reconnexion…",
    "Reconnecting…"
  ],
  "paused": [
    "Contrôle suspendu",
    "Control paused"
  ],
  "active": [
    "Session active",
    "Active session"
  ],
  "connected": [
    "Connecté",
    "Connected"
  ],
  "language": [
    "Langue",
    "Language"
  ],
  "launcherIntro": [
    "Invitez des personnes de confiance à contrôler votre session.",
    "Invite people you trust to control your session."
  ],
  "checkingTab": [
    "Vérification de l’onglet…",
    "Checking tab…"
  ],
  "openSession": [
    "Ouvrir la session",
    "Open session"
  ],
  "keepOpen": [
    "Gardez la page de session ouverte pendant le partage.",
    "Keep the session page open while sharing."
  ],
  "settingsTitle": ["Paramètres", "Settings"],
  "advancedSettings": [
    "Paramètres avancés",
    "Advanced settings"
  ],
  "openAzar": [
    "Ouvrez un onglet Azar, puis revenez ici.",
    "Open an Azar tab, then return here."
  ],
  "tabSelectedDot": [
    "Onglet Azar sélectionné.",
    "Azar tab selected."
  ],
  "tabCheckError": [
    "Impossible de vérifier cet onglet.",
    "Could not check this tab."
  ],
  "openSessionError": [
    "Impossible d’ouvrir la session. Réessayez.",
    "Could not open session. Try again."
  ],
  "hostIntro": [
    "Vous choisissez qui peut agir sur votre onglet Azar et quelles commandes sont autorisées.",
    "Choose who can control your Azar tab and which commands they can use."
  ],
  "connection": [
    "Connexion",
    "Connection"
  ],
  "createIntro": [
    "Créez une session pour inviter vos proches. Gardez cette page ouverte.",
    "Create a session to invite your friends. Keep this page open."
  ],
  "create": [
    "Créer la session",
    "Create session"
  ],
  "pause": [
    "Suspendre le contrôle",
    "Pause control"
  ],
  "end": [
    "Terminer la session",
    "End session"
  ],
  "serverAddress": [
    "Adresse du serveur",
    "Server address"
  ],
  "hostRelayHint": [
    "Le serveur Azar Remote est sélectionné par défaut. Modifiez cette adresse pour utiliser un autre relais.",
    "The Azar Remote server is selected by default. Change this address to use another relay."
  ],
  "inviteSomeone": [
    "Inviter quelqu’un",
    "Invite someone"
  ],
  "inviteHint": [
    "Chaque invitation est valable pour une seule connexion. Partagez-la en privé.",
    "Each invitation is valid for one join. Share it privately."
  ],
  "generateInvite": [
    "Générer une invitation",
    "Generate invitation"
  ],
  "inviteCode": [
    "Code d’invitation",
    "Invitation code"
  ],
  "copyCode": [
    "Copier le code",
    "Copy code"
  ],
  "show": [
    "Afficher",
    "Show"
  ],
  "guestsPermissions": [
    "Invités et permissions",
    "Guests and permissions"
  ],
  "newGuestHint": [
    "Les nouveaux invités n’ont aucune permission. Les changements s’appliquent individuellement.",
    "New guests have no permissions. Changes apply individually."
  ],
  "noGuests": [
    "Aucun invité pour le moment.",
    "No guests yet."
  ],
  "next": [
    "Conversation suivante",
    "Next conversation"
  ],
  "quit": [
    "Quitter",
    "End"
  ],
  "disconnected": [
    "Connexion perdue.",
    "Connection lost."
  ],
  "sessionExpired": [
    "La session a expiré. Créez une nouvelle session.",
    "The session expired. Create a new session."
  ],
  "connectTimeout": [
    "Le serveur ne répond pas.",
    "The server is not responding."
  ],
  "requestTimeout": [
    "Le serveur n’a pas confirmé l’action.",
    "The server did not confirm the action."
  ],
  "capacity": [
    "La limite de la session est atteinte.",
    "The session limit has been reached."
  ],
  "sessionClosed": [
    "Session terminée.",
    "Session ended."
  ],
  "accessRevoked": [
    "Accès révoqué.",
    "Access revoked."
  ],
  "targetUnavailable": [
    "Ouvrez cette page depuis un onglet Azar.",
    "Open this page from an Azar tab."
  ],
  "retry": [
    "Action impossible. Réessayez.",
    "Action unavailable. Try again."
  ],
  "exclude": [
    "Exclure de la session",
    "Remove from session"
  ],
  "onlineSuffix": [
    " en ligne",
    " online"
  ],
  "guestPrefix": [
    "Invité ",
    "Guest "
  ],
  "closing": [
    "Fermeture…",
    "Closing…"
  ],
  "localStopped": [
    "Le contrôle local est arrêté.",
    "Local control has stopped."
  ],
  "noReplay": [
    "Les commandes ne sont pas transmises pendant la reconnexion.",
    "Commands are not sent while reconnecting."
  ],
  "keepHostOpen": [
    "Gardez cette page ouverte. Vous pouvez arrêter le contrôle à tout moment.",
    "Keep this page open. You can stop control at any time."
  ],
  "resumeControl": [
    "Réactiver le contrôle",
    "Resume control"
  ],
  "confirmPause": [
    "Confirmer la suspension",
    "Confirm pause"
  ],
  "tabDisconnected": [
    "Onglet déconnecté",
    "Tab disconnected"
  ],
  "tabLost": [
    "Onglet Azar déconnecté. Rouvrez la session depuis l’extension.",
    "Azar tab disconnected. Reopen the session from the extension."
  ],
  "commandReceived": [
    "Commande reçue par l’onglet : ",
    "Command received by tab: "
  ],
  "commandFailed": [
    "Commande non exécutée.",
    "Command not executed."
  ],
  "validUntil": [
    "Valable jusqu’à ",
    "Valid until "
  ],
  "copied": [
    "Code copié.",
    "Code copied."
  ],
  "hide": [
    "Masquer",
    "Hide"
  ],
  "tabSelected": [
    "Onglet Azar sélectionné",
    "Azar tab selected"
  ],
  "tabUnavailable": [
    "Onglet indisponible",
    "Tab unavailable"
  ],
  "languageHint": [
    "La langue s’applique aux nouvelles pages de session.",
    "Language applies to newly opened session pages."
  ],
  "languageSaveError": [
    "Impossible d’enregistrer la langue.",
    "Could not save language."
  ]
};
  const normalize = value => value === 'en' ? 'en' : 'fr';
  const text = (language, key) => {
    if (!Object.hasOwn(strings, key)) throw new Error('Unknown translation: ' + key);
    return strings[key][normalize(language) === 'en' ? 1 : 0];
  };
  async function load() {
    try {
      return normalize((await chrome.storage.local.get('v2Language')).v2Language);
    } catch {
      return 'fr';
    }
  }
  function apply(language) {
    document.documentElement.lang = normalize(language);
    for (const element of document.querySelectorAll('[data-i18n]')) {
      element.textContent = text(language, element.dataset.i18n);
    }
  }
  return { normalize, text, load, apply };
})();
