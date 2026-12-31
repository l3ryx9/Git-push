/**
 * Orchestration des synchronisations (sans React) :
 * - une seule opération Git à la fois par dépôt (file d'attente) ;
 * - mémorisation du résultat et de l'état de fusion ;
 * - nouvelle tentative automatique au retour du réseau ;
 * - exécution des synchronisations planifiées (tâche d'arrière-plan).
 */
import { AppState } from "react-native";

import { redactSecrets } from "../ai/pure";
import { logError } from "../errorLog";
import { reportSyncToWidget } from "../native";
import { isTerminalBusy } from "../terminal/busy";
import { isSshUrl } from "./sshPure";
import * as engine from "./engine";
import type { MergeOutcome, Progress, SyncSummary } from "./engine";
import {
  ctxFor,
  formatSyncMessage,
  getContainer,
  hostOf,
  loadContainers,
  repoDir,
  updateContainer,
  type SyncReason,
} from "./store";
import { recordSync } from "./syncLog";

const chains = new Map<string, Promise<unknown>>();

/** Reprend une fusion coupée en route (app tuée, batterie…). À n'appeler que sous le verrou du dépôt. */
async function recoverContainer(id: string) {
  const c = await getContainer(id);
  if (!c) return;
  const recovery = await engine.recoverMerge(repoDir(c));
  if (recovery.kind === "conflict" && !c.merge) await updateContainer(id, { merge: recovery.merge });
  if (recovery.kind === "rolledback") void logError("merge:recovery", new Error("Interrupted merge rolled back; the next sync redoes it."));
}

/** La synchro ne doit pas commiter des fichiers qu'une commande du terminal est en train d'écrire. */
function refuseWhileTerminalRuns(id: string) {
  if (isTerminalBusy(id)) throw engine.codeError("TerminalBusy");
}

/** Exécute fn après les opérations déjà en cours sur ce dépôt. */
export function runExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(id) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(async () => {
    await recoverContainer(id);
    return fn();
  });
  chains.set(
    id,
    next.catch(() => undefined)
  );
  return next;
}

export async function syncContainer(id: string, reason: SyncReason, onProgress?: (p: Progress) => void): Promise<SyncSummary> {
  return runExclusive(id, async () => {
    const c = await getContainer(id);
    if (!c) throw engine.codeError("ContainerNotFound");
    if (c.merge) throw engine.codeError("MergePending");
    refuseWhileTerminalRuns(id);
    const ctx = await ctxFor(c, onProgress);
    try {
      const { summary, merge } = await engine.syncRepo(ctx, {
        message: (files, branch) => formatSyncMessage(c.sync.message, files, branch, reason),
      });
      const branch = (await engine.currentBranch(ctx.dir)) ?? c.branch;
      await updateContainer(id, {
        lastSync: { at: Date.now(), ok: !merge, reason, summary },
        pendingRetry: false,
        merge: merge ?? null,
        branch,
      });
      await recordSync({ repo: id, at: Date.now(), ok: !merge, reason, committed: summary.committed, pulled: summary.pulled, pushed: summary.pushed });
      reportSyncToWidget(!merge);
      return summary;
    } catch (e: any) {
      reportSyncToWidget(false);
      const network = engine.isNetworkError(e);
      if (!network) void logError(`sync:${reason}`, e);
      await recordSync({ repo: id, at: Date.now(), ok: false, reason, error: redactSecrets(String(e?.message ?? e)).slice(0, 300) });
      await updateContainer(id, (cur) => ({
        lastSync: { at: Date.now(), ok: false, reason, error: redactSecrets(String(e?.message ?? e)).slice(0, 300) },
        pendingRetry: network && cur.sync.retryOnNetwork ? true : cur.pendingRetry,
      }));
      throw e;
    }
  });
}

/** Pull manuel (fetch + fusion) avec mémorisation d'un éventuel conflit. */
export async function pullContainer(id: string, onProgress?: (p: Progress) => void): Promise<MergeOutcome> {
  return runExclusive(id, async () => {
    const c = await getContainer(id);
    if (!c) throw engine.codeError("ContainerNotFound");
    if (c.merge) throw engine.codeError("MergePending");
    refuseWhileTerminalRuns(id);
    const outcome = await engine.pullRemote(await ctxFor(c, onProgress));
    if (outcome.kind === "conflict") await updateContainer(id, { merge: outcome.merge });
    return outcome;
  });
}

/** Fusionne une autre branche locale (ou distante) dans la branche courante. */
export async function mergeRefIntoContainer(id: string, ref: string, label: string): Promise<MergeOutcome> {
  return runExclusive(id, async () => {
    const c = await getContainer(id);
    if (!c) throw engine.codeError("ContainerNotFound");
    if (c.merge) throw engine.codeError("MergePending");
    refuseWhileTerminalRuns(id);
    const outcome = await engine.mergeInto(await ctxFor(c), ref, label);
    if (outcome.kind === "conflict") await updateContainer(id, { merge: outcome.merge });
    return outcome;
  });
}

// ─── Retour du réseau ─────────────────────────────────────────────────────────

async function isOnline(url: string): Promise<boolean> {
  // SSH : le serveur n'a pas forcément de site web, on teste seulement l'accès à Internet.
  const host = (isSshUrl(url) ? "" : hostOf(url)) || "github.com";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    await fetch(`https://${host}/`, { method: "HEAD", signal: ctrl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let retryRunning = false;

/** Relance les synchronisations échouées faute de réseau, si le réseau est revenu. */
export async function retryPendingSyncs(): Promise<number> {
  if (retryRunning) return 0;
  retryRunning = true;
  let done = 0;
  try {
    // Liste illisible : on réessaiera au prochain passage.
    const pending = (await loadContainers().catch(() => [])).filter((c) => c.pendingRetry && !c.merge);
    for (const c of pending) {
      if (!(await isOnline(c.url))) continue;
      try {
        await syncContainer(c.id, "retry");
        done++;
      } catch {
        /* restera en attente si c'est encore une erreur réseau */
      }
    }
  } finally {
    retryRunning = false;
  }
  return done;
}

let watcher: ReturnType<typeof setInterval> | null = null;

export function startRetryWatcher(intervalMs = 30000) {
  if (watcher) return;
  watcher = setInterval(() => {
    // App en arrière-plan : la tâche système planifiée s'en charge, inutile de réveiller le réseau.
    if (AppState.currentState !== "active") return;
    void retryPendingSyncs();
  }, intervalMs);
}

export function stopRetryWatcher() {
  if (watcher) clearInterval(watcher);
  watcher = null;
}

// ─── Synchronisation planifiée (appelée par la tâche d'arrière-plan) ──────────

export async function runBackgroundSyncs(): Promise<void> {
  const list = await loadContainers(true);
  const now = Date.now();
  for (const c of list) {
    // Commande en cours : on ne consomme pas l'échéance, la synchro passera au prochain réveil.
    if (c.merge || isTerminalBusy(c.id)) continue;
    const due = c.sync.scheduled && now - (c.lastScheduledAt ?? 0) >= c.sync.intervalMin * 60000 - 60000;
    if (!due && !c.pendingRetry) continue;
    if (due) await updateContainer(c.id, { lastScheduledAt: now });
    try {
      await syncContainer(c.id, due ? "schedule" : "retry");
    } catch {
      /* résultat mémorisé dans lastSync */
    }
  }
}
