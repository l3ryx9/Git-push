/**
 * Enregistrement de l'éditeur : le fichier a-t-il changé sur le téléphone depuis son
 * ouverture (synchro, IA, autre écran) ? `disk` et `loaded` valent null si le fichier
 * n'existe pas.
 */
export function changedSinceLoad(disk: string | null, loaded: string | null, next: string): boolean {
  // Déjà identique à ce qu'on veut écrire : rien à perdre.
  if (disk === next) return false;
  return disk !== loaded;
}
