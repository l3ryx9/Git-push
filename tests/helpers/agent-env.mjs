// Ce qui entoure l'agent IA : modèle scripté, synchro et création de dépôt enregistrées.
export const env = { script: [], synced: 0, created: 0, locked: 0, container: { id: "r", url: "x", remote: "origin" } };

export async function chat() {
  const calls = env.script.shift();
  return calls ? { text: "", calls, raw: null, truncated: false } : { text: "fini", calls: [], raw: null, truncated: false };
}
export const runExclusive = async (_id, fn) => {
  env.locked++;
  return fn();
};
export const syncContainer = async () => {
  env.synced++;
  return { committed: 0, pulled: "uptodate", pushed: true, conflicts: [] };
};
export const createRepository = async () => {
  env.created++;
  return { id: "n", name: "n", url: "" };
};
export const hasGitHubToken = async () => true;
export const getContainer = async () => env.container;
export const ctxFor = async () => ({});
export const repoDir = (c) => c.folder;
export const ciCheck = async () => ({ text: "" });
