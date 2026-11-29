<p align="center"><img src="extension/icons/icon128.png" width="84" alt="Azar Remote"></p>
<h1 align="center">Azar Remote</h1>
<p align="center">Partagez les commandes de votre session Azar avec vos amis.</p>

<p align="center"><a href="README.md">English</a> · <strong>Français</strong></p>
<p align="center">
  <a href="https://github.com/JimMarley420/azar-tools/releases/latest"><img alt="Windows release" src="https://img.shields.io/github/v/release/JimMarley420/azar-tools?filter=v%2A&amp;label=Windows&amp;style=flat-square"></a>
  <a href="https://github.com/JimMarley420/azar-tools/releases"><img alt="Extension release" src="https://img.shields.io/github/v/release/JimMarley420/azar-tools?filter=extension-v%2A&amp;label=Extension&amp;style=flat-square"></a>
  <a href="https://relay-azar.jimmy-marley.space/healthz"><img alt="État du relais" src="https://img.shields.io/website?url=https%3A%2F%2Frelay-azar.jimmy-marley.space%2Fhealthz&amp;label=Relais&amp;up_message=op%C3%A9rationnel&amp;down_message=indisponible&amp;up_color=brightgreen&amp;down_color=red&amp;style=flat-square&amp;cacheSeconds=300"></a>
  <a href="LICENSE.txt"><img alt="Licence" src="https://img.shields.io/badge/licence-AGPL--3.0-lightgrey?style=flat-square"></a>
  <a href="https://github.com/JimMarley420/azar-tools/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/JimMarley420/azar-tools/total?style=flat-square"></a>
</p>
<p align="center">
  <strong><a href="https://github.com/JimMarley420/azar-tools/releases/latest">Télécharger pour Windows</a></strong> ·
  <a href="https://github.com/JimMarley420/azar-tools/releases">Extension navigateur</a> ·
  <a href="https://jimmarley420.github.io/azar-tools/fr/">Site web</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/wiki/Accueil">Wiki</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Bugs et suggestions</a>
</p>

## Première session

Ouvrez [Azar](https://azarlive.com/) dans Chrome ou Edge et envoyez une invitation à usage unique depuis l’extension. Votre ami la colle dans l’application Windows (Windows 10/11 sur x64, x86 ou ARM64). L’environnement .NET est inclus dans l’installateur. Vous choisissez les commandes auxquelles il a accès.

[Guide d’installation](https://github.com/JimMarley420/azar-tools/wiki/Installation-FR) · [Toutes les captures](https://jimmarley420.github.io/azar-tools/fr/#screenshots)

![La fenêtre de l’invité connecté affiche les trois commandes autorisées.](website/assets/screenshots/guest-session.png)

## Fonctionnalités

- Commandes de démarrage, d’arrêt et de passage avec permissions individuelles.
- Invitations à usage unique, suspension, révocation et reconnexion automatique.
- Messages privés et lecture vocale locale facultative.
- Demandes de lecture et de titres Spotify soumises à l’approbation de l’hôte.
- Choix de la sortie audio locale de l’onglet et indicateur de session OBS.
- Mode compact Windows, thèmes clair et sombre, français et anglais.

## Mises à jour

**Windows :** Azar Remote vérifie le canal stable au démarrage et propose une recherche manuelle dans À propos. Avec votre accord, il vérifie les métadonnées signées et l’installeur, installe la mise à jour silencieusement puis redémarre automatiquement.

**Extension :** lorsqu’une mise à jour est proposée, terminez la session, sauvegardez le dossier existant, extrayez le nouveau ZIP dans ce dossier et remplacez les fichiers. Rechargez l’extension sans la désinstaller.

Les fichiers distribués incluent des sommes SHA-256. Consultez l’[historique des versions](https://github.com/JimMarley420/azar-tools/releases) pour les changements.

## Confidentialité et sécurité

Azar Remote ne collecte ni les adresses IP ni la localisation des interlocuteurs, ne lit pas leurs conversations Azar et ne transmet aucun flux caméra ou microphone. Les invités rejoignent la session sans permissions par défaut. Consultez la [politique de sécurité](SECURITY.md) pour signaler une vulnérabilité.

## Développement

| Dossier | Rôle |
| --- | --- |
| `azarSkip.UI/` | C# · .NET 10 · WPF |
| `extension/` | JavaScript · Manifest V3 |
| `server/v2/` | Node.js · WebSocket relay |
| `website/` | Site français et anglais |
| `Installer/` | Inno Setup |
| `.circleci/` | CI/CD |

[Documentation](https://github.com/JimMarley420/azar-tools/wiki/Accueil) · [Compiler depuis les sources](CONTRIBUTING.md#build-from-source) · [Contribuer](CONTRIBUTING.md) · [Sécurité](SECURITY.md)

Le code original du projet est sous licence [GNU AGPL v3.0 uniquement](LICENSE.txt). Les licences tierces restent applicables. Le logo original et l’identité visuelle officielle font l’objet de droits distincts : consultez la [notice du projet](PROJECT-NOTICE.txt). Le code source correspondant et les instructions de compilation se trouvent dans le tag de la version distribuée. Pour une licence commerciale alternative, contactez le mainteneur ; un accord avec les titulaires de droits concernés est nécessaire. Les distributions antérieures conservent leurs conditions de licence d’origine.

Projet indépendant, sans affiliation avec Azar, Spotify ou OBS.
