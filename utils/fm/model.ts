/**
 * Gestionnaire de fichiers : emplacements, chemins et listes, sans React Native
 * (testable avec `npm test`).
 */

export interface FmEntry {
  name: string;
  dir: boolean;
  link: boolean;
  size: number;
  mtime: number;
}

export interface ArchiveItem {
  path: string;
  dir: boolean;
  size: number;
  encrypted: boolean;
}

/** Ce qu'affiche un volet. */
export type FmLocation =
  | { kind: "repos" }
  | { kind: "dir"; path: string }
  | { kind: "archive"; file: string; inner: string };

export interface Places {
  reposPath: string;
  storage: { path: string; kind: "internal" | "sd" }[];
  repos: { id: string; folder: string; name: string }[];
}

export type SortKey = "name" | "date" | "size";

export const joinPath = (dir: string, name: string) => `${dir.replace(/\/+$/, "")}/${name}`;
export const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isWithin = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** Dossier du dépôt qui contient ce chemin (« mon-depot »), ou null. */
export function repoFolderOf(path: string, reposPath: string): string | null {
  if (!path.startsWith(`${reposPath}/`)) return null;
  return path.slice(reposPath.length + 1).split("/")[0] || null;
}

/** Identifiants des dépôts touchés par ces chemins, triés (ordre unique de verrouillage). */
export function reposTouched(paths: string[], places: Places): string[] {
  const ids = new Set<string>();
  for (const path of paths) {
    const folder = repoFolderOf(path, places.reposPath);
    const repo = places.repos.find((r) => r.folder === folder);
    if (repo) ids.add(repo.id);
  }
  return [...ids].sort();
}

/** Dossier réel d'un volet : là où l'on peut coller, créer, extraire ; null ailleurs. */
export function folderOf(location: FmLocation): string | null {
  return location.kind === "dir" ? location.path : null;
}

/** Emplacement au-dessus, ou null (racine du stockage, liste des dépôts). */
export function upFrom(location: FmLocation, places: Places): FmLocation | null {
  if (location.kind === "repos") return null;
  if (location.kind === "archive") {
    if (!location.inner) return { kind: "dir", path: parentOf(location.file) };
    const cut = location.inner.lastIndexOf("/");
    return { ...location, inner: cut < 0 ? "" : location.inner.slice(0, cut) };
  }
  if (places.storage.some((s) => s.path === location.path)) return null;
  const parent = parentOf(location.path);
  if (parent === places.reposPath) return { kind: "repos" };
  return { kind: "dir", path: parent };
}

export interface PlaceLabels {
  repos: string;
  internal: string;
  sd: string;
}

/** « Stockage interne › Download › projet.zip » */
export function breadcrumb(location: FmLocation, places: Places, labels: PlaceLabels): string {
  if (location.kind === "repos") return labels.repos;
  if (location.kind === "archive") {
    const outer = breadcrumb({ kind: "dir", path: parentOf(location.file) }, places, labels);
    return [outer, nameOf(location.file), ...location.inner.split("/").filter(Boolean)].join(" › ");
  }
  const folder = repoFolderOf(location.path, places.reposPath);
  if (folder) {
    const name = places.repos.find((r) => r.folder === folder)?.name ?? folder;
    const rest = location.path.slice(places.reposPath.length + folder.length + 2);
    return [labels.repos, name, ...rest.split("/").filter(Boolean)].join(" › ");
  }
  const root = places.storage.find((s) => isWithin(location.path, s.path));
  if (!root) return location.path;
  const rest = location.path.slice(root.path.length + 1);
  return [root.kind === "sd" ? labels.sd : labels.internal, ...rest.split("/").filter(Boolean)].join(" › ");
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Dossiers d'abord ; les noms commençant par un point sont cachés sur demande. */
export function sortEntries<T extends FmEntry>(entries: T[], key: SortKey, showHidden: boolean): T[] {
  return entries
    .filter((e) => showHidden || !e.name.startsWith("."))
    .sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      if (key === "date" && a.mtime !== b.mtime) return b.mtime - a.mtime;
      if (key === "size" && !a.dir && a.size !== b.size) return b.size - a.size;
      return collator.compare(a.name, b.name);
    });
}

/** Contenu direct du dossier `inner` d'une archive (les dossiers sans entrée propre sont déduits). */
export function listArchive(items: ArchiveItem[], inner: string): FmEntry[] {
  const prefix = inner ? `${inner}/` : "";
  const found = new Map<string, FmEntry>();
  for (const item of items) {
    if (!item.path.startsWith(prefix)) continue;
    const rest = item.path.slice(prefix.length);
    if (!rest) continue;
    const slash = rest.indexOf("/");
    const name = slash < 0 ? rest : rest.slice(0, slash);
    const dir = slash >= 0 || item.dir;
    const current = found.get(name);
    if (!current) found.set(name, { name, dir, link: false, size: dir ? 0 : item.size, mtime: 0 });
    else if (dir && !current.dir) found.set(name, { ...current, dir: true, size: 0 });
  }
  return [...found.values()];
}

/** Seul dossier à la racine de `inner` (« projet-main »), pour extraire son contenu sans lui. */
export function singleFolder(items: ArchiveItem[], inner: string): string | null {
  const top = listArchive(items, inner).filter((e) => e.name !== "__MACOSX");
  return top.length === 1 && top[0].dir ? top[0].name : null;
}

const ARCHIVE = /\.(zip|apk|apks|xapk|jar|aar|rar|r00|7z|tar|tgz|tbz2?|txz|cab|iso|cpio|gz|bz2|xz|zst)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

export const isArchiveName = (name: string) => ARCHIVE.test(name);
export const isImageName = (name: string) => IMAGE.test(name);

/** « projet.tar.gz » → « projet » (nom proposé pour le dossier d'extraction). */
export function archiveStem(name: string): string {
  const stem = name.replace(/(\.part\d+)?\.rar$/i, "").replace(/\.tar\.(gz|bz2|xz|zst)$/i, "").replace(ARCHIVE, "");
  return stem || name;
}

/** « nom », puis « nom (1) », « nom (2) »… tant que le nom est pris. */
export function freeName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 1; ; i++) if (!used.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

/** Noms qui existent déjà à destination. */
export function conflictsWith(names: string[], existing: FmEntry[]): string[] {
  const used = new Set(existing.map((e) => e.name));
  return names.filter((n) => used.has(n));
}

export function formatSize(bytes: number, units: string[]): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit ? value.toFixed(value < 10 ? 1 : 0) : value} ${units[unit]}`;
}
