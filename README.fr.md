<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Partagez le contrôle de votre session Azar avec vos amis.</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <a href="docs/development.md#local-setup">Installation locale</a> ·
  <a href="docs/development.md">Développement</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Bugs et suggestions</a>
</p>

## Présentation

Azar Remote associe une extension Chromium à une application Windows. L'hôte crée une session dans son navigateur et invite ses amis, qui peuvent demander certaines actions depuis leur ordinateur.

L'hôte choisit les commandes autorisées pour chaque invité et peut suspendre le contrôle ou retirer un accès à tout moment.

- Invitations à usage unique et reconnexion automatique après une brève coupure.
- Commandes autorisées pour lancer, arrêter ou passer une conversation.
- Messages privés à l'hôte, avec lecture vocale locale facultative.
- Demandes de lecture et de titres Spotify, soumises à l'approbation de l'hôte.
- Choix de la sortie audio locale et indicateur OBS local.
- Mode compact sous Windows, avec interfaces en français et en anglais.

Les clients v2 ne collectent ni l'adresse IP ni la localisation des interlocuteurs, ne lisent pas leurs conversations et ne transmettent aucun flux multimédia.

## Disponibilité

Azar Remote v2 est en développement privé. Aucun installeur public ni version distribuée sur une boutique d'extensions n'est disponible. Le relais de développement fonctionne en local ; le [guide d'installation locale](docs/development.md#local-setup) explique comment tester ensemble l'extension et l'application Windows.

## Documentation

[Compiler depuis les sources](docs/development.md#build-from-source) · [Protocole du relais](server/v2/README.md) · [Contribution](CONTRIBUTING.md) · [Sécurité](SECURITY.md)

Documentation technique en anglais.

Développé avec C#, .NET 10, WPF, Chromium et Node.js. Le code d'origine de l'application Windows et de l'extension est sous licence [Apache 2.0](LICENSE.txt) ; la licence du serveur importé reste soumise à la [revue de publication](docs/publication-audit.md).

Projet indépendant, sans affiliation avec Azar, Spotify ou OBS.
