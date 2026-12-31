/** Lignes à ajouter à .git/info/exclude pour que la synchro ignore les dossiers générés. */
const GENERATED = ["node_modules/", "__pycache__/", "*.pyc", ".venv/"];

/** Nouveau contenu du fichier, ou null s'il n'y a rien à ajouter. */
export function mergeExclude(existing: string): string | null {
  const lines = new Set(existing.split("\n").map((l) => l.trim()));
  const missing = GENERATED.filter((g) => !lines.has(g));
  if (!missing.length) return null;
  const head = existing && !existing.endsWith("\n") ? `${existing}\n` : existing;
  return `${head}# Git-Push : fichiers créés par le terminal\n${missing.join("\n")}\n`;
}
