# Agent IA et Bug Hunter

## Les quatre niveaux

Le niveau se choisit en haut de l'onglet « Agent IA » et reste mémorisé par dépôt. Il est
appliqué par le code (`utils/ai/agent.ts`), pas seulement demandé au modèle : un fichier du
dépôt qui tente de manipuler l'IA ne change pas ce qu'elle a le droit de faire.

| Niveau | Lire | Montrer un diff | Écrire, commit, envoyer | Commandes |
| --- | --- | --- | --- | --- |
| Lire | oui | non | non | non |
| Proposer | oui | oui, sans rien écrire | non | non |
| Modifier | oui | oui | après validation | non |
| Exécuter | oui | oui | après validation | chacune validée |

## Ce qui demande toujours une validation à la main

Le réglage « Valider automatiquement » et le bouton « Tout accepter » ne valent que pour les
écritures de fichiers ordinaires et les commits (le diff reste affiché avant l'écriture).
Sont toujours demandés : envoi (push), suppression, fichier vidé ou réduit à presque rien,
déplacement qui écrase ou qui sort le fichier du projet (chemin ignoré), création de
dépôt, changement d'un secret ou d'un fichier sensible, workflow CI (`.github/workflows`,
`.gitlab-ci.yml`), crochets `.husky`, scripts de `package.json`, et chaque commande.

La correction automatique du build demande aussi ton accord avant **chaque** envoi. Elle
n'est disponible qu'aux niveaux Modifier et Exécuter.

## Commandes de l'agent

- Elles passent par le même terminal réel que l'écran Terminal (`docs/TERMINAL.md`), à la
  racine du dépôt, sans saisie possible, 120 s par défaut (600 s au plus).
- La ligne exacte est affichée avant de lancer. Les caractères invisibles, les lignes de plus
  de 2 000 caractères et les secrets masqués sont refusés.
- La sortie réelle est affichée dans la discussion (jetons reconnus masqués), puis envoyée au
  fournisseur d'IA.

**Limites à connaître.** Une commande tourne avec tous les droits de l'application. La
validation porte sur la ligne affichée, pas sur le contenu des scripts qu'elle lance
(`npm test` exécute ce que le dépôt contient). Les avertissements (« supprime », « utilise
Internet »…) aident à relire, ils ne bloquent rien. Une commande ne s'annule pas.

## Bug Hunter

Le bouton ⌖ fait un contrôle local **sans rien exécuter et sans IA** :

- JSON invalide, marqueurs de conflit, parenthèses ou accolades orphelines ;
- imports vers des fichiers absents, paquets importés mais non déclarés ;
- `package.json` et `package-lock.json` désaccordés ;
- workflows GitHub Actions invalides ou qui lancent un script ou un fichier absent ;
- fusion en cours, HEAD détachée, fichier sensible suivi par Git.

« Corriger avec l'IA » envoie ce rapport à l'agent, qui explique la cause, montre les diffs,
demande l'accord, applique puis relance le contrôle. Les tests ne sont relancés qu'au niveau
Exécuter. Le journal d'un build GitHub en échec est lu avec l'outil `ci_status`. Depuis le
terminal, le menu ⋮ permet de faire analyser la fin de la sortie.

Ce contrôle n'est ni un compilateur ni un test : un résultat est à vérifier, et l'absence de
résultat ne prouve rien.
