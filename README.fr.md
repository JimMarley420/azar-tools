<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Partagez le contrôle de votre session Azar avec vos amis.</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <strong><a href="https://github.com/JimMarley420/azar-tools/releases">Téléchargements</a></strong> ·
  <a href="docs/development.md">Développement</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Bugs et suggestions</a>
</p>

## Présentation

Azar Remote associe une extension de navigateur à une application Windows. L'hôte crée une session dans son navigateur et invite ses amis, qui peuvent demander certaines actions depuis leur ordinateur.

L'hôte choisit les commandes autorisées pour chaque invité et peut suspendre le contrôle ou retirer un accès à tout moment.

- Invitations à usage unique et reconnexion automatique après une brève coupure.
- Commandes autorisées pour lancer, arrêter ou passer une conversation.
- Messages privés à l'hôte, avec lecture vocale locale facultative.
- Demandes de lecture et de titres Spotify, soumises à l'approbation de l'hôte.
- Choix de la sortie audio locale et indicateur OBS local.
- Mode compact sous Windows, avec interfaces en français et en anglais.

Les clients Azar Remote ne collectent ni l'adresse IP ni la localisation des interlocuteurs, ne lisent pas leurs conversations et ne transmettent aucun flux multimédia.

## Installation

Les fichiers sont disponibles dans les [versions GitHub](https://github.com/JimMarley420/azar-tools/releases).

- **Hôte :** téléchargez le ZIP de l'extension, extrayez-le dans un dossier dédié et chargez ce dossier en mode développeur depuis la page des extensions du navigateur.
- **Invité :** téléchargez l'installeur Windows et suivez l'assistant d'installation.

L'hôte crée une session depuis son onglet Azar et partage un code d'invitation avec l'invité. Le contrôle est limité aux permissions accordées par l'hôte.

### Mettre à jour l'extension

Lorsqu'une mise à jour est disponible, l'extension affiche les versions installée et disponible ainsi qu'un lien vers le ZIP. Terminez la session, sauvegardez le dossier de l'extension, extrayez le nouveau ZIP dans ce dossier et remplacez les fichiers. Rechargez l'extension existante depuis la page des extensions du navigateur, sans la désinstaller. Un fichier SHA-256 permet de vérifier manuellement l'intégrité du ZIP.

## Documentation

[Compiler depuis les sources](docs/development.md#build-from-source) · [Protocole du relais](server/v2/README.md) · [Contribution](CONTRIBUTING.md) · [Sécurité](SECURITY.md)

Documentation technique en anglais.

Développé avec C#, .NET 10, WPF, Chromium et Node.js. Le code d'origine de l'application Windows et de l'extension est sous licence [Apache 2.0](LICENSE.txt) ; la licence du serveur importé reste soumise à la [revue de publication](docs/publication-audit.md).

Projet indépendant, sans affiliation avec Azar, Spotify ou OBS.
