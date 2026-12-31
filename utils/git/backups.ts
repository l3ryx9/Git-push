/**
 * Points de secours : avant toute opération qui abandonne des commits (réécriture,
 * rebasage, retour en arrière, suppression d'un stash), l'ancien état reste accroché à
 * une référence « refs/gitpush/backup/… ». Ces références ne sont jamais envoyées.
 */
import * as git from "isomorphic-git";

import { cacheFor, codeError } from "./engine";
import { fs } from "./fs";
import { isValidRefName } from "./safetyPure";

export type BackupKind = "rewrite" | "rebase" | "reset" | "stash" | "branch";
export interface Backup {
  ref: string;
  oid: string;
  time: number;
  kind: BackupKind;
  branch: string;
  subject: string;
}

const ROOT = "refs/gitpush/backup";
let counter = 0;

export async function saveBackup(dir: string, kind: BackupKind, oid: string, branch: string): Promise<string> {
  const id = `${Date.now().toString(36)}-${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const ref = `${ROOT}/${id}/${kind}/${branch}`;
  await git.writeRef({ fs, dir, ref, value: oid, force: true });
  return ref;
}

export async function listBackups(dir: string): Promise<Backup[]> {
  const names = await git.listRefs({ fs, dir, filepath: ROOT }).catch(() => [] as string[]);
  const out: Backup[] = [];
  for (const name of names) {
    const [id, kind, ...branch] = name.replace(/^\//, "").split("/");
    const ref = `${ROOT}/${id}/${kind}/${branch.join("/")}`;
    try {
      const oid = await git.resolveRef({ fs, dir, ref });
      const { commit } = await git.readCommit({ fs, dir, oid, cache: cacheFor(dir) });
      out.push({
        ref,
        oid,
        time: parseInt(id.split("-")[0], 36),
        kind: kind as BackupKind,
        branch: branch.join("/"),
        subject: commit.message.split("\n")[0],
      });
    } catch {
      /* référence illisible : ignorée, jamais supprimée */
    }
  }
  return out.sort((a, b) => b.time - a.time);
}

/** Crée une branche sur un état sauvegardé, sans toucher aux fichiers. */
export async function backupToBranch(dir: string, ref: string, name: string): Promise<void> {
  if (!isValidRefName(name)) throw codeError("InvalidBranchName");
  if ((await git.listBranches({ fs, dir })).includes(name)) throw codeError("BranchExists");
  const oid = await git.resolveRef({ fs, dir, ref });
  await git.writeRef({ fs, dir, ref: `refs/heads/${name}`, value: oid });
}

export async function deleteBackup(dir: string, ref: string): Promise<void> {
  if (!ref.startsWith(`${ROOT}/`)) throw codeError("InvalidBranchName");
  await git.deleteRef({ fs, dir, ref });
}
