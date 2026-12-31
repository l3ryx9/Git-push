/**
 * Moteur Git local — enveloppe isomorphic-git pour Git-Push.
 *
 * Module SANS React : il est utilisé par l'interface ET par la tâche de
 * synchronisation en arrière-plan.
 */
import { Buffer } from "buffer";
import * as git from "isomorphic-git";

import { createDirMemo, findSecrets, isBlockingSecret } from "@/utils/ai/pure";
import { exactText, hasConflictMarkers, isBinary, merge3 } from "./diff";
import { decodeUtf8, encodeUtf8, fs, movePath, onRepoWrite, pathExists, pathInfo, readBytes, removePath, writeBytesDeep } from "./fs";
import { http, httpInsecure } from "./http";
import { isSshUrl, sshHttpClient, transportUrl, type SshRunner } from "./sshPure";
import { buildGitGraph, type GitGraphData } from "./graphPure";
import { autoStagePaths, isSensitiveFile, stripForeignAuth, untrackedAtRisk, untrackedFromMatrix } from "./securityPure";
import { isLfsPointer, lfsPatterns, matchesPattern } from "./lfsPure";
import { isCappedCount, isMassDeletion, isValidRefName, lostExecutableBit, MODE_EXEC, overlapPaths } from "./safetyPure";
export type { GraphCommit, GitGraphData } from "./graphPure";

export type Author = { name: string; email: string };
export type Creds = { username: string; password: string } | null;
export type Progress = { phase: string; loaded: number; total?: number };

export interface GitCtx {
  dir: string;
  creds: Creds;
  author: Author;
  remote: string;
  /** Dépôt dont la vérification SSL est désactivée (certificat auto-signé). */
  insecure?: boolean;
  /**
   * Hôtes autorisés à recevoir `creds` (AUDIT-001). Toute requête vers un autre hôte
   * (autre remote, URL modifiée, redirection) part SANS en-tête Authorization.
   */
  credHosts?: string[];
  onProgress?: (p: Progress) => void;
  /** Exécute une commande Git sur un serveur SSH (adresses git@… et ssh://…). */
  ssh?: SshRunner;
}

export type FileKind = "new" | "added" | "modified" | "deleted";
export interface FileStatus {
  path: string;
  kind: FileKind;
  staged: boolean;
  unstaged: boolean;
  row: [number, number, number];
}

export interface MergeState {
  oursOid: string;
  theirOid: string;
  label: string;
  message: string;
  conflicts: string[];
  resolved: string[];
  touched: string[];
  /** « pick » : reprise d'un seul commit (cherry-pick) ; son auteur est conservé. */
  kind?: "pick";
  author?: CommitAuthor;
}

export type CommitAuthor = Author & { timestamp: number; timezoneOffset: number };

export type MergeOutcome =
  | { kind: "uptodate" }
  | { kind: "fastforward"; oid: string }
  | { kind: "merged"; oid: string }
  | { kind: "conflict"; merge: MergeState };

export interface SyncSummary {
  committed: number;
  pulled: "uptodate" | "fastforward" | "merged" | "conflict";
  pushed: boolean;
  conflicts: string[];
  /** Fichiers sensibles non suivis laissés hors du commit automatique (AUDIT-006). */
  skippedSensitive?: string[];
}

export type Change = { path: string; kind: "added" | "modified" | "deleted"; a: string | null; b: string | null };

// ─── Erreurs ──────────────────────────────────────────────────────────────────

export function codeError(code: string, message?: string, data?: unknown): Error & { code: string; data?: unknown } {
  const e = new Error(message ?? code) as Error & { code: string; data?: unknown };
  e.code = code;
  e.data = data;
  return e;
}

export function isNetworkError(e: any): boolean {
  if (!e) return false;
  if (typeof e.code === "string" && e.code.startsWith("Ssh")) return e.code === "SshNetwork";
  if (e.code === "HttpError") {
    const s = Number(e.data?.statusCode);
    return s >= 500 || s === 408 || s === 429;
  }
  const msg = String(e.message ?? e).toLowerCase();
  return /network|timeout|timed out|failed to connect|unable to resolve host|unknownhost|enotfound|econnreset|econnrefused|offline|internet|socket|connection (reset|refused|abort)/.test(
    msg
  );
}

// ─── Cache (packfiles gardés en mémoire entre les commandes) ──────────────────

const caches = new Map<string, object>();
export function cacheFor(dir: string): object {
  let c = caches.get(dir);
  if (!c) {
    c = {};
    caches.set(dir, c);
  }
  return c;
}
export function dropCache(dir: string) {
  caches.delete(dir);
  invalidateStatus(dir);
}

/** Client HTTP du dépôt : les identifiants ne quittent jamais les hôtes autorisés (AUDIT-001). */
function httpFor(ctx: GitCtx): git.HttpClient {
  const base = ctx.insecure ? httpInsecure : http;
  return {
    request: (req: git.GitHttpRequest) => base.request({ ...req, headers: stripForeignAuth(req.url, req.headers, ctx.credHosts) }),
  };
}

/**
 * Ce qu'il faut passer à isomorphic-git pour joindre un remote : HTTP (avec les identifiants
 * du dépôt) ou SSH (avec la clé du téléphone, sans jamais envoyer de mot de passe).
 */
async function transport(ctx: GitCtx, remote: string, push = false): Promise<any> {
  const read = async (key: string) => (await git.getConfig({ fs, dir: ctx.dir, path: `remote.${remote}.${key}` })) as string | undefined;
  const address = (push ? await read("pushurl") : undefined) ?? (await read("url")) ?? "";
  if (!isSshUrl(address)) return { http: httpFor(ctx), ...remoteOpts(ctx) };
  return sshTransport(ctx, address);
}

function sshTransport(ctx: GitCtx, address: string) {
  if (!ctx.ssh) throw codeError("SshUnavailable");
  const { onProgress } = remoteOpts(ctx) as { onProgress?: git.ProgressCallback };
  return { http: sshHttpClient(ctx.ssh), url: transportUrl(address), onProgress };
}

function remoteOpts(ctx: GitCtx) {
  const opts: Record<string, unknown> = {};
  if (ctx.creds) {
    const { username, password } = ctx.creds;
    opts.headers = { Authorization: "Basic " + Buffer.from(`${username}:${password}`, "utf8").toString("base64") };
    opts.onAuth = () => ({ username, password });
  }
  if (ctx.onProgress) {
    const cb = ctx.onProgress;
    let yieldedAt = Date.now();
    opts.onProgress = (p: { phase: string; loaded: number; total?: number }) => {
      cb({ phase: p.phase, loaded: p.loaded, total: p.total });
      // La lecture du paquet reçu est un long calcul : sans rendre la main, ni l'affichage
      // ni les boutons ne répondent. isomorphic-git attend cette promesse.
      if (Date.now() - yieldedAt < 100) return undefined;
      yieldedAt = Date.now();
      return new Promise<void>((ok) => setTimeout(ok, 0));
    };
  }
  return opts;
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// ─── Références ───────────────────────────────────────────────────────────────

export async function resolveOrNull(dir: string, ref: string): Promise<string | null> {
  try {
    return await git.resolveRef({ fs, dir, ref });
  } catch {
    return null;
  }
}

export async function currentBranch(dir: string): Promise<string | null> {
  try {
    return (await git.currentBranch({ fs, dir, fullname: false })) || null;
  } catch {
    return null;
  }
}

export async function requireBranch(dir: string): Promise<string> {
  const b = await currentBranch(dir);
  if (!b) throw codeError("NoBranch");
  return b;
}

// ─── Clone / configuration ────────────────────────────────────────────────────

export async function cloneRepo(
  ctx: GitCtx,
  url: string,
  opts: { ref?: string; depth?: number; singleBranch?: boolean }
): Promise<void> {
  const dir = ctx.dir;
  const ssh = isSshUrl(url);
  await git.clone({
    fs,
    dir,
    ref: opts.ref || undefined,
    singleBranch: !!opts.singleBranch,
    depth: opts.depth && opts.depth > 0 ? opts.depth : undefined,
    cache: cacheFor(dir),
    ...(ssh ? sshTransport(ctx, url) : { http: httpFor(ctx), url, ...remoteOpts(ctx) }),
  });
  // isomorphic-git a enregistré l'adresse factice du transport : on remet la vraie.
  if (ssh) await git.setConfig({ fs, dir, path: "remote.origin.url", value: url });
  // Dépôt distant vide : on place HEAD sur une branche « main » non née.
  if (!(await resolveOrNull(dir, "HEAD"))) {
    await git.writeRef({ fs, dir, ref: "HEAD", value: `refs/heads/${opts.ref || "main"}`, symbolic: true, force: true });
  }
  await setAuthor(dir, ctx.author);
}

/** Crée un dépôt Git local vide (branche initiale non née) dans un dossier existant. */
export async function initRepo(dir: string, author: Author, branch = "main"): Promise<void> {
  await git.init({ fs, dir, defaultBranch: branch });
  await setAuthor(dir, author);
}

export async function setAuthor(dir: string, author: Author) {
  if (author.name) await git.setConfig({ fs, dir, path: "user.name", value: author.name });
  if (author.email) await git.setConfig({ fs, dir, path: "user.email", value: author.email });
}

// ─── Statut / index ───────────────────────────────────────────────────────────

// Le statut (comparaison HEAD / index / fichiers) est la lecture la plus coûteuse : on mémorise
// brièvement le résultat et on partage les calculs simultanés. Toute écriture sous le dossier du
// dépôt (voir fs.onRepoWrite) invalide le cache, où que se trouve ce dossier.
const statusMemo = createDirMemo<FileStatus[]>(3000);

export function invalidateStatus(dir: string) {
  statusMemo.invalidate(dir);
}
onRepoWrite((path) => statusMemo.invalidatePath(path));

export async function getStatus(dir: string): Promise<FileStatus[]> {
  return (await statusMemo.get(dir, () => computeStatus(dir))).slice();
}

async function computeStatus(dir: string): Promise<FileStatus[]> {
  const matrix = await git.statusMatrix({ fs, dir, cache: cacheFor(dir) });
  const out: FileStatus[] = [];
  for (const [path, head, wd, st] of matrix as [string, number, number, number][]) {
    if (head === 1 && wd === 1 && st === 1) continue;
    const staged = head === 0 ? st !== 0 : st !== 1;
    const unstaged = wd === 0 ? st !== 0 : wd === 1 ? st !== 1 : st !== 2;
    if (!staged && !unstaged) continue;
    let kind: FileKind;
    if (wd === 0) kind = "deleted";
    else if (head === 0) kind = st === 0 ? "new" : "added";
    else kind = "modified";
    out.push({ path, kind, staged, unstaged, row: [head, wd, st] });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function stagePaths(dir: string, paths: string[]) {
  const cache = cacheFor(dir);
  for (const filepath of paths) {
    if (await pathExists(`${dir}/${filepath}`)) await git.add({ fs, dir, filepath, cache });
    else await git.remove({ fs, dir, filepath, cache });
  }
}

export async function unstagePaths(dir: string, paths: string[]) {
  const cache = cacheFor(dir);
  for (const filepath of paths) {
    try {
      await git.resetIndex({ fs, dir, filepath, cache });
    } catch {
      await git.remove({ fs, dir, filepath, cache });
    }
  }
}

/** Replace une branche sur un commit (null : supprime la branche, retour à l'état « non né »). */
export async function moveBranchTo(dir: string, branch: string, oid: string | null) {
  const ref = `refs/heads/${branch}`;
  if (oid) await git.writeRef({ fs, dir, ref, value: oid, force: true });
  else await git.deleteRef({ fs, dir, ref });
  dropCache(dir);
}

/** Annule les modifications locales (restaure depuis HEAD, supprime les nouveaux fichiers). */
export async function discardChanges(dir: string, items: FileStatus[]) {
  const cache = cacheFor(dir);
  const tracked = items.filter((i) => i.row[0] === 1).map((i) => i.path);
  const fresh = items.filter((i) => i.row[0] === 0).map((i) => i.path);
  if (tracked.length) {
    // Les modifications préparées (indexées) sont annulées aussi : sinon elles restaient
    // et partaient au commit suivant.
    for (const filepath of tracked) await git.resetIndex({ fs, dir, filepath, cache });
    await git.checkout({ fs, dir, filepaths: tracked, force: true, cache });
  }
  for (const filepath of fresh) {
    try {
      await git.remove({ fs, dir, filepath, cache });
    } catch {
      /* pas dans l'index */
    }
    await removePath(`${dir}/${filepath}`);
  }
}

export async function ensureClean(dir: string) {
  const dirty = (await getStatus(dir)).filter((s) => s.staged || (s.unstaged && s.kind !== "new"));
  if (dirty.length) throw codeError("DirtyWorktree", undefined, { files: dirty.map((d) => d.path) });
}

/**
 * Refuse une fusion qui écraserait des fichiers NON SUIVIS (AUDIT-012) : ensureClean
 * les ignore volontairement, mais la fusion écrivait la version distante par-dessus,
 * puis « Abandonner » les supprimait.
 */
export async function ensureUntrackedSafe(dir: string, theirOid: string) {
  const matrix = (await getStatus(dir)).map((x) => [x.path, ...x.row] as [string, number, number, number]);
  const untracked = untrackedFromMatrix(matrix);
  if (!untracked.length) return;
  const incoming = new Map<string, Uint8Array | null>();
  const local = new Map<string, Uint8Array | null>();
  for (const p of untracked) {
    incoming.set(p, await readBlobOrNull(dir, theirOid, p));
    if (incoming.get(p)) local.set(p, await readBytes(`${dir}/${p}`));
  }
  const atRisk = untrackedAtRisk(untracked, (p) => incoming.get(p) ?? null, (p) => local.get(p) ?? null);
  if (atRisk.length) throw codeError("UntrackedOverwrite", undefined, { files: atRisk });
}

/**
 * Met la copie de travail sur la branche après que la fusion a déplacé la référence.
 * En cas d'échec, la branche revient sur son commit d'origine (AUDIT-013) : sinon la
 * synchro suivante commitait l'inverse des changements distants et le poussait.
 */
export async function checkoutOrRollback(dir: string, branch: string, previousOid: string | null) {
  try {
    await git.checkout({ fs, dir, ref: branch, cache: cacheFor(dir) });
  } catch (e) {
    const ref = `refs/heads/${branch}`;
    try {
      if (previousOid) await git.writeRef({ fs, dir, ref, value: previousOid, force: true });
      else await git.deleteRef({ fs, dir, ref });
    } finally {
      dropCache(dir);
    }
    throw e;
  }
}

/**
 * Rend leur mode 100755 aux fichiers exécutables dans un parent : le stockage Android ne
 * conserve pas ce bit et `git add` les réenregistrait en 100644 (build cassé sur la CI).
 */
export async function restoreExecutableModes(dir: string, parents: string[]) {
  const cache = cacheFor(dir);
  const fix = new Map<string, string>();
  for (const ref of parents) {
    await git.walk({
      fs,
      dir,
      cache,
      trees: [git.TREE({ ref }), git.STAGE()],
      map: async (filepath: string, entries: any[]) => {
        if (filepath === ".") return undefined;
        const [T, S] = entries;
        if (!T || !S) return null;
        if ((await T.type()) !== "blob") return undefined;
        if (lostExecutableBit(await T.mode(), await S.mode())) fix.set(filepath, await S.oid());
        return undefined;
      },
    });
  }
  for (const [filepath, oid] of fix) {
    await git.updateIndex({ fs, dir, filepath, oid, mode: MODE_EXEC, add: true, cache });
  }
}

/**
 * Refuse d'agir sur un merge, rebase ou cherry-pick laissé en plan par git dans le terminal :
 * l'app commiterait les marqueurs de conflit, puis les enverrait.
 */
export async function ensureNoExternalOp(dir: string) {
  for (const mark of ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    if (await pathExists(`${dir}/.git/${mark}`)) throw codeError("ExternalGitOp");
  }
}

export async function commitStaged(
  ctx: GitCtx,
  message: string,
  parents?: string[],
  opts: { author?: CommitAuthor; modesFrom?: string[] } = {}
): Promise<string> {
  await ensureNoExternalOp(ctx.dir);
  const head = parents ? null : await resolveOrNull(ctx.dir, "HEAD");
  await restoreExecutableModes(ctx.dir, opts.modesFrom ?? parents ?? (head ? [head] : []));
  return git.commit({
    fs,
    dir: ctx.dir,
    message,
    author: opts.author ?? ctx.author,
    committer: ctx.author,
    parent: parents,
    cache: cacheFor(ctx.dir),
  });
}

// ─── Réseau : fetch / push ────────────────────────────────────────────────────

export async function fetchRemote(ctx: GitCtx, remote = ctx.remote, tags = false) {
  return git.fetch({
    fs,
    dir: ctx.dir,
    remote,
    singleBranch: false,
    tags,
    prune: true,
    cache: cacheFor(ctx.dir),
    ...(await transport(ctx, remote)),
  });
}

/**
 * Fetch limité à la branche courante (synchronisation) : beaucoup moins de
 * données à négocier et à télécharger qu'un fetch de toutes les branches.
 * Branche absente du serveur (jamais poussée) : repli sur le fetch complet.
 */
async function fetchBranch(ctx: GitCtx, branch: string) {
  try {
    return await git.fetch({
      fs,
      dir: ctx.dir,
      remote: ctx.remote,
      ref: branch,
      singleBranch: true,
      tags: false,
      cache: cacheFor(ctx.dir),
      ...(await transport(ctx, ctx.remote)),
    });
  } catch (e: any) {
    if (isNetworkError(e) || e?.code === "HttpError" || e?.code === "UserCanceledError" || String(e?.code).startsWith("Ssh")) throw e;
    return fetchRemote(ctx);
  }
}

/** Le push a-t-il été refusé parce que le serveur a avancé entre-temps ? */
function isStaleRemote(e: any): boolean {
  const msg = String(e?.message ?? e).toLowerCase();
  return e?.code === "PushRejectedError" && /fast.?forward|fetch first|rejected|failed to update|stale/.test(msg);
}

export async function pushRemote(
  ctx: GitCtx,
  branch: string,
  opts: { force?: boolean; remote?: string; remoteRef?: string; delete?: boolean } = {}
) {
  const res = await git.push({
    fs,
    dir: ctx.dir,
    remote: opts.remote ?? ctx.remote,
    // Suppression : on nomme la branche du SERVEUR. Sinon isomorphic-git exige une branche locale
    // du même nom, et suit son « upstream » : il pourrait supprimer une autre branche distante.
    ref: opts.delete ? "HEAD" : branch,
    remoteRef: opts.delete ? opts.remoteRef ?? `refs/heads/${branch}` : opts.remoteRef,
    force: !!opts.force,
    delete: !!opts.delete,
    onProgress: ctx.onProgress,
    cache: cacheFor(ctx.dir),
    ...(await transport(ctx, opts.remote ?? ctx.remote, true)),
  });
  if (!res.ok) {
    const details = Object.values(res.refs ?? {})
      .map((r: any) => r?.error)
      .filter(Boolean)
      .join("; ");
    throw codeError("PushRejectedError", res.error || details || "push rejected");
  }
  return res;
}

// ─── Fusion ───────────────────────────────────────────────────────────────────

export async function readBlobOrNull(dir: string, commitOid: string, filepath: string): Promise<Uint8Array | null> {
  try {
    const { blob } = await git.readBlob({ fs, dir, oid: commitOid, filepath, cache: cacheFor(dir) });
    return blob;
  } catch {
    return null;
  }
}

export async function blobByOid(dir: string, oid: string): Promise<Uint8Array> {
  const { blob } = await git.readBlob({ fs, dir, oid, cache: cacheFor(dir) });
  return blob;
}

/**
 * Fusion manuelle à trois voies (utilisée quand isomorphic-git signale un
 * conflit) : applique dans la copie de travail les changements « leurs »,
 * fusionne ligne à ligne les fichiers modifiés des deux côtés et écrit les
 * marqueurs de conflit. Gère correctement les fichiers binaires et les
 * suppressions. Les fichiers sans conflit sont indexés.
 */
export async function materializeMerge(
  dir: string,
  baseOid: string | null,
  oursOid: string,
  theirOid: string,
  labels: { ours: string; theirs: string }
): Promise<{ conflicts: string[]; touched: string[] }> {
  const cache = cacheFor(dir);
  type Item = { path: string; b: string | null; o: string | null; t: string | null };
  const items: Item[] = [];
  const unsupported: string[] = [];
  const trees = [git.TREE({ ref: baseOid ?? EMPTY_TREE }), git.TREE({ ref: oursOid }), git.TREE({ ref: theirOid })];

  await git.walk({
    fs,
    dir,
    cache,
    trees,
    map: async (filepath: string, entries: any[]) => {
      if (filepath === ".") return undefined;
      const [B, O, T] = entries;
      const types = await Promise.all([B, O, T].map((e) => (e ? e.type() : Promise.resolve(null))));
      const present = types.filter((x) => x !== null);
      if (present.every((x) => x === "tree")) {
        const oids = await Promise.all([B, O, T].map((e) => (e ? e.oid() : Promise.resolve(null))));
        if (oids[1] === oids[2]) return null; // sous-arbre identique des deux côtés
        return undefined;
      }
      if (present.some((x) => x === "tree") || present.some((x) => x === "commit")) {
        unsupported.push(filepath);
        return null;
      }
      const [b, o, t] = await Promise.all([B, O, T].map((e) => (e ? e.oid() : Promise.resolve(null))));
      if (o === t || t === b) return undefined; // identique, ou seul « nous » a changé
      items.push({ path: filepath, b, o, t });
      return undefined;
    },
  });

  if (unsupported.length) throw codeError("MergeNotSupportedError", undefined, { files: unsupported });

  const conflicts: string[] = [];
  const touched: string[] = [];
  for (const it of items) {
    const abs = `${dir}/${it.path}`;
    touched.push(it.path);
    if (it.o === it.b) {
      // Seul « leur » côté a changé : on applique.
      if (it.t) {
        await writeBytesDeep(abs, await blobByOid(dir, it.t));
        await git.add({ fs, dir, filepath: it.path, cache });
      } else {
        await removePath(abs);
        await git.remove({ fs, dir, filepath: it.path, cache });
      }
      continue;
    }
    // Modifié des deux côtés (ou supprimé d'un côté et modifié de l'autre).
    if (!it.o && !it.t) continue;
    if (it.o && it.t) {
      const ours = await blobByOid(dir, it.o);
      const theirs = await blobByOid(dir, it.t);
      const base = it.b ? await blobByOid(dir, it.b) : new Uint8Array(0);
      // Binaire ou autre encodage que l'UTF-8 : réécrire le texte détruirait des octets.
      const [b, o, t] = [exactText(base), exactText(ours), exactText(theirs)];
      if (b !== null && o !== null && t !== null) {
        const r = merge3(b, o, t, labels);
        await writeBytesDeep(abs, encodeUtf8(r.text));
        if (r.clean) await git.add({ fs, dir, filepath: it.path, cache });
        else conflicts.push(it.path);
        continue;
      }
      conflicts.push(it.path); // on garde « notre » version, l'utilisateur choisit
      continue;
    }
    if (!it.o && it.t) await writeBytesDeep(abs, await blobByOid(dir, it.t));
    conflicts.push(it.path);
  }
  return { conflicts, touched };
}

// ─── Journal de fusion ────────────────────────────────────────────────────────
//
// Écrit AVANT de toucher à la branche ou aux fichiers. Si l'application est tuée en
// plein travail, il permet soit de revenir à l'état d'avant (la fusion sera refaite),
// soit, quand les conflits étaient déjà en place, de retrouver leur état. Sans lui, la
// synchro suivante commitait un travail à moitié fait (marqueurs de conflit, ou
// annulation des changements distants) puis l'envoyait sur le serveur.

export interface MergeJournal {
  branch: string;
  oursOid: string | null;
  theirOid: string;
  /** Fichiers non suivis présents avant la fusion : jamais supprimés au retour en arrière. */
  keep: string[];
  /** Renseigné une fois les conflits entièrement écrits dans la copie de travail. */
  merge?: MergeState;
}

export type Recovery = { kind: "none" } | { kind: "conflict"; merge: MergeState } | { kind: "rolledback" };

const journalPath = (dir: string) => `${dir}/.git/gitpush-merge.json`;

export async function writeJournal(dir: string, journal: MergeJournal) {
  // Fichier temporaire puis renommage : un journal n'est jamais lu à moitié écrit.
  const tmp = `${journalPath(dir)}.tmp`;
  await writeBytesDeep(tmp, encodeUtf8(JSON.stringify(journal)));
  await movePath(tmp, journalPath(dir));
}

async function readJournal(dir: string): Promise<MergeJournal | null> {
  const bytes = await readBytes(journalPath(dir));
  if (!bytes) return null;
  try {
    const j = JSON.parse(decodeUtf8(bytes)) as MergeJournal;
    return j && j.branch && j.theirOid ? j : null;
  } catch {
    return null;
  }
}

export async function clearJournal(dir: string) {
  await removePath(journalPath(dir));
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Fichiers qui diffèrent entre deux commits (null : arbre vide). */
export async function changedPaths(dir: string, a: string | null, b: string): Promise<string[]> {
  const out: string[] = [];
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.TREE({ ref: a ?? EMPTY_TREE }), git.TREE({ ref: b })],
    map: async (filepath: string, entries: any[]) => {
      if (filepath === ".") return undefined;
      const [A, B] = entries;
      const [oa, ob] = await Promise.all([A, B].map((e) => (e ? e.oid() : Promise.resolve(null))));
      if (oa === ob) return null;
      const types = await Promise.all([A, B].map((e) => (e ? e.type() : Promise.resolve(null))));
      if (types.includes("blob")) out.push(filepath);
      return undefined;
    },
  });
  return out;
}

/** Remet la branche, les fichiers touchés par la fusion et l'index comme avant celle-ci. */
async function rollbackMerge(dir: string, journal: MergeJournal) {
  const { branch, oursOid, theirOid, keep } = journal;
  const ref = `refs/heads/${branch}`;
  if ((await resolveOrNull(dir, ref)) !== oursOid) {
    if (oursOid) await git.writeRef({ fs, dir, ref, value: oursOid, force: true });
    else await git.deleteRef({ fs, dir, ref });
  }
  dropCache(dir);
  const cache = cacheFor(dir);
  const paths = await changedPaths(dir, oursOid, theirOid);
  const backup = `${dir}/.git/gitpush-recovery/${theirOid.slice(0, 7)}-${Date.now().toString(36)}`;
  const restore = new Map<string, Uint8Array>();

  // Suppressions d'abord : un fichier ajouté peut occuper la place d'un dossier à recréer.
  for (const filepath of paths) {
    const abs = `${dir}/${filepath}`;
    const ours = oursOid ? await readBlobOrNull(dir, oursOid, filepath) : null;
    const theirs = await readBlobOrNull(dir, theirOid, filepath);
    const current = await readBytes(abs);
    if (ours) {
      if (current && sameBytes(current, ours)) continue;
      // Contenu qui n'est ni « avant » ni « distant » : copie de secours avant de l'écraser.
      if (current && !(theirs && sameBytes(current, theirs))) await writeBytesDeep(`${backup}/${filepath}`, current);
      restore.set(filepath, ours);
    } else if (current && theirs && sameBytes(current, theirs) && !keep.includes(filepath)) {
      await removePath(abs);
    }
  }
  for (const [filepath, bytes] of restore) {
    const abs = `${dir}/${filepath}`;
    if ((await pathInfo(abs)).isDirectory) await removePath(abs);
    await writeBytesDeep(abs, bytes);
  }
  for (const filepath of paths) {
    try {
      if (oursOid) await git.resetIndex({ fs, dir, filepath, ref: oursOid, cache });
      else await git.remove({ fs, dir, filepath, cache });
    } catch {
      /* absent de l'index */
    }
  }
  dropCache(dir);
}

/** Le commit qui conclut cette fusion (ou cette reprise) existe-t-il déjà ? */
function isConcluded(commit: { parent: string[]; message: string }, merge: MergeState): boolean {
  if (merge.kind !== "pick") return commit.parent.includes(merge.theirOid);
  return commit.parent[0] === merge.oursOid && commit.message.trim() === merge.message.trim();
}

/**
 * À appeler avant toute opération sur un dépôt (sous son verrou) : remet au propre une
 * fusion coupée en route, ou rend l'état des conflits qui n'avait pas pu être mémorisé.
 */
export async function recoverMerge(dir: string): Promise<Recovery> {
  const journal = await readJournal(dir);
  if (!journal) return { kind: "none" };
  if (journal.merge) {
    const head = await resolveOrNull(dir, "HEAD");
    const commit = head ? await git.readCommit({ fs, dir, oid: head, cache: cacheFor(dir) }).catch(() => null) : null;
    if (!commit || !isConcluded(commit.commit, journal.merge)) return { kind: "conflict", merge: journal.merge };
    await clearJournal(dir); // le commit de fusion existe déjà
    return { kind: "none" };
  }
  await rollbackMerge(dir, journal);
  await clearJournal(dir);
  return { kind: "rolledback" };
}

/** Exécute une étape qui modifie la branche ou les fichiers, sous la protection du journal. */
export async function journaled<T>(dir: string, journal: MergeJournal, step: () => Promise<T>): Promise<T> {
  await writeJournal(dir, journal);
  try {
    return await step();
  } catch (e) {
    try {
      await rollbackMerge(dir, journal);
      await clearJournal(dir);
    } catch {
      /* le journal reste : reprise à la prochaine opération */
    }
    throw e;
  }
}

export async function untrackedPaths(dir: string): Promise<string[]> {
  return untrackedFromMatrix((await getStatus(dir)).map((x) => [x.path, ...x.row] as [string, number, number, number]));
}

/** Fichiers où des marqueurs de conflit sont APPARUS : jamais commités automatiquement. */
export async function newConflictMarkers(dir: string, paths: string[]): Promise<string[]> {
  const marked = (b: Uint8Array | null) => !!b && !isBinary(b) && hasConflictMarkers(decodeUtf8(b));
  const head = await resolveOrNull(dir, "HEAD");
  const out: string[] = [];
  for (const p of paths) {
    if (!marked(await readBytes(`${dir}/${p}`))) continue;
    if (head && marked(await readBlobOrNull(dir, head, p))) continue;
    out.push(p);
  }
  return out;
}

/**
 * Fusion d'un fichier modifié des deux côtés : isomorphic-git le décode en UTF-8, donc un
 * « \uFFFD » ou un octet nul signale un fichier qu'il ne faut pas réécrire depuis ce texte.
 * Refusé ici, il est repris octet par octet par la fusion détaillée (materializeMerge).
 */
function safeMergeDriver({ contents }: { contents: string[] }) {
  const [base, ours, theirs] = contents;
  if (contents.some((x) => x.includes("\uFFFD") || x.includes("\0"))) return { cleanMerge: false, mergedText: ours };
  const r = merge3(base, ours, theirs, { ours: "ours", theirs: "theirs" });
  return { cleanMerge: r.clean, mergedText: r.text };
}

/**
 * Fusionne `theirsRef` dans la branche courante.
 * Avance rapide si possible, sinon commit de fusion ; en cas de conflit, la
 * copie de travail contient les marqueurs et un MergeState est renvoyé.
 */
export async function mergeInto(ctx: GitCtx, theirsRef: string, label: string): Promise<MergeOutcome> {
  const dir = ctx.dir;
  await ensureNoExternalOp(dir);
  const pending = await recoverMerge(dir);
  if (pending.kind === "conflict") return pending;
  const cache = cacheFor(dir);
  const branch = await requireBranch(dir);
  const theirOid = await resolveOrNull(dir, theirsRef);
  if (!theirOid) return { kind: "uptodate" };
  const oursOid = await resolveOrNull(dir, `refs/heads/${branch}`);

  if (!oursOid) {
    // Branche locale encore vide : elle prend simplement la tête distante.
    await ensureUntrackedSafe(dir, theirOid);
    const journal: MergeJournal = { branch, oursOid: null, theirOid, keep: await untrackedPaths(dir) };
    return journaled(dir, journal, async () => {
      await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: theirOid, force: true });
      await checkoutOrRollback(dir, branch, null);
      await clearJournal(dir);
      return { kind: "fastforward", oid: theirOid } as MergeOutcome;
    });
  }
  if (oursOid === theirOid) return { kind: "uptodate" };

  await ensureClean(dir);
  await ensureUntrackedSafe(dir, theirOid);
  const message = `Merge ${label} into ${branch}`;
  const journal: MergeJournal = { branch, oursOid, theirOid, keep: await untrackedPaths(dir) };
  return journaled(dir, journal, async (): Promise<MergeOutcome> => {
    try {
      const res = await git.merge({
        fs,
        dir,
        ours: branch,
        theirs: theirsRef,
        fastForward: true,
        abortOnConflict: true,
        mergeDriver: safeMergeDriver,
        author: ctx.author,
        committer: ctx.author,
        message,
        cache,
      });
      if (!res.alreadyMerged) await checkoutOrRollback(dir, branch, oursOid);
      await clearJournal(dir);
      if (res.alreadyMerged) return { kind: "uptodate" };
      return res.fastForward ? { kind: "fastforward", oid: res.oid! } : { kind: "merged", oid: res.oid! };
    } catch (e: any) {
      if (e?.code !== "MergeConflictError" && e?.code !== "MergeNotSupportedError") throw e;
    }

    const bases = await git.findMergeBase({ fs, dir, oids: [oursOid, theirOid], cache });
    const baseOid = (bases && bases[0]) || null;
    const { conflicts, touched } = await materializeMerge(dir, baseOid, oursOid, theirOid, {
      ours: branch,
      theirs: label,
    });
    const merge: MergeState = { oursOid, theirOid, label, message, conflicts, resolved: [], touched };
    if (conflicts.length === 0) {
      // Tout a pu être fusionné ligne à ligne : on crée le commit de fusion.
      await finishMerge(ctx, merge);
      return { kind: "merged", oid: (await resolveOrNull(dir, "HEAD")) ?? "" };
    }
    // Conflits entièrement écrits : le journal les garde jusqu'à la fin ou l'abandon.
    await writeJournal(dir, { ...journal, merge });
    return { kind: "conflict", merge };
  });
}

export async function pullRemote(ctx: GitCtx): Promise<MergeOutcome> {
  const branch = await requireBranch(ctx.dir);
  await fetchBranch(ctx, branch);
  return mergeInto(ctx, `refs/remotes/${ctx.remote}/${branch}`, `${ctx.remote}/${branch}`);
}

export async function resolveConflict(
  dir: string,
  merge: MergeState,
  filepath: string,
  choice: "ours" | "theirs" | "worktree"
): Promise<{ markersLeft: boolean }> {
  const cache = cacheFor(dir);
  const abs = `${dir}/${filepath}`;
  if (choice !== "worktree") {
    const blob = await readBlobOrNull(dir, choice === "ours" ? merge.oursOid : merge.theirOid, filepath);
    if (blob) await writeBytesDeep(abs, blob);
    else await removePath(abs);
  }
  let markersLeft = false;
  const bytes = await readBytes(abs);
  if (bytes) {
    if (!isBinary(bytes)) markersLeft = hasConflictMarkers(decodeUtf8(bytes));
    await git.add({ fs, dir, filepath, cache });
  } else {
    await git.remove({ fs, dir, filepath, cache });
  }
  return { markersLeft };
}

export async function finishMerge(ctx: GitCtx, merge: MergeState): Promise<string> {
  const head = (await resolveOrNull(ctx.dir, "HEAD")) ?? merge.oursOid;
  // Appel répété (double appui, reprise après interruption) : pas de second commit de fusion.
  const headCommit = await git.readCommit({ fs, dir: ctx.dir, oid: head, cache: cacheFor(ctx.dir) }).catch(() => null);
  if (headCommit && isConcluded(headCommit.commit, merge)) {
    await clearJournal(ctx.dir);
    return head;
  }
  let oid: string;
  if (merge.kind === "pick") {
    // Tout résolu en gardant « notre » version : il n'y a rien à reprendre, pas de commit vide.
    invalidateStatus(ctx.dir);
    const nothing = !(await getStatus(ctx.dir)).some((s) => s.staged);
    oid = nothing
      ? head
      : await commitStaged(ctx, merge.message, [head], { author: merge.author, modesFrom: [head, merge.theirOid] });
  } else {
    oid = await commitStaged(ctx, merge.message, [head, merge.theirOid]);
  }
  await clearJournal(ctx.dir);
  return oid;
}

export async function abortMerge(dir: string, merge: MergeState) {
  const cache = cacheFor(dir);
  for (const filepath of merge.touched) {
    const blob = await readBlobOrNull(dir, merge.oursOid, filepath);
    const abs = `${dir}/${filepath}`;
    if (blob) await writeBytesDeep(abs, blob);
    else await removePath(abs);
    try {
      await git.resetIndex({ fs, dir, filepath, cache });
    } catch {
      try {
        await git.remove({ fs, dir, filepath, cache });
      } catch {
        /* ignoré */
      }
    }
  }
  await clearJournal(dir);
}

// ─── Synchronisation complète ─────────────────────────────────────────────────

/**
 * Synchronisation façon GitSync : commit de toutes les modifications locales,
 * fetch, fusion de la branche distante, puis push.
 */
export async function syncRepo(
  ctx: GitCtx,
  opts: { message: (files: number, branch: string) => string }
): Promise<{ summary: SyncSummary; merge?: MergeState }> {
  const dir = ctx.dir;
  await ensureNoExternalOp(dir);
  // Avant tout commit : une fusion coupée en route ne doit jamais partir telle quelle.
  const pending = await recoverMerge(dir);
  if (pending.kind === "conflict") {
    return { summary: { committed: 0, pulled: "conflict", pushed: false, conflicts: pending.merge.conflicts }, merge: pending.merge };
  }
  const branch = await requireBranch(dir);
  let committed = 0;

  const status = await getStatus(dir);
  let skipped: string[] = [];
  if (status.length) {
    ctx.onProgress?.({ phase: "commit", loaded: 0 });
    // Les fichiers sensibles non suivis (.env, clés…) ne sont jamais commités
    // automatiquement (AUDIT-006) : ils sont signalés dans le résumé.
    const plan = autoStagePaths(status);
    skipped = plan.skipped;
    const head = await resolveOrNull(dir, "HEAD");

    // Protection contre la perte de données : ne jamais enregistrer tout seul un dépôt vidé.
    const deleted = status.filter((s) => s.kind === "deleted").length;
    if (head && deleted) {
      const tracked = (await git.listFiles({ fs, dir, ref: head, cache: cacheFor(dir) })).length;
      if (isMassDeletion(tracked, deleted)) {
        throw codeError("MassDeletion", `Sync stopped: ${deleted} of ${tracked} tracked files have disappeared.`, { deleted, tracked });
      }
    }

    // Un fichier où apparaît un nouveau jeton ou une clé privée n'est pas commité tout seul.
    const { safe, blocked } = await splitBySecrets(dir, plan.stage);
    skipped = [...skipped, ...blocked];
    const marked = await newConflictMarkers(dir, safe);
    if (marked.length) {
      throw codeError("ConflictMarkers", `Sync stopped: conflict markers in ${marked.join(", ")}.`, { files: marked });
    }
    await stagePaths(dir, safe);
    skipped = [...new Set([...skipped, ...(await unstageSensitive(dir))])];
    const staged = (await getStatus(dir)).filter((s) => s.staged);
    if (staged.length) {
      await commitStaged(ctx, opts.message(staged.length, branch));
      committed = staged.length;
    }
  }

  const remoteRef = `refs/remotes/${ctx.remote}/${branch}`;
  const label = `${ctx.remote}/${branch}`;
  let pulled: SyncSummary["pulled"] = "uptodate";
  let pushed = false;

  // Deux passes au plus : si quelqu'un pousse pendant notre synchro, le push est refusé ;
  // on récupère alors la nouvelle tête, on fusionne et on renvoie (au lieu d'échouer).
  for (let pass = 0; pass < 2; pass++) {
    ctx.onProgress?.({ phase: "fetch", loaded: 0 });
    await fetchBranch(ctx, branch);
    const outcome = await mergeInto(ctx, remoteRef, label);
    if (outcome.kind === "conflict") {
      return {
        summary: { committed, pulled: "conflict", pushed: false, conflicts: outcome.merge.conflicts, skippedSensitive: skipped },
        merge: outcome.merge,
      };
    }
    if (outcome.kind !== "uptodate") pulled = outcome.kind;

    const local = await resolveOrNull(dir, `refs/heads/${branch}`);
    const upstream = await resolveOrNull(dir, remoteRef);
    if (!local || local === upstream) break;
    ctx.onProgress?.({ phase: "push", loaded: 0 });
    try {
      await pushRemote(ctx, branch);
      pushed = true;
      break;
    } catch (e) {
      if (pass === 0 && isStaleRemote(e)) continue;
      throw e;
    }
  }
  return { summary: { committed, pulled, pushed, conflicts: [], skippedSensitive: skipped } };
}

export async function aheadBehind(
  dir: string,
  branch: string,
  remote: string
): Promise<AheadBehind> {
  const local = await resolveOrNull(dir, `refs/heads/${branch}`);
  const up = await resolveOrNull(dir, `refs/remotes/${remote}/${branch}`);
  if (!up) return { ahead: local ? -1 : 0, behind: 0, upstream: false };
  if (!local) return { ahead: 0, behind: -1, upstream: true };
  if (local === up) return { ahead: 0, behind: 0, upstream: true };
  // Le résultat ne dépend que des deux commits : inutile de reparcourir l'historique à chaque affichage.
  const memoKey = `${dir}|${local}|${up}`;
  const known = abMemo.get(memoKey);
  if (known) return known;
  const cache = cacheFor(dir);
  const safeLog = async (ref: string) => {
    try {
      return await git.log({ fs, dir, ref, depth: AB_DEPTH, cache });
    } catch {
      return [];
    }
  };
  const [l, r] = await Promise.all([safeLog(local), safeLog(up)]);
  const ls = new Set(l.map((c) => c.oid));
  const rs = new Set(r.map((c) => c.oid));
  const ahead = l.filter((c) => !rs.has(c.oid)).length;
  const behind = r.filter((c) => !ls.has(c.oid)).length;
  const res: AheadBehind = {
    ahead,
    behind,
    upstream: true,
    aheadCapped: isCappedCount(ahead, l.length, AB_DEPTH),
    behindCapped: isCappedCount(behind, r.length, AB_DEPTH),
  };
  if (abMemo.size > 200) abMemo.clear();
  abMemo.set(memoKey, res);
  return res;
}

export type AheadBehind = { ahead: number; behind: number; upstream: boolean; aheadCapped?: boolean; behindCapped?: boolean };
const AB_DEPTH = 150;
const abMemo = new Map<string, AheadBehind>();

// ─── Historique / diffs ───────────────────────────────────────────────────────

export type LogEntry = Awaited<ReturnType<typeof git.log>>[number];

/**
 * Construit un graphe de références à partir des commits atteignables depuis les refs
 * locales et distantes. Les OID complets servent d'identifiants stables entre les voies.
 */
export async function getGitGraph(dir: string, depth = 80): Promise<GitGraphData> {
  const [localNames, remotes] = await Promise.all([listLocalBranches(dir), git.listRemotes({ fs, dir })]);
  const refs: { name: string; ref: string }[] = [];
  for (const name of localNames) refs.push({ name, ref: `refs/heads/${name}` });
  for (const remote of remotes) {
    const names = await listRemoteBranches(dir, remote.remote).catch(() => []);
    for (const name of names) refs.push({ name: `${remote.remote}/${name}`, ref: `refs/remotes/${remote.remote}/${name}` });
  }
  const histories = await Promise.all(refs.map(async (ref) => {
    try {
      const entries = await git.log({ fs, dir, ref: ref.ref, depth, cache: cacheFor(dir) });
      return { name: ref.name, entries };
    } catch {
      return { name: ref.name, entries: [] };
    }
  }));
  return buildGitGraph(histories, depth);
}

export async function getLog(dir: string, ref: string, depth: number): Promise<LogEntry[]> {
  try {
    return await git.log({ fs, dir, ref, depth, cache: cacheFor(dir) });
  } catch (e: any) {
    if (e?.code === "NotFoundError") return [];
    throw e;
  }
}

export async function readCommit(dir: string, oid: string) {
  return git.readCommit({ fs, dir, oid, cache: cacheFor(dir) });
}

/** Fichiers modifiés entre deux commits (a = null → commit racine). */
export async function diffCommits(dir: string, a: string | null, b: string): Promise<Change[]> {
  const result = await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.TREE({ ref: a ?? EMPTY_TREE }), git.TREE({ ref: b })],
    map: async (filepath: string, entries: any[]) => {
      if (filepath === ".") return undefined;
      const [A, B] = entries;
      const at = A ? await A.type() : null;
      const bt = B ? await B.type() : null;
      const aBlob = at === "blob";
      const bBlob = bt === "blob";
      if (!aBlob && !bBlob) {
        if (at === "tree" && bt === "tree" && (await A.oid()) === (await B.oid())) return null;
        return undefined;
      }
      const ao = aBlob ? await A.oid() : null;
      const bo = bBlob ? await B.oid() : null;
      if (ao === bo) return undefined;
      const kind: Change["kind"] = !ao ? "added" : !bo ? "deleted" : "modified";
      return { path: filepath, kind, a: ao, b: bo } as Change;
    },
  });
  return (Array.isArray(result) ? result : []).filter((x: any) => x && x.path) as Change[];
}

/** Contenu d'un fichier à une révision : oid de commit, « HEAD » ou « WORKDIR ». */
export async function fileAt(dir: string, rev: string, filepath: string): Promise<Uint8Array | null> {
  if (!rev) return null;
  if (rev === "WORKDIR") return readBytes(`${dir}/${filepath}`);
  const oid = rev === "HEAD" ? await resolveOrNull(dir, "HEAD") : rev;
  if (!oid) return null;
  return readBlobOrNull(dir, oid, filepath);
}

// ─── Branches ─────────────────────────────────────────────────────────────────

/** Le chemin est-il écarté par .gitignore ? (un fichier déplacé là disparaît du projet) */
export async function isIgnored(dir: string, filepath: string): Promise<boolean> {
  return git.isIgnored({ fs, dir, filepath });
}

/** Fichiers suivis par Git (index). */
export async function listTracked(dir: string): Promise<string[]> {
  return git.listFiles({ fs, dir });
}

export async function listLocalBranches(dir: string): Promise<string[]> {
  return git.listBranches({ fs, dir });
}

export async function listRemoteBranches(dir: string, remote: string): Promise<string[]> {
  const list = await git.listBranches({ fs, dir, remote });
  return list.filter((b) => b !== "HEAD");
}

export async function createBranch(dir: string, name: string, checkout: boolean) {
  await git.branch({ fs, dir, ref: name, checkout });
}

export async function checkoutBranch(dir: string, name: string, remote?: string) {
  await ensureNoExternalOp(dir);
  await git.checkout({ fs, dir, ref: name, remote, cache: cacheFor(dir) });
}

export async function deleteBranch(dir: string, name: string) {
  await git.deleteBranch({ fs, dir, ref: name });
}

export async function renameBranch(dir: string, oldName: string, newName: string) {
  const current = await currentBranch(dir);
  await git.renameBranch({ fs, dir, oldref: oldName, ref: newName, checkout: current === oldName });
}

// ─── Distants ─────────────────────────────────────────────────────────────────

export async function listRemotes(dir: string): Promise<{ remote: string; url: string }[]> {
  return git.listRemotes({ fs, dir });
}

export async function addRemote(dir: string, remote: string, url: string) {
  await git.addRemote({ fs, dir, remote, url });
}

export async function deleteRemote(dir: string, remote: string) {
  await git.deleteRemote({ fs, dir, remote });
}

// ─── Détection de secrets ─────────────────────────────────────────────────────

export type SecretFinding = { path: string; kind: string; line: number };
const SCAN_MAX_BYTES = 512 * 1024;

function secretsIn(bytes: Uint8Array | null) {
  if (!bytes || bytes.length > SCAN_MAX_BYTES || isBinary(bytes)) return [];
  return findSecrets(decodeUtf8(bytes));
}

/** Seuls les secrets APPARUS avec la nouvelle version sont signalés (pas ceux déjà dans l'historique). */
function newSecrets(path: string, before: Uint8Array | null, after: Uint8Array | null): SecretFinding[] {
  const known = new Set(secretsIn(before).map((h) => h.id));
  const out: SecretFinding[] = secretsIn(after)
    .filter((h) => !known.has(h.id))
    .map((h) => ({ path, kind: h.kind, line: h.line }));
  if (!before && after && isSensitiveFile(path)) out.push({ path, kind: "FILE", line: 0 });
  return out;
}

async function secretsInWorkFile(dir: string, head: string | null, filepath: string): Promise<SecretFinding[]> {
  const info = await pathInfo(`${dir}/${filepath}`);
  if (!info.exists || info.isDirectory || info.size > SCAN_MAX_BYTES) return [];
  const before = head ? await readBlobOrNull(dir, head, filepath) : null;
  return newSecrets(filepath, before, await readBytes(`${dir}/${filepath}`));
}

/** Secrets repérés dans la copie de travail (aperçu d'un commit pas encore préparé). */
export async function scanWorking(dir: string, paths: string[]): Promise<SecretFinding[]> {
  const head = await resolveOrNull(dir, "HEAD");
  const out: SecretFinding[] = [];
  for (const path of paths) out.push(...(await secretsInWorkFile(dir, head, path)));
  return out;
}

/** Commits automatiques : écarte les fichiers qui contiennent un nouveau jeton ou une clé privée. */
export async function splitBySecrets(dir: string, paths: string[]): Promise<{ safe: string[]; blocked: string[] }> {
  const head = await resolveOrNull(dir, "HEAD");
  const safe: string[] = [];
  const blocked: string[] = [];
  for (const path of paths) {
    const found = await secretsInWorkFile(dir, head, path);
    (found.some((f) => isBlockingSecret(f.kind)) ? blocked : safe).push(path);
  }
  return { safe, blocked };
}

/**
 * Commits automatiques, juste avant de commiter : retire de l'index les nouveaux fichiers
 * sensibles et ceux où apparaît un jeton ou une clé privée, même préparés plus tôt à la
 * main ou dans le terminal. Les fichiers restent sur le téléphone.
 */
export async function unstageSensitive(dir: string): Promise<string[]> {
  const staged = (await getStatus(dir)).filter((s) => s.staged).map((s) => s.path);
  if (!staged.length) return [];
  const found = await scanStaged(dir, staged);
  const risky = [...new Set(found.filter((f) => f.kind === "FILE" || isBlockingSecret(f.kind)).map((f) => f.path))];
  if (risky.length) await unstagePaths(dir, risky);
  return risky;
}

/** Contrôle des fichiers indexés, juste avant un commit manuel. */
export async function scanStaged(dir: string, paths: string[]): Promise<SecretFinding[]> {
  const wanted = new Set(paths);
  const oids = new Map<string, string>();
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.STAGE()],
    map: async (filepath: string, entries: any[]) => {
      if (filepath === ".") return undefined;
      const [S] = entries;
      if (S && wanted.has(filepath) && (await S.type()) === "blob") oids.set(filepath, await S.oid());
      return undefined;
    },
  });
  const head = await resolveOrNull(dir, "HEAD");
  const out: SecretFinding[] = [];
  for (const [path, oid] of oids) {
    const before = head ? await readBlobOrNull(dir, head, path) : null;
    out.push(...newSecrets(path, before, await blobByOid(dir, oid)));
  }
  return out;
}

/** Motifs que le dépôt confie à Git LFS (.gitattributes à la racine). */
export async function lfsTracked(dir: string): Promise<string[]> {
  const bytes = await readBytes(`${dir}/.gitattributes`);
  return bytes ? lfsPatterns(decodeUtf8(bytes)) : [];
}

/** Fichiers préparés que LFS devrait porter mais qui seraient enregistrés tels quels. */
export async function lfsStagedAsPlain(dir: string, paths: string[]): Promise<string[]> {
  const patterns = await lfsTracked(dir);
  const wanted = new Set(paths.filter((p) => patterns.some((pat) => matchesPattern(p, pat))));
  if (!wanted.size) return [];
  const out: string[] = [];
  await git.walk({
    fs,
    dir,
    cache: cacheFor(dir),
    trees: [git.STAGE()],
    map: async (filepath: string, entries: any[]) => {
      if (filepath === ".") return undefined;
      const [S] = entries;
      if (S && wanted.has(filepath) && (await S.type()) === "blob" && !isLfsPointer(await blobByOid(dir, await S.oid()))) {
        out.push(filepath);
      }
      return undefined;
    },
  });
  return out;
}

// ─── Aperçu avant synchronisation ─────────────────────────────────────────────

export interface CommitInfo {
  oid: string;
  message: string;
  author: string;
  time: number;
}

export interface SyncPreview {
  branch: string;
  upstream: boolean;
  ahead: CommitInfo[];
  behind: CommitInfo[];
  /** Fichiers envoyés / reçus par rapport à l'ancêtre commun. */
  outgoing: Change[];
  incoming: Change[];
  /** Fichiers qui produiront un conflit (mêmes lignes modifiées des deux côtés). */
  conflicts: string[];
  /** Modifiés des deux côtés mais fusionnables automatiquement. */
  shared: string[];
  /** Fichiers modifiés localement et pas encore enregistrés. */
  uncommitted: string[];
  secrets: SecretFinding[];
  /** Ancêtre commun et têtes locale / distante (pour ouvrir les diffs). */
  baseOid: string | null;
  localOid: string | null;
  remoteOid: string | null;
}

const PREVIEW_DEPTH = 150;
const PREVIEW_MAX_FILES = 200;

async function commitsOf(dir: string, ref: string, depth: number) {
  try {
    return await git.log({ fs, dir, ref, depth, cache: cacheFor(dir) });
  } catch {
    return [];
  }
}

const toInfo = (c: LogEntry): CommitInfo => ({
  oid: c.oid,
  message: c.commit.message.split("\n")[0],
  author: c.commit.author.name,
  time: c.commit.author.timestamp * 1000,
});

/** Ce qui partirait et ce qui arriverait, sans rien modifier (à appeler après un fetch). */
export async function previewSync(ctx: GitCtx): Promise<SyncPreview> {
  const dir = ctx.dir;
  const branch = await requireBranch(dir);
  const local = await resolveOrNull(dir, `refs/heads/${branch}`);
  const up = await resolveOrNull(dir, `refs/remotes/${ctx.remote}/${branch}`);
  const [mine, theirs] = await Promise.all([
    local ? commitsOf(dir, local, PREVIEW_DEPTH) : Promise.resolve([]),
    up ? commitsOf(dir, up, PREVIEW_DEPTH) : Promise.resolve([]),
  ]);
  const mineIds = new Set(mine.map((c) => c.oid));
  const theirIds = new Set(theirs.map((c) => c.oid));
  let base: string | null = null;
  if (local && up) {
    const bases = await git.findMergeBase({ fs, dir, oids: [local, up], cache: cacheFor(dir) });
    base = (bases && bases[0]) || null;
  }
  const outgoing = local && local !== up ? await diffCommits(dir, base, local) : [];
  const incoming = up && local !== up ? await diffCommits(dir, base, up) : [];
  const uncommitted = (await getStatus(dir)).map((s) => s.path);

  const conflicts: string[] = [];
  const shared: string[] = [];
  const dirty = new Set(uncommitted);
  const mineByPath = new Map(outgoing.map((c) => [c.path, c]));
  for (const path of overlapPaths([...outgoing.map((c) => c.path), ...uncommitted], incoming.map((c) => c.path))) {
    const theirChange = incoming.find((c) => c.path === path)!;
    const baseBytes = base ? await readBlobOrNull(dir, base, path) : null;
    const ourBytes = dirty.has(path)
      ? await readBytes(`${dir}/${path}`)
      : mineByPath.get(path)?.b
        ? await blobByOid(dir, mineByPath.get(path)!.b!)
        : null;
    const theirBytes = theirChange.b ? await blobByOid(dir, theirChange.b) : null;
    if (!ourBytes && !theirBytes) continue; // supprimé des deux côtés
    const texts = ourBytes && theirBytes ? [baseBytes ? exactText(baseBytes) : "", exactText(ourBytes), exactText(theirBytes)] : null;
    if (!ourBytes || !theirBytes || !texts || texts.some((x) => x === null)) {
      const same = !!ourBytes && !!theirBytes && ourBytes.length === theirBytes.length && ourBytes.every((v, i) => v === theirBytes[i]);
      (same ? shared : conflicts).push(path);
      continue;
    }
    const merged = merge3(texts[0]!, texts[1]!, texts[2]!, { ours: "a", theirs: "b" });
    (merged.clean ? shared : conflicts).push(path);
  }

  const secrets: SecretFinding[] = [];
  for (const c of outgoing.filter((x) => x.b).slice(0, PREVIEW_MAX_FILES)) {
    const before = c.a ? await blobByOid(dir, c.a) : null;
    secrets.push(...newSecrets(c.path, before, await blobByOid(dir, c.b!)));
  }

  return {
    branch,
    upstream: !!up,
    ahead: mine.filter((c) => !theirIds.has(c.oid)).map(toInfo),
    behind: theirs.filter((c) => !mineIds.has(c.oid)).map(toInfo),
    outgoing,
    incoming,
    conflicts,
    shared,
    uncommitted,
    secrets,
    baseOid: base,
    localOid: local,
    remoteOid: up,
  };
}

// ─── Annulation sécurisée et travail non sauvegardé ───────────────────────────

export async function publishedCommits(dir: string, depth: number): Promise<Set<string>> {
  const out = new Set<string>();
  for (const { remote } of await git.listRemotes({ fs, dir })) {
    for (const name of await listRemoteBranches(dir, remote).catch(() => [] as string[])) {
      for (const c of await commitsOf(dir, `refs/remotes/${remote}/${name}`, depth)) out.add(c.oid);
    }
  }
  return out;
}

/**
 * Annule le dernier commit s'il n'a été envoyé nulle part (équivalent de `git reset --soft HEAD~1`) :
 * les fichiers ne sont pas touchés, les changements restent préparés. Renvoie son message.
 */
export async function undoLastCommit(dir: string): Promise<string> {
  const branch = await requireBranch(dir);
  const head = await resolveOrNull(dir, `refs/heads/${branch}`);
  if (!head) throw codeError("NothingToUndo");
  if ((await publishedCommits(dir, 600)).has(head)) throw codeError("AlreadyPushed");
  const { commit } = await git.readCommit({ fs, dir, oid: head, cache: cacheFor(dir) });
  if (commit.parent.length !== 1) throw codeError("CannotUndoCommit");
  await moveBranchTo(dir, branch, commit.parent[0]);
  return commit.message.trim();
}

/** Ce qui serait perdu en supprimant la copie locale : fichiers non commités et commits non envoyés. */
export async function unsavedWork(dir: string): Promise<{ files: number; commits: number }> {
  const files = (await getStatus(dir)).length;
  const published = await publishedCommits(dir, 600);
  const local = new Set<string>();
  for (const name of await listLocalBranches(dir)) {
    for (const c of await commitsOf(dir, `refs/heads/${name}`, 200)) if (!published.has(c.oid)) local.add(c.oid);
  }
  return { files, commits: local.size };
}

// ─── Tags ─────────────────────────────────────────────────────────────────────

export interface TagInfo {
  name: string;
  /** Commit (ou objet) désigné. */
  target: string;
  annotated: boolean;
  message?: string;
}

export async function listTags(dir: string): Promise<TagInfo[]> {
  const names = await git.listTags({ fs, dir });
  const out: TagInfo[] = [];
  for (const name of names) {
    const oid = await resolveOrNull(dir, `refs/tags/${name}`);
    if (!oid) continue;
    try {
      const { tag } = await git.readTag({ fs, dir, oid, cache: cacheFor(dir) });
      out.push({ name, target: tag.object, annotated: true, message: tag.message.trim() });
    } catch {
      out.push({ name, target: oid, annotated: false });
    }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
}

/** Tag sur le dernier commit ; avec un message, tag annoté. N'écrase jamais un tag existant. */
export async function createTag(ctx: GitCtx, name: string, message?: string) {
  const dir = ctx.dir;
  if (!isValidRefName(name)) throw codeError("InvalidRefName");
  const head = await resolveOrNull(dir, "HEAD");
  if (!head) throw codeError("NothingToTag");
  if (await resolveOrNull(dir, `refs/tags/${name}`)) throw codeError("AlreadyExistsError");
  if (message?.trim()) await git.annotatedTag({ fs, dir, ref: name, object: head, message: message.trim(), tagger: ctx.author });
  else await git.tag({ fs, dir, ref: name, object: head });
}

export async function deleteTag(dir: string, name: string) {
  await git.deleteTag({ fs, dir, ref: name });
}

/** Un push de tag ne doit pas laisser de fausse branche de suivi `refs/remotes/<distant>/refs/tags/…`. */
async function dropTagTracking(ctx: GitCtx, name: string) {
  await git.deleteRef({ fs, dir: ctx.dir, ref: `refs/remotes/${ctx.remote}/refs/tags/${name}` }).catch(() => undefined);
}

export async function pushTag(ctx: GitCtx, name: string) {
  await pushRemote(ctx, `refs/tags/${name}`, { remoteRef: `refs/tags/${name}` });
  await dropTagTracking(ctx, name);
}

/** Retire le tag du serveur ; à appeler AVANT de le supprimer en local. */
export async function deleteRemoteTag(ctx: GitCtx, name: string) {
  await pushRemote(ctx, `refs/tags/${name}`, { remoteRef: `refs/tags/${name}`, delete: true });
  await dropTagTracking(ctx, name);
}
