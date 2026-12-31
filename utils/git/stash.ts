/**
 * Mise de côté (stash), au format de git : le terminal voit les mêmes entrées.
 *
 * Écrite ici plutôt que reprise d'isomorphic-git, dont le « stash » écrase la copie de
 * travail sans vérifier les conflits. Règles :
 *  - rien n'est retiré des fichiers avant que le contenu soit relu depuis Git ;
 *  - une reprise est « tout ou rien » : au moindre conflit, aucun fichier n'est écrit ;
 *  - une entrée supprimée reste récupérable (voir backups.ts).
 */
import * as git from "isomorphic-git";

import { saveBackup } from "./backups";
import {
  cacheFor,
  codeError,
  currentBranch,
  ensureClean,
  ensureNoExternalOp,
  ensureUntrackedSafe,
  getStatus,
  invalidateStatus,
  recoverMerge,
  resolveOrNull,
  type FileStatus,
  type GitCtx,
} from "./engine";
import { decodeUtf8, encodeUtf8, fs, movePath, pathInfo, readBytes, removePath, writeBytesDeep } from "./fs";
import {
  diffTrees,
  fileFolderClashes,
  flatten,
  indexFiles,
  mergeEntry,
  readOid,
  sameBytes,
  sameEntry,
  writeBytes,
  writeFiles,
  type Entry,
  type Files,
} from "./objects";
import { isValidRefName, lostExecutableBit } from "./safetyPure";

export interface StashEntry {
  index: number;
  oid: string;
  message: string;
  time: number;
}

const logPath = (dir: string) => `${dir}/.git/logs/refs/stash`;
const ZERO = "0".repeat(40);
const isUntracked = (s: FileStatus) => s.row[0] === 0 && s.row[2] === 0;

/** Lignes du journal, de la plus ancienne à la plus récente (ordre de git). */
async function readLog(dir: string): Promise<string[]> {
  const bytes = await readBytes(logPath(dir));
  return bytes ? decodeUtf8(bytes).split("\n").filter(Boolean) : [];
}

async function writeLog(dir: string, lines: string[]) {
  if (!lines.length) {
    await removePath(logPath(dir));
    await git.deleteRef({ fs, dir, ref: "refs/stash" }).catch(() => undefined);
    return;
  }
  // Fichier temporaire puis renommage : la liste n'est jamais lue à moitié écrite.
  const tmp = `${logPath(dir)}.tmp`;
  await writeBytesDeep(tmp, encodeUtf8(lines.join("\n") + "\n"));
  await movePath(tmp, logPath(dir));
  await git.writeRef({ fs, dir, ref: "refs/stash", value: lines[lines.length - 1].split(" ")[1], force: true });
}

export async function listStashes(dir: string): Promise<StashEntry[]> {
  const lines = (await readLog(dir)).reverse();
  return lines.map((line, index) => {
    const [meta, ...rest] = line.split("\t");
    const parts = meta.split(" ");
    return { index, oid: parts[1], time: Number(parts[parts.length - 2]) * 1000, message: rest.join("\t") };
  });
}

function logLine(ctx: GitCtx, previous: string, oid: string, message: string): string {
  const offset = -new Date().getTimezoneOffset();
  const abs = Math.abs(offset);
  const zone = `${offset < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")}`;
  const clean = (s: string) => s.replace(/[<>\n\t]/g, " ").trim();
  return `${previous} ${oid} ${clean(ctx.author.name)} <${clean(ctx.author.email)}> ${Math.floor(Date.now() / 1000)} ${zone}\t${clean(message)}`;
}

async function ensureNoPendingMerge(dir: string) {
  await ensureNoExternalOp(dir);
  if ((await recoverMerge(dir)).kind === "conflict") throw codeError("MergePending");
}

export async function pushStash(
  ctx: GitCtx,
  opts: { message?: string; includeUntracked?: boolean } = {}
): Promise<{ oid: string; files: number; kept: string[] }> {
  const dir = ctx.dir;
  await ensureNoPendingMerge(dir);
  const head = await resolveOrNull(dir, "HEAD");
  if (!head) throw codeError("StashNeedsCommit");
  invalidateStatus(dir);
  const items = (await getStatus(dir)).filter((s) => opts.includeUntracked || !isUntracked(s));
  if (!items.length) throw codeError("NothingToStash");

  const [headFiles, index] = await Promise.all([flatten(dir, head), indexFiles(dir)]);
  // Le stockage Android perd le bit exécutable : on reprend celui du dernier commit.
  for (const [path, e] of index) {
    const h = headFiles.get(path);
    if (h && lostExecutableBit(parseInt(h.mode, 8), parseInt(e.mode, 8))) index.set(path, { oid: e.oid, mode: h.mode });
  }
  const special = (e?: Entry) => !!e && (e.mode === "120000" || e.mode === "160000");
  const unsupported = items.filter((i) => special(headFiles.get(i.path)) || special(index.get(i.path))).map((i) => i.path);
  if (unsupported.length) throw codeError("StashUnsupported", undefined, { files: unsupported });

  const work: Files = new Map(index);
  const untracked: Files = new Map();
  const saved = new Map<string, Uint8Array | null>();
  for (const item of items) {
    const info = await pathInfo(`${dir}/${item.path}`);
    if (info.isDirectory) throw codeError("StashUnsupported", undefined, { files: [item.path] });
    const bytes = await readBytes(`${dir}/${item.path}`);
    saved.set(item.path, bytes);
    const mode = index.get(item.path)?.mode ?? headFiles.get(item.path)?.mode ?? "100644";
    const entry = bytes ? { oid: await writeBytes(dir, bytes), mode } : null;
    // Relecture : on ne retirera un fichier que si Git sait le rendre à l'identique.
    if (entry && !sameBytes(await readOid(dir, entry.oid), bytes!)) throw codeError("StashFailed", undefined, { files: [item.path] });
    if (isUntracked(item)) {
      if (entry) untracked.set(item.path, entry);
    } else if (entry) work.set(item.path, entry);
    else work.delete(item.path);
  }

  const branch = (await currentBranch(dir)) ?? "(no branch)";
  const { commit: headCommit } = await git.readCommit({ fs, dir, oid: head, cache: cacheFor(dir) });
  const label = `${branch}: ${head.slice(0, 7)} ${headCommit.message.split("\n")[0]}`;
  const who = { ...ctx.author, timestamp: Math.floor(Date.now() / 1000), timezoneOffset: new Date().getTimezoneOffset() };
  const make = async (files: Files, parent: string[], message: string) =>
    git.writeCommit({
      fs,
      dir,
      commit: { tree: await writeFiles(dir, files), parent, author: who, committer: who, message: `${message}\n` },
    });
  const indexCommit = await make(index, [head], `index on ${label}`);
  const parents = [head, indexCommit];
  if (untracked.size) parents.push(await make(untracked, [], `untracked files on ${label}`));
  const message = opts.message?.trim() ? `On ${branch}: ${opts.message.trim().split("\n")[0]}` : `WIP on ${label}`;
  const oid = await make(work, parents, message);

  const lines = await readLog(dir);
  const previous = lines.length ? lines[lines.length - 1].split(" ")[1] : ZERO;
  await writeLog(dir, [...lines, logLine(ctx, previous, oid, message)]);

  // À partir d'ici le travail est en sécurité dans Git : on peut nettoyer la copie de travail.
  const kept: string[] = [];
  const restore: [string, Entry][] = [];
  for (const item of items) {
    const abs = `${dir}/${item.path}`;
    const now = await readBytes(abs);
    const before = saved.get(item.path) ?? null;
    if (now === null ? before !== null : before === null || !sameBytes(now, before)) {
      kept.push(item.path); // modifié entre-temps (terminal…) : on n'y touche pas
      continue;
    }
    const original = headFiles.get(item.path);
    if (original) restore.push([item.path, original]);
    else {
      if (now !== null) await removePath(abs);
      await git.remove({ fs, dir, filepath: item.path, cache: cacheFor(dir) }).catch(() => undefined);
    }
  }
  for (const [path, entry] of restore) {
    await writeBytesDeep(`${dir}/${path}`, await readOid(dir, entry.oid));
    await git.resetIndex({ fs, dir, filepath: path, cache: cacheFor(dir) });
  }
  invalidateStatus(dir);
  return { oid, files: items.length - kept.length, kept };
}

/** Peut-on écrire un fichier à cet endroit sans écraser un dossier ou traverser un fichier ? */
async function blockedByDisk(dir: string, path: string, removed: Set<string>): Promise<boolean> {
  if ((await pathInfo(`${dir}/${path}`)).isDirectory) return true;
  let i = path.lastIndexOf("/");
  while (i > 0) {
    const parent = path.slice(0, i);
    const info = await pathInfo(`${dir}/${parent}`);
    if (info.exists && !info.isDirectory && !removed.has(parent)) return true;
    i = parent.lastIndexOf("/");
  }
  return false;
}

export async function applyStash(ctx: GitCtx, n: number, opts: { drop?: boolean } = {}): Promise<{ files: number }> {
  const dir = ctx.dir;
  await ensureNoPendingMerge(dir);
  const entry = (await listStashes(dir))[n];
  if (!entry) throw codeError("StashMissing");
  const { commit } = await git.readCommit({ fs, dir, oid: entry.oid, cache: cacheFor(dir) });
  const [base, indexCommit, untrackedCommit] = commit.parent;
  if (!base || !indexCommit) throw codeError("StashUnsupported", undefined, { files: [] });
  const head = await resolveOrNull(dir, "HEAD");
  if (!head) throw codeError("StashNeedsCommit");

  const changed = new Set<string>();
  for (const c of await diffTrees(dir, base, entry.oid)) changed.add(c.path);
  for (const c of await diffTrees(dir, base, indexCommit)) changed.add(c.path);
  const [baseFiles, workFiles, indexed, headFiles, untracked] = await Promise.all([
    flatten(dir, base),
    flatten(dir, entry.oid),
    flatten(dir, indexCommit),
    flatten(dir, head),
    untrackedCommit ? flatten(dir, untrackedCommit) : Promise.resolve(new Map<string, Entry>()),
  ]);

  invalidateStatus(dir);
  const dirty = (await getStatus(dir)).filter((s) => changed.has(s.path) && !isUntracked(s)).map((s) => s.path);
  if (dirty.length) throw codeError("DirtyWorktree", undefined, { files: dirty });

  const conflicts = new Set<string>();
  const plan = new Map<string, Entry | null>();
  for (const path of changed) {
    const ours = headFiles.get(path) ?? null;
    const result = await mergeEntry(dir, baseFiles.get(path) ?? null, ours, workFiles.get(path) ?? null);
    if (result === undefined) {
      conflicts.add(path);
      continue;
    }
    // Un fichier non suivi occupe déjà la place : on ne l'écrase que s'il est identique.
    if (!ours && result) {
      const there = await readBytes(`${dir}/${path}`);
      if (there && !sameBytes(there, await readOid(dir, result.oid))) conflicts.add(path);
    }
    plan.set(path, result);
  }
  for (const [path, e] of untracked) {
    const there = await readBytes(`${dir}/${path}`);
    const tracked = headFiles.get(path);
    if ((tracked && tracked.oid !== e.oid) || (there && !sameBytes(there, await readOid(dir, e.oid)))) conflicts.add(path);
    else if (!tracked) plan.set(path, e);
  }

  const removed = new Set([...plan].filter(([p, e]) => !e && headFiles.has(p)).map(([p]) => p));
  const final = new Set([...headFiles.keys()].filter((p) => !removed.has(p)));
  for (const [path, e] of plan) if (e) final.add(path);
  for (const path of fileFolderClashes(final)) conflicts.add(path);
  for (const [path, e] of plan) if (e && (await blockedByDisk(dir, path, removed))) conflicts.add(path);
  if (conflicts.size) throw codeError("StashConflict", undefined, { files: [...conflicts].sort() });

  for (const path of removed) await removePath(`${dir}/${path}`);
  for (const [path, e] of plan) {
    if (e && !sameEntry(e, headFiles.get(path))) await writeBytesDeep(`${dir}/${path}`, await readOid(dir, e.oid));
  }

  // Rétablit ce qui était « préparé » au moment de la mise de côté.
  const cache = cacheFor(dir);
  for (const path of changed) {
    const before = baseFiles.get(path) ?? null;
    const staged = indexed.get(path) ?? null;
    if (sameEntry(before, staged)) continue;
    let target: Entry | null;
    if (sameEntry(staged, workFiles.get(path) ?? null)) target = plan.get(path) ?? null;
    else if (sameEntry(headFiles.get(path) ?? null, before)) target = staged; // préparé en partie
    else continue;
    if (target) await git.updateIndex({ fs, dir, filepath: path, oid: target.oid, mode: parseInt(target.mode, 8), add: true, cache });
    else await git.remove({ fs, dir, filepath: path, cache });
  }
  invalidateStatus(dir);
  if (opts.drop) await dropStash(dir, n);
  return { files: plan.size };
}

/** Retire une entrée de la liste ; son contenu reste accroché à un point de secours. */
export async function dropStash(dir: string, n: number): Promise<void> {
  const lines = await readLog(dir);
  const at = lines.length - 1 - n;
  if (n < 0 || at < 0) throw codeError("StashMissing");
  await saveBackup(dir, "stash", lines[at].split(" ")[1], (await currentBranch(dir)) ?? "HEAD");
  lines.splice(at, 1);
  await writeLog(dir, lines);
}

/** Remet dans la liste une mise de côté supprimée (depuis son point de secours). */
export async function restoreStash(ctx: GitCtx, ref: string): Promise<void> {
  const oid = await git.resolveRef({ fs, dir: ctx.dir, ref });
  const { commit } = await git.readCommit({ fs, dir: ctx.dir, oid, cache: cacheFor(ctx.dir) });
  if (commit.parent.length < 2) throw codeError("StashUnsupported", undefined, { files: [] });
  const lines = await readLog(ctx.dir);
  const previous = lines.length ? lines[lines.length - 1].split(" ")[1] : ZERO;
  await writeLog(ctx.dir, [...lines, logLine(ctx, previous, oid, commit.message.split("\n")[0])]);
}

/** Crée une branche là où la mise de côté a été faite, puis la reprend (aucun conflit possible). */
export async function stashToBranch(ctx: GitCtx, n: number, name: string): Promise<void> {
  const dir = ctx.dir;
  await ensureNoPendingMerge(dir);
  if (!isValidRefName(name)) throw codeError("InvalidBranchName");
  if ((await git.listBranches({ fs, dir })).includes(name)) throw codeError("BranchExists");
  const entry = (await listStashes(dir))[n];
  if (!entry) throw codeError("StashMissing");
  const { commit } = await git.readCommit({ fs, dir, oid: entry.oid, cache: cacheFor(dir) });
  await ensureClean(dir);
  await ensureUntrackedSafe(dir, commit.parent[0]);
  await git.branch({ fs, dir, ref: name, object: commit.parent[0] });
  await git.checkout({ fs, dir, ref: name, cache: cacheFor(dir) });
  invalidateStatus(dir);
  await applyStash(ctx, n, { drop: true });
}
