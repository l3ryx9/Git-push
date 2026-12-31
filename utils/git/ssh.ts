/**
 * Clé SSH du téléphone et clés des serveurs acceptés, dans le coffre chiffré d'Android
 * (voir utils/secrets). La clé privée n'est jamais affichée, exportée ni écrite dans un dépôt.
 * La connexion elle-même est faite par le module natif (GitSsh.java).
 */
import { Buffer } from "buffer";

import { Native } from "@/utils/native";
import { getSecret, setSecret } from "@/utils/secrets";
import type { SshRunner } from "./sshPure";

const PRIVATE = "gitpush.ssh.key";
const PUBLIC = "gitpush.ssh.pub";
const INDEX = "gitpush.ssh.hosts";
const hostId = (host: string, port: number) => `gitpush.ssh.host.${host}_${port}`;

export interface HostInfo {
  host: string;
  port: number;
  type: string;
  fingerprint: string;
}

interface KnownHost extends HostInfo {
  key: string;
}

/** Faux dans Expo Go et les APK construits avant l'ajout de SSH. */
export const sshAvailable = () => !!Native?.sshExec;

function fail(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

function native() {
  if (!Native?.sshExec || !Native.sshHostKey || !Native.sshGenerateKey) throw fail("SshUnavailable");
  return Native as Required<Pick<NonNullable<typeof Native>, "sshExec" | "sshHostKey" | "sshGenerateKey">>;
}

// ─── Clé ──────────────────────────────────────────────────────────────────────

export const getPublicKey = () => getSecret(PUBLIC);

/** Crée la clé. Une clé existante n'est jamais remplacée : il faut d'abord la supprimer. */
export async function createKey(comment = "git-push"): Promise<string> {
  if (await getSecret(PRIVATE)) throw fail("SshKeyExists");
  const pair = await native().sshGenerateKey(comment);
  await setSecret(PRIVATE, pair.privateKey);
  await setSecret(PUBLIC, pair.publicKey);
  return pair.publicKey;
}

export async function deleteKey(): Promise<void> {
  await setSecret(PRIVATE, null);
  await setSecret(PUBLIC, null);
}

// ─── Serveurs acceptés ────────────────────────────────────────────────────────

async function index(): Promise<string[]> {
  try {
    const list = JSON.parse((await getSecret(INDEX)) ?? "[]");
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function readHost(id: string): Promise<KnownHost | null> {
  const raw = await getSecret(id);
  if (!raw) return null;
  // Entrée illisible : on refuse plutôt que d'accepter un serveur à l'aveugle.
  try {
    return JSON.parse(raw) as KnownHost;
  } catch {
    throw fail("SshHostKey", "unreadable host entry");
  }
}

export async function knownHosts(): Promise<HostInfo[]> {
  const all = await Promise.all((await index()).map((id) => readHost(id).catch(() => null)));
  return all.filter((h): h is KnownHost => !!h);
}

export async function forgetHost(host: string, port: number): Promise<void> {
  const id = hostId(host, port);
  await setSecret(id, null);
  await setSecret(INDEX, JSON.stringify((await index()).filter((x) => x !== id)));
}

// ─── Confirmation d'un nouveau serveur ────────────────────────────────────────

type Confirm = (info: HostInfo) => Promise<boolean>;
let confirmer: Confirm | null = null;

/** L'interface enregistre ici la question posée à l'utilisateur. Sans elle : refus. */
export function setHostConfirmer(fn: Confirm | null): void {
  confirmer = fn;
}

const asking = new Map<string, Promise<KnownHost>>();

async function trusted(host: string, port: number): Promise<KnownHost> {
  const id = hostId(host, port);
  const known = await readHost(id);
  if (known) return known;
  let pending = asking.get(id);
  if (!pending) {
    pending = (async () => {
      const found = await native().sshHostKey(host, port);
      const info: HostInfo = { host, port, type: found.type, fingerprint: found.fingerprint };
      if (!confirmer || !(await confirmer(info))) throw fail("SshHostRefused", `${host} ${found.fingerprint}`);
      const entry: KnownHost = { ...info, key: found.key };
      await setSecret(id, JSON.stringify(entry));
      const list = await index();
      if (!list.includes(id)) await setSecret(INDEX, JSON.stringify([...list, id]));
      return entry;
    })().finally(() => asking.delete(id));
    asking.set(id, pending);
  }
  return pending;
}

export const runSsh: SshRunner = async (target, command, request) => {
  const n = native();
  const key = await getSecret(PRIVATE);
  if (!key) throw fail("SshNoKey");
  const server = await trusted(target.host, target.port);
  const answer = await n.sshExec(
    target.host,
    target.port,
    target.user,
    key,
    server.key,
    command,
    request ? Buffer.from(request).toString("base64") : null
  );
  return Buffer.from(answer, "base64");
};
