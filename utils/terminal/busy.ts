/** Dépôts sur lesquels une commande du terminal est en cours (la synchro doit attendre). */
const running = new Map<string, number>();

/** Marque le dépôt occupé ; la fonction rendue le libère (sans effet si rappelée). */
export function markTerminalBusy(repo: string): () => void {
  running.set(repo, (running.get(repo) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (running.get(repo) ?? 1) - 1;
    if (n > 0) running.set(repo, n);
    else running.delete(repo);
  };
}

export const isTerminalBusy = (repo: string) => running.has(repo);
