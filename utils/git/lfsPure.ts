/**
 * Git LFS n'est pas pris en charge (le moteur Git de l'app n'exécute pas ses filtres).
 * On le détecte pour prévenir, au lieu d'enregistrer un gros fichier comme un fichier normal.
 */

/** Motifs de .gitattributes confiés à LFS. */
export function lfsPatterns(attributes: string): string[] {
  const out: string[] = [];
  for (const line of attributes.split("\n")) {
    const [pattern, ...attrs] = line.trim().split(/\s+/);
    if (pattern && !pattern.startsWith("#") && attrs.includes("filter=lfs")) out.push(pattern);
  }
  return out;
}

/** Correspondance façon .gitattributes : sans « / », le motif vise le nom du fichier. */
export function matchesPattern(path: string, pattern: string): boolean {
  const anchored = pattern.replace(/^\//, "");
  const target = pattern.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1);
  let re = "";
  for (let i = 0; i < anchored.length; i++) {
    const c = anchored[i];
    if (c === "*" && anchored[i + 1] === "*") {
      if (anchored[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i++;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(target);
}

export function isLfsPointer(bytes: Uint8Array): boolean {
  const head = "version https://git-lfs.github.com/spec/";
  return bytes.length < 1024 && bytes.length > head.length && [...head].every((c, i) => bytes[i] === c.charCodeAt(0));
}
