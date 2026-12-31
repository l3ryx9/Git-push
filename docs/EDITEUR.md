# Éditeur de code et recherche

## Ce qui est disponible

| Fonction | Où |
| --- | --- |
| Coloration syntaxique légère et numéros de ligne | en **lecture** (icône œil) |
| Onglets (6 au plus) | sous le titre ; « • » signale une saisie non enregistrée |
| Touches de code : indenter, désindenter, annuler, rétablir, paires, symboles, commenter, dupliquer | au-dessus du clavier, en édition |
| Indentation automatique à la touche Entrée | en édition |
| Suggestions de mots (mots du fichier et mots-clés) | au-dessus des touches |
| Symboles du fichier et « aller à la ligne » | icône liste |
| Signalement d'un JSON invalide ou d'une parenthèse orpheline | bandeau jaune ; le toucher mène à la ligne |
| Voir mes modifications (diff) avant d'enregistrer | icône document, quand le fichier a changé |
| Chercher / remplacer dans le fichier | icône loupe |
| Chercher du texte ou un symbole dans tout le dépôt | écran « Recherche » |
| Remplacer dans plusieurs fichiers | écran « Recherche », mode « Remplacer » |
| Aperçu HTML/CSS/JS avec console | bouton ▶ (voir plus bas) |

## Saisies et onglets

- Changer d'onglet conserve la saisie **en mémoire** ; rien n'est écrit sur le disque tant que vous n'enregistrez pas.
- En quittant l'éditeur, l'application signale les fichiers non enregistrés des autres onglets.
- Si Android ferme l'application, les saisies non enregistrées sont **perdues**.
- Si le fichier a changé sur le disque entre-temps (synchro, terminal, remplacement global), l'enregistrement demande quoi faire au lieu d'écraser.

## Remplacement dans plusieurs fichiers

1. L'aperçu n'écrit rien. Chaque fichier peut être ouvert (diff), inclus ou exclu.
2. Un fichier avec une saisie non enregistrée est décoché d'office.
3. À l'application, un fichier modifié depuis l'aperçu est laissé tel quel et signalé.
4. Refusé tant qu'une commande du terminal tourne sur le dépôt.
5. Le remplacement est littéral (pas d'expression régulière). La casse est ignorée par défaut.
6. Sont laissés de côté : fichiers binaires, non UTF-8, de plus de 512 Ko, et les dossiers `.git`, `node_modules`, `build`, `dist`, `.gradle`, `.expo`, `__pycache__`, `.venv`. Au-delà de 4000 fichiers, la liste est signalée incomplète.

Il n'y a pas de bouton « annuler » global : avant de commiter, l'écran Git montre les changements et permet de les abandonner.

## Aperçu HTML/CSS/JS

Bouton ▶ dans l'éditeur : à droite des onglets pour HTML, CSS et JS, dans l'en-tête pour un SVG.

- HTML et SVG : le fichier ouvert. CSS et JS : le `index.html` du même dossier ou le plus proche au-dessus.
- Les **saisies non enregistrées** sont affichées ; rien n'est écrit sur le disque.
- **Console** : `console.*`, erreurs avec fichier et ligne, promesses rejetées, ressources refusées ou introuvables.
- Les liens vers d'autres pages du dépôt fonctionnent ; une flèche revient à la page précédente.
- **Recharger** relit les fichiers et repart de zéro.

### Sécurité

- La WebView ne reçoit **qu'un document assemblé** : elle n'a accès à aucun fichier du téléphone.
- Jamais lus : `.git`, les fichiers sensibles (`.env`, clés, `credentials.json`…), tout chemin ou lien symbolique sortant du dépôt. Exception : les fichiers `.env.example` et semblables, qui ne sont pas des secrets.
- La page tourne dans un cadre isolé, sans accès à l'application, aux jetons, aux cookies ni au stockage.
- **Internet coupé** : aucune requête web ne part (fichiers, `fetch`, WebSocket, formulaires, redirections). Les liens externes sont bloqués, même avec Internet autorisé.
- Le bouton Wi-Fi autorise Internet (`https` seulement) après confirmation, le temps de cet aperçu : utile pour les bibliothèques chargées depuis un CDN.

**Ce que « Internet coupé » ne couvre pas** (mesuré avec `tests/browser/web-preview-e2e.mjs`) : un code volontairement hostile peut encore faire ouvrir une connexion vide vers un serveur (redirection, `preconnect`), ce qui lui révèle votre adresse IP et peut transporter un peu de données dans le nom de domaine ; il peut aussi utiliser **WebRTC**. Il ne voit que les fichiers chargés par la page et ce que vous y saisissez. Fermer ces canaux demanderait un réglage que ni Chromium ni le paquet WebView n'offrent.

### Ce que l'aperçu ne fait pas

- Ce n'est pas un serveur : `fetch()` et `XMLHttpRequest` ne lisent pas les fichiers du dépôt, et une image ou un script choisi par le JavaScript pendant l'exécution (`img.src = "a.png"`) n'est pas chargé.
- Pas de compilation : TypeScript, JSX, Sass et les imports de paquets (`import x from "react"`) ne fonctionnent pas.
- `localStorage` est gardé en mémoire et vidé à chaque rechargement.
- Pas de cadres (`iframe`), de service worker ni de paramètres d'adresse (`?id=3`).
- 2 Mo au plus par fichier, 8 Mo au total.

## Limites

- **Pas de coloration pendant la frappe.** Le champ de saisie Android affiche du texte uni ; les couleurs apparaissent en lecture.
- La complétion ne connaît ni les types ni les bibliothèques.
- Les symboles sont repérés par motifs, pas par un analyseur : certains peuvent manquer (déclarations sur plusieurs lignes, par exemple).
- Les vérifications ne sont pas un compilateur. L'absence d'alerte ne garantit rien ; une alerte est à vérifier.
- Lecture seule au-delà de 1 Mo ; affichage refusé au-delà de 4 Mo.
- Un fichier qui n'est pas en UTF-8, ouvert puis enregistré dans l'éditeur, serait converti en UTF-8.
- Ces écrans ont été vérifiés par les types, les tests des fonctions et l'assemblage du code, **pas sur un téléphone**.

## Étude : CodeMirror 6 pour colorer pendant la frappe (non réalisé)

Mesures faites le 31/12/2026 sur ordinateur (Chromium), avec CodeMirror 6.0.2 et les langages JS/TS, HTML, CSS, JSON, Python, Markdown, Java et YAML :

| Mesure | Résultat |
| --- | --- |
| Poids ajouté | 731 Ko (255 Ko compressé) |
| Ouverture de 20 000 lignes | 50 ms |
| Une modification dans ce fichier | 2,8 ms |

Un téléphone sera plus lent. La WebView est désormais présente, et CodeMirror fonctionne sans réseau sous une politique de sécurité stricte.

**Avis : faisable, à essayer après le premier APK vérifié**, comme mode activable en gardant l'éditeur actuel en secours. Le risque principal ne se mesure que sur le téléphone : clavier Android dans une WebView (curseur, sélection, correcteur). Il faudra aussi faire passer par le pont les touches de code, annuler/rétablir, les suggestions, la recherche et les saisies non enregistrées.

