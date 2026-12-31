# Terminal

Ouvrez un dépôt, puis **Terminal**. Chaque commande s'exécute réellement avec le shell
d'Android (`/system/bin/sh`), dans un processus séparé. Rien n'est simulé : une commande
absente renvoie l'erreur du shell (`not found`, code 127).

## Ce qui fonctionne

- Commandes du système : `ls`, `cat`, `grep`, `sed`, `find`, `tar`… (la liste dépend du téléphone).
- **git, node, npm, npx, python, pip** quand l'APK les contient (voir plus bas).
- 4 sessions par dépôt, historique (↑ ↓), complétion (Tab), couleurs ANSI, copie et partage.
- Arrêt d'une commande et des processus qu'elle a lancés, réponse aux questions, fin de saisie.
- Une commande continue si vous changez d'écran.

## git, Node et Python

Le build GitHub Actions télécharge les paquets officiels de [Termux](https://termux.dev), vérifie
la signature du dépôt et l'empreinte de chaque fichier, puis les place dans l'APK
(`ci/runtimes/fetch.mjs`). La première ouverture du terminal les installe (quelques secondes).

- **arm64 seulement** (presque tous les téléphones récents). Ailleurs, le terminal garde les
  commandes du système.
- La case **runtimes** du workflow « Build APK Android » permet de construire sans eux.
- Les versions sont les dernières publiées par Termux le jour du build ; leur liste exacte est
  affichée à l'ouverture du terminal.

### git

- Commandes locales : `status`, `log`, `diff`, `add`, `commit`, `branch`, `merge`, `rebase`,
  `cherry-pick`, `stash`, `tag`…
- **L'app ne donne pas votre jeton GitHub au terminal.** Envoyez et recevez avec les boutons de
  synchro du dépôt. Un `git push` vers un dépôt privé échoue.
- Pas d'éditeur : utilisez `git commit -m "message"`. `rebase -i` ne permet pas de modifier la liste.
- Tant qu'un merge, un rebase ou un cherry-pick est inachevé, l'app refuse de synchroniser,
  de commiter et de changer de branche. Terminez-le ou annulez-le (`--abort`) dans le terminal.
- Évitez `git add -N` (intent-to-add) : les écrans Git de l'app ne lisent pas cet index.
- Si vous arrêtez git en pleine écriture, il peut demander de supprimer `.git/index.lock`.

### Node et npm

- `npm install`, `npm test`, `npm run …` et les outils de `node_modules/.bin` fonctionnent pour
  le **JavaScript pur**.
- **Les modules contenant du code compilé ne fonctionnent pas** (pas de compilateur, et Android
  interdit d'exécuter un programme téléchargé). C'est le cas de ceux qui reposent sur `esbuild`,
  comme Vite.

### Python et pip

- `python script.py`, et `pip install` pour les paquets en Python pur. Les paquets à compiler
  échouent. `venv` n'est pas pris en charge.
- Les paquets installés restent après une mise à jour de l'app.

`node_modules/`, `__pycache__/` et `.venv/` sont ajoutés à `.git/info/exclude` à l'ouverture du
terminal : la synchro ne les envoie pas sur GitHub.

## Ce qui ne fonctionne pas

- Un programme compilé téléchargé dans les données de l'app ne peut pas être exécuté (règle Android).
- Pas de pseudo-terminal : ni `vi`, ni `top`, ni Ctrl-C au clavier (utilisez **Arrêter**). Les
  programmes interactifs (`python` seul, `npm init` sans `-y`) sont peu utilisables.
- Les variables (`export`) et les alias ne passent pas d'une commande à la suivante.
  Le dossier courant (`cd`), lui, est conservé. Écrivez `VAR=1; commande` sur une ligne.
- Une commande se termine avec son shell : les processus laissés en arrière-plan sont arrêtés.
  Un serveur (`npm start`) reste actif tant que la commande tourne.
- Android peut arrêter une longue commande quand l'app reste en arrière-plan.

## Google Play et licences

À régler avant une publication sur le Play Store :

- **Code téléchargé** : `npm` et `pip` récupèrent du code depuis internet. Google Play restreint
  cela ; une version Play construite sans `runtimes` évite la question.
- **Pages de 16 Ko** : Play l'exige pour les apps visant Android 15 et plus. Le résumé du build
  indique les fichiers qui ne sont pas alignés.
- **Licences** : git est sous GPL-2.0, Node sous MIT, Python sous PSF, avec leurs bibliothèques.
  Distribuer l'APK oblige à fournir les licences (incluses dans l'APK) et à indiquer où trouver
  les sources ([termux-packages](https://github.com/termux/termux-packages)).

## Sécurité

- **Les commandes ont les mêmes droits que Git-Push.** Elles ne sont pas enfermées dans le
  dossier du dépôt : elles peuvent lire et modifier les autres fichiers privés de l'app.
  N'exécutez pas un script que vous n'avez pas lu.
- `npm install`, `npx` et `pip install` exécutent du code venu d'internet avec ces mêmes droits.
  Un paquet malveillant pourrait atteindre les données de l'app, jetons compris : n'installez que
  des paquets de confiance.
- Une confirmation est demandée pour les suppressions, le dossier `.git`, les scripts, les
  installations de paquets, les commandes git qui peuvent faire perdre un travail et les chemins
  hors du dépôt. C'est un garde-fou contre les erreurs, pas une protection : une
  commande écrite de façon détournée passe au travers.
- Rien ne s'exécute sans que vous appuyiez sur Exécuter. Les liens n'ont pas accès au
  terminal. L'agent IA ne peut lancer une commande qu'au niveau « Exécuter », une par une,
  après votre accord (`docs/AGENT_IA.md`).
- Les jetons ne sont plus jamais écrits en clair sur le téléphone, et ceux que vous tapez dans
  une commande sont masqués dans l'historique enregistré.
- Pendant qu'une commande tourne, la synchro du dépôt est refusée (pour ne pas commiter un
  fichier à moitié écrit). La synchro planifiée passe au réveil suivant.

## Permissions

Aucune permission Android supplémentaire. Pas de root.

## Limites de sortie

Les 60 000 derniers caractères de chaque session sont gardés ; au-delà, le début est effacé.
