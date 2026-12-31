/** Historique des synchronisations, conservé sur le téléphone (30 dernières par dépôt). */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { appendSyncEntry, type SyncLogEntry } from "./safetyPure";

export type { SyncLogEntry } from "./safetyPure";

const KEY = "@gitpush_sync_log_v1";
let chain: Promise<void> = Promise.resolve();

async function readAll(): Promise<SyncLogEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Ne fait jamais échouer la synchronisation qu'il décrit. */
export function recordSync(entry: SyncLogEntry): Promise<void> {
  chain = chain.then(async () => {
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(appendSyncEntry(await readAll(), entry)));
    } catch {
      /* journal facultatif */
    }
  });
  return chain;
}

export async function syncHistory(repo: string): Promise<SyncLogEntry[]> {
  await chain;
  return (await readAll()).filter((e) => e.repo === repo);
}
