# Audit des bugs — 31 décembre 2026

## Corrigés

| Gravité | Problème | Correction |
|---|---|---|
| Grave | Clonage : le loader continuait et les boutons ne répondaient plus (écran redessiné à chaque fichier, taille des dossiers recalculée à chaque accès, long calcul sans rendre la main). | Affichage limité à environ 8 mises à jour par seconde, infos de fichiers sans parcourir les dossiers, main rendue pendant le calcul. |
| Grave | Un fichier texte non UTF-8 (ancien encodage avec accents) était abîmé : à la fusion lors d'une synchro (puis envoyé sur le serveur), à l'enregistrement dans l'éditeur, ou à l'écriture par l'agent IA. | Jamais réécrit : conflit à la synchro, lecture seule dans l'éditeur, refus pour l'agent. |
| Grave | La synchro automatique, l'agent IA et la correction de build pouvaient commiter et envoyer un fichier sensible (`.env`, jeton, clé privée) préparé auparavant. | Ces fichiers sont retirés de l'index avant le commit automatique. Ils restent sur le téléphone. |
| Moyen | « Annuler les modifications » ne touchait pas aux modifications déjà préparées (indexées) : elles partaient au commit suivant. | Elles sont annulées aussi. |
| Moyen | Un commentaire du code, dans la navigation principale, était traité comme du texte à afficher. | Commentaire replacé. |
| Mineur | Un import et une variable inutilisés. | Supprimés. |

Si l'un des deux problèmes graves vous est déjà arrivé :

- Accents abîmés : l'ancienne version du fichier est dans l'historique Git.
- Secret envoyé : révoquez-le, le retirer du dépôt ne suffit pas.

## Signalé, non modifié

- L'option « SSL non vérifié » accepte n'importe quel certificat. C'est un choix volontaire de l'utilisateur, mais Google Play peut la refuser.
- Android Lint signale `startActivityAndCollapse` dans la tuile de synchro : faux positif, l'appel est protégé par la version d'Android.

## Contrôles exécutés

- TypeScript, ESLint, Android Lint du module natif (aucun appel incompatible avec Android 9 signalé).
- Traductions : aucune clé manquante ni variable différente entre les langues.
- Écrans : les chemins de navigation écrits dans le code existent.

## Non vérifié

- Rien n'a été essayé sur un téléphone.
- Terminal, écrans pull requests / issues / Actions, SSH et widgets : pas relus en détail.
