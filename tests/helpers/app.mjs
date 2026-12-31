// Modules liés à l'écran ou au système Android, sans effet dans les tests.
export const AppState = { currentState: "active", addEventListener: () => ({ remove() {} }) };
export const logged = [];
export const logError = async (source, e) => void logged.push({ source, message: e?.message });
export const reportSyncToWidget = () => {};
export const recordSync = async () => {};
