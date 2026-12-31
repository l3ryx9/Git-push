/**
 * Préparer (ou retirer) seulement certaines lignes d'un fichier. Seul l'index change :
 * le fichier dans la copie de travail n'est jamais réécrit.
 */
import * as git from "isomorphic-git";

import { cacheFor, codeError, ensureNoExternalOp, invalidateStatus, resolveOrNull } from "./engine";
import { encodeUtf8, fs, readBytes } from "./fs";
import { applySelection } from "./linesPure";
import { exactText, octal, writeBytes, type Entry } from "./objects";
import { lostExecutableBit } from "./safetyPure";

/** « stage » : index -> fichier ; « unstage » : index -> dernier commit. */
export type LineSide = "stage" | "unstage";
export type LinePair = { ok: true; from: string; to: string } | { ok: false; reason: "binary" | "deleted" | "special" };

/** Entrée d'un fichier dans l'index, sans parcourir le reste du dépôt. */
async function indexEntry(dir: string, path: string): Promise<Entry | null> {
  let found: Entry | null = null;
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.STAGE()],
    map: async (filepath: string, nodes: any[]) => {
      if (filepath === ".") return undefined;
      if (filepath !== path) return path.startsWith(`${filepath}/`) ? undefined : null;
      const node = nodes[0];
      if (node && (await node.type()) !== "tree") found = { oid: await node.oid(), mode: octal(await node.mode()) };
      return null;
    },
  });
  return found;
}

async function headEntry(dir: string, path: string): Promise<Entry | null> {
  const head = await resolveOrNull(dir, "HEAD");
  if (!head) return null;
  let found: Entry | null = null;
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.TREE({ ref: head })],
    map: async (filepath: string, nodes: any[]) => {
      if (filepath === ".") return undefined;
      if (filepath !== path) return path.startsWith(`${filepath}/`) ? undefined : null;
      const node = nodes[0];
      if (node && (await node.type()) !== "tree") found = { oid: await node.oid(), mode: octal(await node.mode()) };
      return null;
    },
  });
  return found;
}

const blobText = async (dir: string, e: Entry | null) =>
  e ? exactText((await git.readBlob({ fs, dir, oid: e.oid, cache: cacheFor(dir) })).blob) : "";

const special = (e: Entry | null) => !!e && (e.mode === "120000" || e.mode === "160000");

async function sides(dir: string, path: string, side: LineSide) {
  const [index, head] = await Promise.all([indexEntry(dir, path), headEntry(dir, path)]);
  if (special(index) || special(head)) return { pair: { ok: false, reason: "special" } as LinePair, index, head };
  const from = await blobText(dir, index);
  let to: string | null;
  if (side === "stage") {
    const bytes = await readBytes(`${dir}/${path}`);
    if (!bytes) return { pair: { ok: false, reason: "deleted" } as LinePair, index, head };
    to = exactText(bytes);
    // core.autocrlf : git enregistrerait les fins de ligne « LF ».
    const crlf = await git.getConfig({ fs, dir, path: "core.autocrlf" });
    if (to !== null && (crlf === true || crlf === "true" || crlf === "input")) to = to.replace(/\r\n/g, "\n");
  } else {
    if (!index) return { pair: { ok: false, reason: "deleted" } as LinePair, index, head };
    to = await blobText(dir, head);
  }
  const pair: LinePair = from === null || to === null ? { ok: false, reason: "binary" } : { ok: true, from, to };
  return { pair, index, head };
}

export async function linePair(dir: string, path: string, side: LineSide): Promise<LinePair> {
  return (await sides(dir, path, side)).pair;
}

/**
 * Applique les lignes choisies. `seen` est ce qui était affiché : si le fichier a changé
 * entre-temps, les numéros choisis ne veulent plus rien dire, on refuse.
 */
export async function applyLines(
  dir: string,
  path: string,
  side: LineSide,
  selected: Set<number>,
  seen: { from: string; to: string }
): Promise<void> {
  await ensureNoExternalOp(dir);
  if (!selected.size) return;
  const { pair, index, head } = await sides(dir, path, side);
  if (!pair.ok || pair.from !== seen.from || pair.to !== seen.to) throw codeError("FileChanged");
  const next = applySelection(pair.from, pair.to, selected);
  const cache = cacheFor(dir);
  if (side === "stage" && next === pair.to) {
    await git.add({ fs, dir, filepath: path, cache });
  } else if (side === "unstage" && head && next === pair.to) {
    await git.resetIndex({ fs, dir, filepath: path, cache });
  } else if (!head && next === "" && (side === "unstage" || !index)) {
    if (index) await git.remove({ fs, dir, filepath: path, cache });
  } else {
    let mode = index?.mode ?? head?.mode ?? "100644";
    if (head && lostExecutableBit(parseInt(head.mode, 8), parseInt(mode, 8))) mode = head.mode;
    const oid = await writeBytes(dir, encodeUtf8(next));
    await git.updateIndex({ fs, dir, filepath: path, oid, mode: parseInt(mode, 8), add: true, cache });
  }
  invalidateStatus(dir);
}
