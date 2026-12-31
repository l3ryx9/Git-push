# Tests de sécurité — 31 décembre 2026

Faits sur ordinateur (tests Node, lecture du code, APK compilé). Rien n'a été essayé sur un
téléphone, et ce n'est pas un test d'intrusion par un tiers.

## Faille corrigée : liens symboliques sortant d'un dépôt (grave)

Le git du terminal crée de vrais liens symboliques. Un dépôt piégé cloné ainsi pouvait en
contenir un qui désigne un fichier privé de l'app ou un autre dépôt. L'éditeur, la recherche,
l'agent IA et la suppression le suivaient ; reproduit avec l'ancien code, l'indexation
enregistrait le **contenu** du fichier visé, qu'un envoi aurait publié.

Désormais l'app reconnaît ces liens (`linkTarget`, natif), ne les suit jamais hors du dépôt ni
vers `.git`, commite le lien lui-même, et supprime sans suivre les liens (`removeTree`).
Effet visible : un lien vers un dossier s'affiche comme un fichier. Tests :
`tests/security-paths.test.mjs`.

## Vérifié sans faille trouvée

- Arbres Git fabriqués (`..`, `.git`, `.GIT`, `git~1`, `../x`) : clone, changement de branche,
  fusion, cherry-pick, rebasage et reprise de stash refusés (`tests/security-repo.test.mjs`).
- Aucune clé ou jeton écrit dans les sources (recherche par motifs).
- Liens `gitcrush://` : une synchro sans la clé de l'installation demande confirmation ; la
  demande à l'IA et l'adresse à cloner sont seulement pré-remplies (lecture du code).
- Jeton GitHub envoyé à `github.com` seulement, jeton de forge à sa forge (lecture du code).
- APK : pas de mode débogage, sauvegarde Android désactivée, services exportés protégés par
  des permissions système.
- JSch 2.28.10 : non concerné par CVE-2026-86231 (corrigée en 2.28.6).

## Renforcé

- Permissions retirées, inutilisées : superposition à l'écran, lecture et écriture du stockage.
- Écrans « lignes » et « diff » : chemin venu d'un lien nettoyé.

## Risques qui restent

- **Terminal** : un programme lancé (dont les scripts d'un `npm install`) a les mêmes accès que
  l'app : tous les dépôts et ses fichiers. N'exécute que du code de confiance.
- **Signature** : sans ta clé, l'APK est signé avec la clé de débogage d'Expo, qui est publique.
  Un APK piégé signé avec elle peut remplacer l'app et lire ses données. Voir `SIGNATURE.md`.
- **Dépendances** : `npm audit` signale 30 alertes (1 critique, 10 élevées, 19 modérées). La
  plupart concernent les outils de compilation. Dans l'app : `decode-uri-component` (via
  `expo-router`), un lien malformé peut la figer ; correction par mise à niveau majeure d'Expo.
- **Option « SSL non vérifié »** d'un dépôt : permet l'interception si on l'active.
