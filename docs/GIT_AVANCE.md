# Git avancé

Règle commune : **rien n'est réécrit ni supprimé sans point de récupération**, et une
opération qui ne peut pas aboutir entièrement ne change rien.

## Mise de côté (stash)

Écran **Dépôt → Mise de côté**.

- Enregistre les modifications en cours (fichiers nouveaux en option) puis remet les fichiers
  au dernier commit. Chaque contenu est relu **avant** d'être retiré.
- Réappliquer : tout ou rien. Si un fichier a changé entre-temps ou provoquerait un conflit,
  rien n'est modifié ; « Créer une branche » permet alors de le retrouver.
- Supprimer une mise de côté crée un point de récupération.
- Format compatible avec `git stash` (le terminal les voit).

## Réécrire l'historique

Écran **Dépôt → Réécrire l'historique** : réordonner, renommer, fusionner (squash / fixup) ou
retirer les derniers commits (30 au maximum ; l'édition s'arrête à un commit de fusion).

- La réécriture est calculée en mémoire : en cas de conflit, la branche ne bouge pas.
- Si les commits sont déjà envoyés, l'app refuse de réécrire la branche et propose une
  **nouvelle branche**.
- L'ancien état reste dans **Points de récupération** (même écran) : y revenir ou en faire
  une branche.

## Rebase, cherry-pick

- **Branches** → sur une branche : rejouer la branche courante par-dessus. En cas de conflit,
  rien ne change.
- **Un commit** → « Reprendre ce commit ici » (cherry-pick). Les conflits se résolvent sur
  l'écran des conflits ; on peut annuler.

## Indexer ligne par ligne

Depuis le **diff** d'un fichier modifié. Seul l'index change, jamais le fichier. Impossible
sur les fichiers binaires ou supprimés.

## SSH

**Réglages → Clé SSH**, puis ajouter la clé publique sur GitHub, GitLab ou Gitea. Ensuite
cloner avec `git@hôte:propriétaire/dépôt.git` ou `ssh://…`.

- Clé ECDSA P-256 créée sur le téléphone, gardée dans le coffre chiffré d'Android, jamais
  affichée ni exportée. Aucune phrase de passe. Une seule clé pour l'app.
- À la première connexion, l'empreinte du serveur est demandée (pour github.com elle est
  comparée aux empreintes publiées par GitHub). Si elle change ensuite, la connexion est
  refusée.
- Pull Requests et CI passent toujours par l'API, donc par votre compte.
- Transferts limités à 100 Mo (au-delà : HTTPS).
- L'import d'une clé existante n'est pas prévu. Le `git` du terminal n'a pas SSH.
- Bibliothèque : JSch (`com.github.mwiede:jsch`, licence BSD).

## Git LFS : non pris en charge

L'app **détecte** les fichiers suivis par LFS et avertit avant un commit qui enregistrerait
leur contenu dans Git. Elle ne télécharge ni n'envoie les objets LFS.

## Tests

`tests/git-advanced.test.mjs` compare avec le vrai `git`, y compris l'app tuée en pleine
écriture. `tests/ssh.test.mjs` utilise un serveur OpenSSH local (ignoré sans `sshd`, `javac`
et la bibliothèque JSch : variable `JSCH_JAR`). Le pont Kotlin n'est pas couvert par les
tests.
