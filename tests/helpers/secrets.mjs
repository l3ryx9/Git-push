const vault = new Map();
export const getSecret = async (k) => vault.get(k) ?? null;
export const setSecret = async (k, v) => void (v ? vault.set(k, v) : vault.delete(k));
export const getGitHubToken = async () => null;
