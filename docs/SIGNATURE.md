# Clé de signature fixe (depuis un téléphone)

Android n'installe une mise à jour par-dessus l'application que si elle est signée avec
**la même clé**. Avec une clé différente à chaque release, il faut désinstaller, ce qui
efface les dépôts clonés et les commits non envoyés.

À faire une seule fois.

## Avant de commencer

Si une version signée avec une autre clé est installée, **synchronise (ou envoie) tous tes
dépôts** avant de la désinstaller. La désinstallation efface aussi les comptes et réglages.

## 1. Créer la clé dans Termux

```sh
pkg install openjdk-17        # seulement si la commande keytool est introuvable
keytool -genkeypair -storetype PKCS12 -keystore ~/gitpush-release.jks \
  -alias gitpush -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Git-Push"
```

`keytool` demande un mot de passe : choisis-le long, et note-le dans un gestionnaire de mots
de passe. Ne le partage avec personne, et ne l'écris dans aucun fichier du projet.

## 2. Préparer le texte à copier

```sh
termux-setup-storage          # une seule fois, pour accéder aux Téléchargements
base64 -w0 ~/gitpush-release.jks > ~/storage/downloads/gitpush-cle.txt
```

## 3. Ajouter les 4 secrets sur GitHub

Dans le navigateur : dépôt → **Settings → Secrets and variables → Actions → New repository secret**.

| Nom | Valeur |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | tout le contenu de `gitpush-cle.txt` |
| `ANDROID_STORE_PASSWORD` | ton mot de passe |
| `ANDROID_KEY_ALIAS` | `gitpush` |
| `ANDROID_KEY_PASSWORD` | le même mot de passe |

Puis **supprime `gitpush-cle.txt`** des Téléchargements.

## 4. Sauvegarder la clé

Copie `~/gitpush-release.jks` dans un endroit privé hors du téléphone. Fichier ou mot de passe
perdus : plus aucune mise à jour possible. Ne le mets jamais dans un dépôt Git.

```sh
cp ~/gitpush-release.jks ~/storage/downloads/   # puis déplace-le vers ta sauvegarde privée
```

## 5. Vérifier l'empreinte (conseillé)

```sh
keytool -list -v -keystore ~/gitpush-release.jks -alias gitpush | grep SHA256:
```

Ajoute la valeur dans **Settings → Secrets and variables → Actions → Variables**, sous le nom
`ANDROID_CERT_SHA256` : toute release signée avec une autre clé sera alors refusée.
