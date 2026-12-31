/**
 * Cherry-pick, squash, renommage, suppression, réordonnancement et rebasage.
 *
 * isomorphic-git n'a pas de rebase : les commits sont rejoués ici, entièrement en
 * mémoire. Tant que tout n'a pas réussi, aucune branche ne bouge et aucun fichier n'est
 * écrit ; l'ancien état est ensuite gardé dans un point de secours. Des commits déjà
 * envoyés ne sont jamais réécrits sur place (le résultat va dans une nouvelle branche).
 */
import * as git from "isomorphic-git";

import { saveBackup, type BackupKind } from "./backups";
import {
  cacheFor,
  checkoutOrRollback,
  clearJournal,
  codeError,
  commitStaged,
  dropCache,
  ensureClean,
  ensureNoExternalOp,
  ensureUntrackedSafe,
  getStatus,
  invalidateStatus,
  journaled,
  materializeMerge,
  publishedCommits,
  recoverMerge,
  requireBranch,
  resolveOrNull,
  untrackedPaths,
  writeJournal,
  type CommitAuthor,
  type GitCtx,
  type MergeJournal,
  type MergeState,
} from "./engine";
import { fs } from "./fs";
import { diffTrees, fileFolderClashes, flatten, mergeEntry, writeFiles, type Files } from "./objects";
import { isValidRefName } from "./safetyPure";

export type RewriteAction = "pick" | "reword" | "squash" | "fixup" | "drop";
export interface RewriteItem {
  oid: string;
  action: RewriteAction;
  message?: string;
}
export interface HistoryCommit {
  oid: string;
  message: string;
  author: string;
  time: number;
  /** Déjà présent sur un serveur. */
  published: boolean;
}
export interface History {
  head: string;
  /** Commit sur lequel tout est rejoué (il n'est pas modifiable). */
  base: string;
  /** Du plus ancien au plus récent. */
  commits: HistoryCommit[];
  stoppedAt: "merge" | "root" | "limit";
}
export type MoveOutcome =
  | { kind: "uptodate" }
  | { kind: "updated"; oid: string; emptied: string[] }
  | { kind: "branch"; name: string; emptied: string[] };
export type PickOutcome =
  | { kind: "picked"; oid: string }
  | { kind: "empty" }
  | { kind: "conflict"; merge: MergeState };

const read = async (dir: string, oid: string) => (await git.readCommit({ fs, dir, oid, cache: cacheFor(dir) })).commit;
const subject = (message: string) => message.split("\n")[0];

async function ensureReady(dir: string) {
  await ensureNoExternalOp(dir);
  if ((await recoverMerge(dir)).kind === "conflict") throw codeError("MergePending");
}

/** Derniers commits réécrivables : on s'arrête à la première fusion ou au tout premier commit. */
export async function editableHistory(dir: string, limit = 30): Promise<History> {
  const branch = await requireBranch(dir);
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  if (!head) throw codeError("NothingToRewrite");
  const published = await publishedCommits(dir, 600);
  const commits: HistoryCommit[] = [];
  let oid = head;
  let commit = await read(dir, oid);
  while (commits.length < limit && commit.parent.length === 1) {
    commits.unshift({
      oid,
      message: commit.message.trim(),
      author: commit.author.name,
      time: commit.author.timestamp * 1000,
      published: published.has(oid),
    });
    oid = commit.parent[0];
    commit = await read(dir, oid);
  }
  const stoppedAt = commit.parent.length > 1 ? "merge" : commit.parent.length === 0 ? "root" : "limit";
  return { head, base: oid, commits, stoppedAt };
}

/** Commits de `base` (exclu) à `head`, du plus ancien au plus récent ; refuse les fusions. */
async function chain(dir: string, base: string, head: string): Promise<string[]> {
  const out: string[] = [];
  let oid = head;
  while (oid !== base) {
    const commit = await read(dir, oid);
    if (commit.parent.length !== 1) throw codeError("RewriteHasMerge");
    out.unshift(oid);
    oid = commit.parent[0];
    if (out.length > 500) throw codeError("RewriteTooLong");
  }
  return out;
}

/** Rejoue les commits sur `onto`. N'écrit que des objets Git : rien ne bouge dans le dépôt. */
export async function replay(ctx: GitCtx, onto: string, items: RewriteItem[]): Promise<{ head: string; emptied: string[] }> {
  const dir = ctx.dir;
  const committer = { ...ctx.author, timestamp: Math.floor(Date.now() / 1000), timezoneOffset: new Date().getTimezoneOffset() };
  const make = (tree: string, parent: string, author: CommitAuthor, message: string) =>
    git.writeCommit({ fs, dir, commit: { tree, parent: [parent], author, committer, message } });

  let files: Files = await flatten(dir, onto);
  let tip = onto;
  let tipTree = (await read(dir, onto)).tree;
  let last: { parent: string; message: string; author: CommitAuthor } | null = null;
  const emptied: string[] = [];

  for (const item of items) {
    if (item.action === "drop") continue;
    const original = await read(dir, item.oid);
    if (original.parent.length !== 1) throw codeError("RewriteHasMerge");
    const joins = item.action === "squash" || item.action === "fixup";
    if (joins && !last) throw codeError("RewriteNothingToSquash");
    if (item.action === "reword" && !item.message?.trim()) throw codeError("RewriteNeedsMessage");

    const changes = await diffTrees(dir, original.parent[0], item.oid);
    const next: Files = new Map(files);
    const conflicts: string[] = [];
    for (const c of changes) {
      const result = await mergeEntry(dir, c.before, files.get(c.path) ?? null, c.after);
      if (result === undefined) conflicts.push(c.path);
      else if (result) next.set(c.path, result);
      else next.delete(c.path);
    }
    conflicts.push(...fileFolderClashes(next.keys()));
    if (conflicts.length) {
      throw codeError("RewriteConflict", undefined, { files: conflicts.sort(), subject: subject(original.message) });
    }

    // Rien n'a changé avant ce commit : on garde l'original, son identifiant ne bouge pas.
    if (item.action === "pick" && original.parent[0] === tip) {
      last = { parent: tip, message: original.message, author: original.author };
      tip = item.oid;
      tipTree = original.tree;
      files = next;
      continue;
    }
    const tree = await writeFiles(dir, next);
    if (joins && last) {
      const extra = (item.message ?? original.message).trim();
      const message: string = item.action === "fixup" ? last.message : `${last.message.trim()}\n\n${extra}\n`;
      tip = await make(tree, last.parent, last.author, message);
      last = { parent: last.parent, message, author: last.author };
    } else {
      if (tree === tipTree && changes.length) {
        emptied.push(subject(original.message)); // déjà contenu dans la nouvelle base
        continue;
      }
      const message: string = item.action === "reword" ? `${item.message!.trim()}\n` : original.message;
      const parent = tip;
      tip = await make(tree, parent, original.author, message);
      last = { parent, message, author: original.author };
    }
    tipTree = tree;
    files = next;
  }
  return { head: tip, emptied };
}

/**
 * Déplace la branche courante de `from` à `to` et met les fichiers à jour. Exige une
 * copie de travail propre ; une coupure en route ramène l'état de départ.
 */
async function moveCurrent(dir: string, branch: string, from: string, to: string, kind: BackupKind) {
  await ensureClean(dir);
  await ensureUntrackedSafe(dir, to);
  await saveBackup(dir, kind, from, branch);
  const journal: MergeJournal = { branch, oursOid: from, theirOid: to, keep: await untrackedPaths(dir) };
  await journaled(dir, journal, async () => {
    await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: to, force: true });
    await checkoutOrRollback(dir, branch, from);
    await clearJournal(dir);
  });
  dropCache(dir);
}

/** Commits qui ne seraient plus dans la branche : s'ils ont été envoyés, on refuse. */
async function losesPublished(dir: string, old: string[], base: string, head: string): Promise<boolean> {
  const kept = new Set<string>([head]);
  let oid = head;
  for (let i = 0; i < 600 && oid !== base; i++) {
    const parent = (await read(dir, oid)).parent[0];
    if (!parent) break;
    kept.add(parent);
    oid = parent;
  }
  const published = await publishedCommits(dir, 600);
  return old.some((o) => !kept.has(o) && published.has(o));
}

async function checkNewBranch(dir: string, name: string) {
  if (!isValidRefName(name)) throw codeError("InvalidBranchName");
  if ((await git.listBranches({ fs, dir })).includes(name)) throw codeError("BranchExists");
}

/** Applique un plan (squash, renommer, supprimer, réordonner) aux derniers commits. */
export async function rewrite(
  ctx: GitCtx,
  plan: { base: string; head: string; items: RewriteItem[]; newBranch?: string }
): Promise<MoveOutcome> {
  const dir = ctx.dir;
  await ensureReady(dir);
  const branch = await requireBranch(dir);
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  if (head !== plan.head) throw codeError("HistoryChanged");
  const old = await chain(dir, plan.base, plan.head);
  const planned = new Set(plan.items.map((i) => i.oid));
  // Chaque commit doit figurer dans le plan : une suppression est toujours explicite.
  if (planned.size !== old.length || plan.items.length !== old.length || old.some((o) => !planned.has(o))) {
    throw codeError("HistoryChanged");
  }
  if (plan.newBranch !== undefined) await checkNewBranch(dir, plan.newBranch);

  const result = await replay(ctx, plan.base, plan.items);
  if (result.head === plan.head) return { kind: "uptodate" };
  if (plan.newBranch !== undefined) {
    await git.writeRef({ fs, dir, ref: `refs/heads/${plan.newBranch}`, value: result.head });
    return { kind: "branch", name: plan.newBranch, emptied: result.emptied };
  }
  if (await losesPublished(dir, old, plan.base, result.head)) throw codeError("RewritePublished");
  await moveCurrent(dir, branch, plan.head, result.head, "rewrite");
  return { kind: "updated", oid: result.head, emptied: result.emptied };
}

/** Rejoue les commits de la branche courante par-dessus `onto`. */
export async function rebaseOnto(ctx: GitCtx, onto: string, opts: { newBranch?: string } = {}): Promise<MoveOutcome> {
  const dir = ctx.dir;
  await ensureReady(dir);
  const branch = await requireBranch(dir);
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  const target = await resolveOrNull(dir, onto);
  if (!head || !target) throw codeError("NothingToRewrite");
  if (head === target) return { kind: "uptodate" };
  const [base] = (await git.findMergeBase({ fs, dir, oids: [head, target], cache: cacheFor(dir) })) ?? [];
  if (!base) throw codeError("RebaseUnrelated");
  if (base === target) return { kind: "uptodate" };
  const old = base === head ? [] : await chain(dir, base, head);
  if (opts.newBranch !== undefined) await checkNewBranch(dir, opts.newBranch);

  const result = await replay(ctx, target, old.map((oid) => ({ oid, action: "pick" as const })));
  if (opts.newBranch !== undefined) {
    await git.writeRef({ fs, dir, ref: `refs/heads/${opts.newBranch}`, value: result.head });
    return { kind: "branch", name: opts.newBranch, emptied: result.emptied };
  }
  if (await losesPublished(dir, old, base, result.head)) throw codeError("RewritePublished");
  await moveCurrent(dir, branch, head, result.head, "rebase");
  return { kind: "updated", oid: result.head, emptied: result.emptied };
}

/** Ramène la branche courante à un point de secours (l'état actuel est sauvegardé aussi). */
export async function resetToBackup(ctx: GitCtx, ref: string): Promise<MoveOutcome> {
  const dir = ctx.dir;
  await ensureReady(dir);
  const branch = await requireBranch(dir);
  if (!ref.startsWith("refs/gitpush/backup/") || !ref.endsWith(`/${branch}`)) throw codeError("BackupOtherBranch");
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  const target = await resolveOrNull(dir, ref);
  if (!head || !target) throw codeError("NothingToRewrite");
  if (head === target) return { kind: "uptodate" };
  const published = await publishedCommits(dir, 600);
  if (published.has(head)) {
    const bases = await git.findMergeBase({ fs, dir, oids: [head, target], cache: cacheFor(dir) });
    if (!bases?.includes(head)) throw codeError("RewritePublished");
  }
  await moveCurrent(dir, branch, head, target, "reset");
  return { kind: "updated", oid: target, emptied: [] };
}

/**
 * Reprend les changements d'un commit sur la branche courante, en gardant son auteur.
 * En cas de conflit : mêmes écran et boutons que pour une fusion (résoudre ou abandonner).
 */
export async function cherryPick(ctx: GitCtx, oid: string): Promise<PickOutcome> {
  const dir = ctx.dir;
  await ensureReady(dir);
  const branch = await requireBranch(dir);
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  if (!head) throw codeError("NothingToRewrite");
  const picked = await read(dir, oid);
  if (picked.parent.length > 1) throw codeError("PickMerge");
  if (head === oid || (await git.isDescendent({ fs, dir, oid: head, ancestor: oid, depth: -1, cache: cacheFor(dir) }))) {
    throw codeError("PickAlready");
  }
  await ensureClean(dir);
  await ensureUntrackedSafe(dir, oid);

  const journal: MergeJournal = { branch, oursOid: head, theirOid: oid, keep: await untrackedPaths(dir) };
  return journaled(dir, journal, async (): Promise<PickOutcome> => {
    const label = `${oid.slice(0, 7)} ${subject(picked.message)}`;
    const { conflicts, touched } = await materializeMerge(dir, picked.parent[0] ?? null, head, oid, { ours: branch, theirs: label });
    const merge: MergeState = {
      kind: "pick",
      author: picked.author,
      oursOid: head,
      theirOid: oid,
      label,
      message: picked.message.trim(),
      conflicts,
      resolved: [],
      touched,
    };
    if (conflicts.length) {
      await writeJournal(dir, { ...journal, merge });
      return { kind: "conflict", merge };
    }
    invalidateStatus(dir);
    if (!(await getStatus(dir)).some((s) => s.staged)) {
      await clearJournal(dir);
      return { kind: "empty" };
    }
    const commit = await commitStaged(ctx, merge.message, [head], { author: picked.author, modesFrom: [head, oid] });
    await clearJournal(dir);
    return { kind: "picked", oid: commit };
  });
}
