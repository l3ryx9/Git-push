/**
 * Arbres Git manipulés en mémoire (« chemin -> contenu »), sans toucher à la copie de
 * travail : sert au stash et à la réécriture d'historique. Tant qu'aucune référence
 * n'est déplacée, rien de ce qui est calculé ici ne change le dépôt de l'utilisateur.
 */
import * as git from "isomorphic-git";

import { isBinary, merge3 } from "./diff";
import { cacheFor } from "./engine";
import { decodeUtf8, encodeUtf8, fs } from "./fs";

export interface Entry {
  oid: string;
  /** « 100644 », « 100755 », « 120000 » (lien) ou « 160000 » (sous-module). */
  mode: string;
}
export type Files = Map<string, Entry>;
export interface PathChange {
  path: string;
  before: Entry | null;
  after: Entry | null;
}

export const EMPTY_TREE_OID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const octal = (mode: number) => mode.toString(8);
export const sameEntry = (a: Entry | null | undefined, b: Entry | null | undefined) =>
  (!a && !b) || (!!a && !!b && a.oid === b.oid && a.mode === b.mode);
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

async function entryOf(node: any): Promise<Entry | null> {
  if (!node || (await node.type()) === "tree") return null;
  return { oid: await node.oid(), mode: octal(await node.mode()) };
}

/** Fichiers qui diffèrent entre deux révisions (les sous-arbres identiques ne sont pas parcourus). */
export async function diffTrees(dir: string, a: string, b: string): Promise<PathChange[]> {
  const out: PathChange[] = [];
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.TREE({ ref: a }), git.TREE({ ref: b })],
    map: async (filepath: string, nodes: any[]) => {
      if (filepath === ".") return undefined;
      const [A, B] = nodes;
      const types = await Promise.all([A, B].map((n) => (n ? n.type() : null)));
      if (types[0] === "tree" && types[1] === "tree" && (await A.oid()) === (await B.oid())) return null;
      const [before, after] = await Promise.all([entryOf(A), entryOf(B)]);
      if (!sameEntry(before, after)) out.push({ path: filepath, before, after });
      return undefined;
    },
  });
  return out;
}

/** Tous les fichiers d'une révision. */
export async function flatten(dir: string, ref: string): Promise<Files> {
  const out: Files = new Map();
  for (const c of await diffTrees(dir, EMPTY_TREE_OID, ref)) if (c.after) out.set(c.path, c.after);
  return out;
}

/** Contenu de l'index (ce qui serait commité). */
export async function indexFiles(dir: string): Promise<Files> {
  const out: Files = new Map();
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.STAGE()],
    map: async (filepath: string, nodes: any[]) => {
      if (filepath === ".") return undefined;
      const e = await entryOf(nodes[0]);
      if (e) out.set(filepath, e);
      return undefined;
    },
  });
  return out;
}

/** Un chemin est-il à la fois un fichier et un dossier ? (arbre impossible à écrire) */
export function fileFolderClashes(files: Iterable<string>): string[] {
  const all = new Set(files);
  const out = new Set<string>();
  for (const p of all) {
    let i = p.lastIndexOf("/");
    while (i > 0) {
      const parent = p.slice(0, i);
      if (all.has(parent)) out.add(parent);
      i = parent.lastIndexOf("/");
    }
  }
  return [...out];
}

/** Écrit les objets « arbre » correspondant à la liste et renvoie l'oid de la racine. */
export async function writeFiles(dir: string, files: Files): Promise<string> {
  type Node = { blobs: [string, Entry][]; dirs: Map<string, Node> };
  const make = (): Node => ({ blobs: [], dirs: new Map() });
  const root = make();
  for (const [path, entry] of files) {
    const parts = path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part);
      if (!next) node.dirs.set(part, (next = make()));
      node = next;
    }
    node.blobs.push([parts[parts.length - 1], entry]);
  }
  const write = async (node: Node): Promise<string> => {
    const tree: any[] = [];
    for (const [name, child] of node.dirs) tree.push({ path: name, mode: "040000", oid: await write(child), type: "tree" });
    for (const [name, e] of node.blobs) {
      tree.push({ path: name, mode: e.mode, oid: e.oid, type: e.mode === "160000" ? "commit" : "blob" });
    }
    return git.writeTree({ fs, dir, tree });
  };
  return write(root);
}

export async function readOid(dir: string, oid: string): Promise<Uint8Array> {
  return (await git.readBlob({ fs, dir, oid, cache: cacheFor(dir) })).blob;
}

export async function writeBytes(dir: string, bytes: Uint8Array): Promise<string> {
  return git.writeBlob({ fs, dir, blob: bytes });
}

/** Texte UTF-8 fidèle à l'octet près, ou null (binaire, autre encodage) : on ne fusionne pas. */
export function exactText(bytes: Uint8Array): string | null {
  if (isBinary(bytes)) return null;
  const text = decodeUtf8(bytes);
  return sameBytes(encodeUtf8(text), bytes) ? text : null;
}

/**
 * Fusion à trois voies d'un seul fichier. `undefined` = conflit : l'appelant ne doit
 * alors rien écrire.
 */
export async function mergeEntry(dir: string, base: Entry | null, ours: Entry | null, theirs: Entry | null): Promise<Entry | null | undefined> {
  if (sameEntry(base, theirs)) return ours;
  if (sameEntry(base, ours) || sameEntry(ours, theirs)) return theirs;
  if (!ours || !theirs) return undefined; // modifié d'un côté, supprimé de l'autre
  if ([ours, theirs, base].some((e) => e && (e.mode === "120000" || e.mode === "160000"))) return undefined;
  const mode = base && ours.mode === base.mode ? theirs.mode : ours.mode;
  if (ours.oid === theirs.oid) return { oid: ours.oid, mode };
  if (base && ours.oid === base.oid) return { oid: theirs.oid, mode };
  if (base && theirs.oid === base.oid) return { oid: ours.oid, mode };
  const [b, o, t] = await Promise.all([
    base ? readOid(dir, base.oid) : Promise.resolve(new Uint8Array(0)),
    readOid(dir, ours.oid),
    readOid(dir, theirs.oid),
  ]);
  const [bt, ot, tt] = [exactText(b), exactText(o), exactText(t)];
  if (bt === null || ot === null || tt === null) return undefined;
  const r = merge3(bt, ot, tt, { ours: "ours", theirs: "theirs" });
  if (!r.clean) return undefined;
  return { oid: await writeBytes(dir, encodeUtf8(r.text)), mode };
}
