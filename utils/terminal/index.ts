/** Branche les sessions du terminal sur le module natif Android et sur l'app. */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { pathInfo, readText, writeTextDeep } from "@/utils/git/fs";
import { runExclusive } from "@/utils/git/sync";
import { Native } from "@/utils/native";

import { markTerminalBusy } from "./busy";
import { mergeExclude } from "./exclude";
import { runOnce, type OnceResult } from "./once";
import { createTerminal, type Driver } from "./sessions";

/** Faux dans Expo Go, sur le web, ou dans un APK construit avant l'ajout du terminal. */
export const terminalAvailable = !!Native?.terminalStart;

const need = () => {
  if (!Native?.terminalStart) throw new Error("TERM_UNAVAILABLE");
  return Native as Required<NonNullable<typeof Native>>;
};

const driver: Driver = {
  start: (key, command, cwd) => need().terminalStart(key, command, cwd),
  read: (key) => need().terminalRead(key),
  write: (key, text) => need().terminalWrite(key, text),
  closeInput: (key) => need().terminalCloseInput(key),
  stop: (key) => need().terminalStop(key),
};

export const terminal = createTerminal({
  driver,
  storage: AsyncStorage,
  gate: runExclusive,
  isDir: async (path) => {
    const info = await pathInfo(path);
    return info.exists && info.isDirectory;
  },
});

let commandSerial = 0;

/** Commande de l'agent IA (déjà validée par l'utilisateur) : même terminal réel, mais hors des sessions affichées. */
export async function runCommand(repo: string, command: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<OnceResult> {
  await excludeGeneratedFiles(cwd).catch(() => undefined);
  const release = markTerminalBusy(repo);
  try {
    return await runOnce(driver, { key: `ai:${repo}:${++commandSerial}`, command, cwd, timeoutMs, signal });
  } finally {
    release();
  }
}

export const terminalCommands = async (): Promise<string[]> => (Native?.terminalCommands ? await Native.terminalCommands() : []);

export type Runtimes = { state: "loading" } | { state: "none" } | { state: "ready"; versions: Record<string, string> } | { state: "error"; message: string };

/** Met en place git, Node et Python (quelques secondes la première fois). */
export async function prepareRuntimes(): Promise<Runtimes> {
  if (!Native?.terminalPrepare) return { state: "none" };
  try {
    const { versions } = await Native.terminalPrepare();
    return versions ? { state: "ready", versions } : { state: "none" };
  } catch (e) {
    return { state: "error", message: String((e as Error)?.message ?? e) };
  }
}

/** La synchro ne doit pas envoyer les dossiers créés par npm ou Python (.git/info/exclude, local). */
export async function excludeGeneratedFiles(repoDir: string): Promise<void> {
  if (!(await pathInfo(`${repoDir}/.git`)).isDirectory) return;
  const file = `${repoDir}/.git/info/exclude`;
  const next = mergeExclude((await readText(file)) ?? "");
  if (next !== null) await writeTextDeep(file, next);
}
