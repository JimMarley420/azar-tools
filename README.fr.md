<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Partagez certaines commandes de votre session avec des personnes de confiance.</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.fr.md">Français</a>
</p>

> **Préversion de développement privée.** Aucune version publique n'est disponible. Le relais v2 est destiné aux essais locaux et la distribution reste soumise à la [revue de publication](docs/publication-audit.md).

## Fonctionnement

L'hôte ouvre l'extension Chromium sur un onglet Azar et crée une session. L'invité rejoint cette session depuis l'application Windows à l'aide d'une invitation à usage unique et à durée limitée. L'hôte définit les actions autorisées pour chaque invité et peut suspendre le contrôle ou retirer un accès à tout moment.

| Composant | Rôle |
| --- | --- |
| [Extension Chromium](extension/) | Espace hôte, invitations, autorisations et intégrations locales facultatives |
| [Application Windows](azarSkip.UI/) | Session invité, commandes autorisées et état de connexion |
| [Relais Node.js](server/v2/) | Sessions temporaires, contrôle des autorisations et reconnexion |

Le relais confirme la transmission d'une demande à l'hôte, pas l'exécution de l'action sur le site tiers.

Les fonctions facultatives comprennent les messages privés de l'invité vers l'hôte, la lecture vocale locale déclenchée par l'hôte, les demandes Spotify soumises à son approbation, le choix de la sortie audio locale et un petit indicateur OBS local. Elles ne sont pas nécessaires pour ouvrir une session. L'extension v2 ne collecte ni adresse IP du partenaire ni géolocalisation, ne récupère pas les conversations du site tiers et ne relaie aucun flux multimédia.

## Essais locaux

Prérequis : Node.js 22, SDK .NET 10, Windows pour l'application de bureau et un navigateur Chromium.

Depuis la racine du dépôt :

```sh
npm ci --prefix server
node tools/package-extension.cjs
```

Chargez `dist/extension-v2` comme extension non empaquetée depuis la page des extensions du navigateur, en mode développeur. Désactivez toute extension historique installée séparément. Copiez l'identifiant de la nouvelle extension.

Dans PowerShell :

```powershell
$env:V2_ALLOWED_ORIGINS = "chrome-extension://YOUR_EXTENSION_ID"
npm run start:v2 --prefix server
```

Dans un autre terminal, compilez et démarrez l'application invité :

```powershell
dotnet run --project .\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj -p:V2Distribution=true
```

Ouvrez l'extension depuis un onglet Azar, choisissez **Ouvrir la session**, créez une session et collez son invitation dans l'application invité. Les deux clients utilisent le relais local `ws://127.0.0.1:4051/v2`. Gardez la page de session de l'hôte ouverte.

Le relais local écoute uniquement sur l'interface de boucle locale. Ne l'exposez pas directement à Internet. Le [guide du protocole et des intégrations](server/v2/README.md) (en anglais) détaille les origines, les autorisations et les limites des modules.

## Compilation et tests

Le [guide de développement](docs/development.md) (en anglais) décrit les tests, l'installeur Windows privé et les jobs CircleCI. La [procédure de publication](Installer/updates.md) couvre les métadonnées signées, la promotion manuelle et la récupération après incident.

## Contribution

Consultez [CONTRIBUTING.md](CONTRIBUTING.md) avant de proposer une modification. Signalez les vulnérabilités en privé selon [SECURITY.md](SECURITY.md). N'incluez jamais d'invitation, de jeton, de message privé, de donnée personnelle de tiers ou de journal non anonymisé dans une issue.

## Licence et affiliation

Le code d'origine de l'application Windows et de l'extension est sous licence [Apache 2.0](LICENSE.txt). Les droits relatifs au serveur importé et à l'identité visuelle doivent être confirmés avant toute distribution publique. Ce projet indépendant n'est pas approuvé par Azar, Spotify ou OBS. Les autorisations et conditions des plateformes tierces restent applicables.
