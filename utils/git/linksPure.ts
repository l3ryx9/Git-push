/**
 * Liens symboliques d'un dépôt. Un dépôt cloné avec le git du terminal peut en contenir qui
 * pointent vers les fichiers privés de l'app ou vers un autre dépôt : l'éditeur, l'agent IA
 * ou une suppression ne doivent jamais les suivre hors de leur dépôt.
 */

/** Cible du lien symbolique `abs`, ou null si ce n'en est pas un. */
export type LinkReader = (abs: string) => string | null;

/** Racine du dépôt qui contient `path`, ou null hors des dépôts. */
export function repoRootOf(reposPath: string, path: string): string | null {
  if (!path.startsWith(`${reposPath}/`)) return null;
  const name = path.slice(reposPath.length + 1).split("/")[0];
  return name && name !== "." && name !== ".." ? `${reposPath}/${name}` : null;
}

/**
 * Suit les liens de `path` un composant à la fois depuis la racine du dépôt.
 * Renvoie le chemin réellement atteint, ou null s'il sort du dépôt, mène dans .git ou boucle.
 * `followLast: false` : le dernier composant n'est pas suivi (opération sur le lien lui-même).
 * `canonicalRoot` : autre écriture de la racine (/data/data/… pour /data/user/0/…), pour les
 * cibles absolues. Les chemins internes de Git (.git/…) ne sont pas examinés.
 */
export function resolveInRepo(
  root: string,
  path: string,
  link: LinkReader,
  followLast: boolean,
  canonicalRoot: () => string = () => root
): string | null {
  const parts = path.slice(root.length).split("/").filter((s) => s !== "" && s !== ".");
  if (parts[0]?.toLowerCase() === ".git") return path;
  const done: string[] = [];
  let hops = 0;
  while (parts.length) {
    const seg = parts.shift() as string;
    if (seg === ".") continue;
    if (seg === "..") {
      if (!done.length) return null;
      done.pop();
      continue;
    }
    const target = !parts.length && !followLast ? null : link([root, ...done, seg].join("/"));
    if (target === null) {
      done.push(seg);
      continue;
    }
    if (++hops > 40) return null;
    let rest = target;
    if (target.startsWith("/")) {
      const base = [root, canonicalRoot()].find((r) => target === r || target.startsWith(`${r}/`));
      if (base === undefined) return null;
      rest = target.slice(base.length);
      done.length = 0;
    }
    parts.unshift(...rest.split("/").filter((s) => s !== ""));
  }
  if (done[0]?.toLowerCase() === ".git") return null;
  return [root, ...done].join("/");
}
