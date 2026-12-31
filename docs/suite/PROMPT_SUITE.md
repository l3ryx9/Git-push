# Git-Push : continuer le projet

Je joins `Git-Push-corrige.zip` (dossier `Git-push-main/`). C'est mon application Android Git-Push : Expo SDK 54, React Native 0.81.5, TypeScript, isomorphic-git, module Kotlin dans `modules/gitcrush-native`.

- Dépôt : https://github.com/l3ryx9/Git-push. **Le zip est plus récent que GitHub**, pars du zip.
- Concurrent : https://github.com/ViscousPot/GitSync
- Ma mission complète est dans `docs/suite/MISSION.md`. Lis-la et respecte-la en entier.
- Audit et roadmap : https://claude.ai/artifact/LUh35drYVGmbh1Q9qGjG99 (ses tableaux décrivent l'état d'avant les travaux).

Je travaille **uniquement depuis un téléphone Android**. Réponds en français, brièvement. Ne pousse rien sur GitHub sans mon accord.

## Avant de commencer

1. Décompresse dans un dossier neuf.
2. Lance `npm ci`. Si l'installation est bloquée, dis-le-moi tout de suite.
3. Vérifie l'état de départ : `npm test` (153 tests réussis attendus), `npx tsc --noEmit` (0 erreur), `npx expo export --platform android`.

## Déjà fait (ne pas refaire)

- **Stabilisation :** liste des dépôts protégée, fusion interrompue reprenable, éditeur et agent IA sécurisés, secrets jamais en clair, clé de signature fixe (`docs/SIGNATURE.md`).
- **Terminal :** vraies commandes, 4 sessions, historique, complétion, couleurs, arrêt. git, Node/npm et Python/pip ajoutés à l'APK par le build GitHub, arm64 seulement (`ci/runtimes/`, `plugins/withRuntimes.js`, `docs/TERMINAL.md`).
- **Éditeur :** onglets, barre de touches, annuler/rétablir, indentation automatique, suggestions de mots, symboles, alertes JSON et parenthèses, diff avant enregistrement, recherche de texte et de symboles, remplacement multi-fichiers avec aperçu (`utils/code/`, `components/CodeTools.tsx`, `docs/EDITEUR.md`).

## Jamais vérifié

- L'APK n'a jamais été compilé, et rien n'a été essayé sur un téléphone.
- `GitCrushNativeModule.kt` n'a jamais été compilé, ni `ci/runtimes/exec-shim.c` avec le NDK.
- `ci/runtimes/fetch.mjs` n'a jamais tourné sur le vrai dépôt Termux (signatures, structure des paquets).
- Aucun lint.

## Reste à faire, dans cet ordre

### 1. Aperçu HTML/CSS/JS (ma demande en cours)

- Installe `react-native-webview` avec `npx expo install react-native-webview` (version attendue par Expo 54 : 13.15.0). `package.json` et `package-lock.json` doivent être à jour.
- Crée un écran, par exemple `app/repo/[id]/web-preview.tsx`. **Attention : `preview.tsx` existe déjà**, c'est l'aperçu avant synchronisation.
- Ouvre-le depuis l'éditeur pour les fichiers HTML et SVG ; pour CSS et JS, ouvre le `index.html` le plus proche.
- Affiche aussi les saisies non enregistrées (`utils/code/tabs.ts`).
- Sécurité : fichiers du dépôt seulement, jamais `.git`, Internet coupé par défaut, liens externes bloqués, aucun accès aux jetons ni à l'app.
- Ajoute une console pour les erreurs JavaScript, un bouton recharger, des tests et la documentation (`docs/EDITEUR.md`, README).
- Si le paquet ne peut pas être installé, dis-le. Solution sans paquet : une vue WebView native dans `modules/gitcrush-native`.
- Ensuite seulement : étudie CodeMirror 6 dans la WebView pour colorer le code pendant la frappe.

### 2. Vérifier le build et l'application

- Je lance le build sur GitHub et je t'envoie le journal. L'option `runtimes` peut être décochée pour isoler une panne.
- Donne-moi une liste d'essais courte : git, node, npm, python, pip ; barre de touches au-dessus du clavier ; curseur après indentation et annulation ; remplacement multi-fichiers.
- Rappelle-moi les secrets de signature à ajouter sur GitHub (`docs/SIGNATURE.md`).

### 3. Agent IA et Bug Hunter

- Quatre niveaux : lecture seule ; proposition ; modification après autorisation ; commandes après autorisation.
- L'agent ne peut pas encore exécuter de commandes. Il a un mode « tout accepter » (`autoApprove`) à encadrer.
- Toujours un diff avant application. Jamais de push, de suppression ou de changement de secret sans autorisation explicite, imposée par le code et pas seulement par le prompt (un fichier du dépôt peut tenter de manipuler l'IA).
- Bug Hunter (build, JavaScript, TypeScript, Python, dépendances, Git, CI/CD) : détecter, expliquer la cause, proposer, montrer fichiers et diff, demander l'autorisation, appliquer, relancer les tests, présenter le résultat.

### 4. CI/CD et builds cloud

- Existe : liste des workflows exécutés, journaux, relance, annulation (`utils/forge.ts`, `app/forge/`).
- Manque : déclencher un workflow, télécharger APK et AAB, gérer les releases, produire un AAB, écran « Builds ».

### 5. Git avancé

- Manque : cherry-pick, rebase interactif, squash, stash, indexation ligne par ligne, clés SSH stockées de façon sûre, LFS si compatible.
- isomorphic-git propose cherry-pick et stash, mais ni rebase, ni SSH, ni LFS.
- Priorité : aucune perte de données.

### 6. Interface

- Sections demandées : Tableau de bord, Projets, Éditeur, Terminal, Git, Agent IA, Builds, Paramètres. Material 3, clair et sombre, petits écrans.

### 7. Tests, sécurité, Play Store

- Tests d'intégration et sur appareil, revue de sécurité, politique de confidentialité, `docs/PLAY_STORE.md`.
- À traiter : AAB, service d'accessibilité, licences des programmes embarqués, règles de Play sur le code téléchargé, pages mémoire de 16 Ko. Vérifie les règles en vigueur.

## Limites connues (ne pas les masquer)

- Terminal : pas de pseudo-terminal (`vi`, `top`), pas de modules compilés, pas de `venv`.
- Éditeur : pas de coloration pendant la frappe ; saisies non enregistrées perdues si Android ferme l'app.

## Règles

- Travaille sur le projet existant. Ne supprime aucune fonctionnalité ni donnée.
- Ne dis jamais qu'un test a réussi sans l'avoir exécuté. Ne simule rien : pas de faux bouton ni de fausses données.
- Pas de dépendance inutile, pas de root, pas de contournement des restrictions Android.
- Une étape à la fois. Après chacune, renvoie-moi `Git-Push-corrige.zip` et dis ce qui n'est pas vérifié.

**Commence par l'étape 1.**
