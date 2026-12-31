/**
 * Sessions du terminal, indépendantes de React et d'Android (dépendances injectées,
 * voir utils/terminal/index.ts). Elles vivent tant que l'application : quitter
 * l'écran n'arrête pas une commande. L'historique et le dossier courant sont
 * gardés d'un lancement à l'autre ; la sortie, non.
 */
import { redactSecrets } from "../ai/pure";
import { markTerminalBusy } from "./busy";
import { appendOutput, isInside, MAX_HISTORY, normalizePath, shortCwd } from "./pure";

export const MAX_SESSIONS = 4;
const POLL_MS = 120;

export type Chunk = { out: string; dropped: number; done: boolean; code: number | null; cwd: string | null; leftovers: number };

export type Driver = {
  start(key: string, command: string, cwd: string): Promise<void>;
  read(key: string): Chunk | null;
  write(key: string, text: string): Promise<boolean>;
  closeInput(key: string): Promise<void>;
  stop(key: string): Promise<void>;
};

export type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
};

export type Repo = { id: string; name: string; dir: string };

/** Textes ajoutés par l'application dans la sortie (traduits par l'écran). */
export type Notes = {
  waiting: string;
  code: (code: number) => string;
  stopped: string;
  leftovers: (n: number) => string;
  lost: (n: number) => string;
  noDir: string;
  tooMany: string;
  failed: (message: string) => string;
};

export type Session = {
  id: string;
  number: number;
  repo: string;
  cwd: string;
  output: string;
  running: boolean;
};

type State = Session & { notes: Notes; repoInfo: Repo; release?: () => void; stopRequested: boolean; started: boolean };

export function createTerminal(deps: {
  driver: Driver;
  storage: Storage;
  /** Exécute fn quand aucune opération Git n'est en cours sur le dépôt. */
  gate: <T>(repo: string, fn: () => Promise<T>) => Promise<T>;
  /** Le dossier existe-t-il ? */
  isDir: (path: string) => Promise<boolean>;
}) {
  const sessions = new Map<string, State[]>();
  const histories = new Map<string, string[]>();
  const listeners = new Set<() => void>();
  let version = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let serial = 0;

  const storageKey = (repo: string) => `@terminal_${repo}`;
  const emit = () => {
    version++;
    listeners.forEach((l) => l());
  };
  const all = () => [...sessions.values()].flat();
  const find = (id: string) => all().find((s) => s.id === id);

  function write(s: State, text: string) {
    s.output = appendOutput(s.output, text).text;
  }
  /** Ligne ajoutée par l'application, toujours en début de ligne. */
  function note(s: State, text: string) {
    write(s, `${s.output && !s.output.endsWith("\n") ? "\n" : ""}${text}\n`);
  }

  async function persist(repo: string) {
    const first = sessions.get(repo)?.[0];
    await deps.storage
      .setItem(storageKey(repo), JSON.stringify({ history: histories.get(repo) ?? [], cwd: first?.cwd }))
      .catch(() => undefined);
  }

  function newSession(repo: Repo, notes: Notes, cwd: string): State {
    const list = sessions.get(repo.id) ?? [];
    const used = new Set(list.map((s) => s.number));
    let number = 1;
    while (used.has(number)) number++;
    const s: State = {
      id: `${repo.id}#${++serial}`,
      number,
      repo: repo.id,
      cwd,
      output: "",
      running: false,
      notes,
      repoInfo: repo,
      stopRequested: false,
      started: false,
    };
    sessions.set(repo.id, [...list, s]);
    return s;
  }

  const opening = new Map<string, Promise<void>>();

  /** Première session d'un dépôt : reprend l'historique et le dossier enregistrés. */
  function open(repo: Repo, notes: Notes): Promise<void> {
    if (sessions.get(repo.id)?.length) {
      for (const s of sessions.get(repo.id) ?? []) {
        s.notes = notes;
        s.repoInfo = repo;
      }
      return Promise.resolve();
    }
    let pending = opening.get(repo.id);
    if (!pending) {
      pending = (async () => {
        let cwd = repo.dir;
        try {
          const saved = JSON.parse((await deps.storage.getItem(storageKey(repo.id))) ?? "{}");
          if (Array.isArray(saved.history)) histories.set(repo.id, saved.history.filter((h: unknown) => typeof h === "string"));
          if (typeof saved.cwd === "string" && (await deps.isDir(saved.cwd).catch(() => false))) cwd = saved.cwd;
        } catch {
          // Historique illisible : on repart de zéro.
        }
        if (!sessions.get(repo.id)?.length) newSession(repo, notes, cwd);
        emit();
      })().finally(() => opening.delete(repo.id));
      opening.set(repo.id, pending);
    }
    return pending;
  }

  function add(repo: Repo, notes: Notes): string | null {
    if ((sessions.get(repo.id)?.length ?? 0) >= MAX_SESSIONS) return null;
    const s = newSession(repo, notes, repo.dir);
    emit();
    return s.id;
  }

  function finish(s: State) {
    s.running = false;
    s.started = false;
    s.stopRequested = false;
    s.release?.();
    s.release = undefined;
  }

  function poll() {
    let changed = false;
    for (const s of all()) {
      if (!s.started) continue;
      let chunk: Chunk | null;
      try {
        chunk = deps.driver.read(s.id);
      } catch (e: any) {
        note(s, s.notes.failed(String(e?.message ?? e)));
        finish(s);
        changed = true;
        continue;
      }
      if (!chunk) {
        finish(s);
        changed = true;
        continue;
      }
      if (chunk.dropped > 0) note(s, s.notes.lost(chunk.dropped));
      if (chunk.out) write(s, chunk.out);
      if (chunk.out || chunk.dropped || chunk.done) changed = true;
      if (!chunk.done) continue;
      if (chunk.leftovers > 0) note(s, s.notes.leftovers(chunk.leftovers));
      if (s.stopRequested) note(s, s.notes.stopped);
      else if (chunk.code) note(s, s.notes.code(chunk.code));
      if (chunk.cwd) s.cwd = chunk.cwd;
      finish(s);
      void persist(s.repo);
    }
    if (timer && !all().some((s) => s.running)) {
      clearInterval(timer);
      timer = null;
    }
    if (changed) emit();
  }

  async function run(id: string, command: string): Promise<void> {
    const s = find(id);
    const text = command.trim();
    if (!s || s.running || !text) return;

    const past = histories.get(s.repo) ?? [];
    // Les jetons tapés dans une commande ne sont jamais enregistrés tels quels.
    const safe = redactSecrets(text).replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[masqué]@");
    histories.set(s.repo, [...past.filter((h) => h !== safe), safe].slice(-MAX_HISTORY));

    if (text === "clear") {
      s.output = "";
      emit();
      await persist(s.repo);
      return;
    }

    s.running = true;
    s.stopRequested = false;
    note(s, `\u001b[1;32m${shortCwd(s.cwd, s.repoInfo.dir, s.repoInfo.name)} $\u001b[0m ${command}`);
    emit();
    void persist(s.repo);

    const waiting = setTimeout(() => {
      note(s, s.notes.waiting);
      emit();
    }, 600);
    try {
      await deps.gate(s.repo, async () => {
        clearTimeout(waiting);
        if (s.stopRequested || !find(id)) return;
        s.release = markTerminalBusy(s.repo);
        await deps.driver.start(s.id, command, s.cwd);
        // Session fermée pendant le démarrage : la commande ne doit pas survivre sans écran.
        if (!find(id)) return void (await deps.driver.stop(id));
        s.started = true;
      });
    } catch (e: any) {
      const message = String(e?.message ?? e);
      if (message.includes("TERM_NO_DIR")) {
        note(s, s.notes.noDir);
        s.cwd = normalizePath(s.repoInfo.dir);
      } else note(s, message.includes("TERM_TOO_MANY") ? s.notes.tooMany : s.notes.failed(message));
    } finally {
      clearTimeout(waiting);
    }
    if (!s.started) {
      if (s.stopRequested) note(s, s.notes.stopped);
      finish(s);
    } else {
      // Arrêt demandé pendant le démarrage.
      if (s.stopRequested) await deps.driver.stop(s.id).catch(() => undefined);
      if (!timer) timer = setInterval(poll, POLL_MS);
      poll();
    }
    emit();
  }

  /** Envoie une ligne à la commande en cours. */
  async function send(id: string, line: string): Promise<boolean> {
    const s = find(id);
    if (!s?.started) return false;
    const ok = await deps.driver.write(id, line + "\n").catch(() => false);
    if (ok) {
      write(s, line + "\n");
      emit();
    }
    return ok;
  }

  async function endInput(id: string) {
    if (find(id)?.started) await deps.driver.closeInput(id);
  }

  async function stop(id: string) {
    const s = find(id);
    if (!s?.running) return;
    s.stopRequested = true;
    if (s.started) await deps.driver.stop(id).catch((e) => note(s, s.notes.failed(String(e?.message ?? e))));
  }

  function clear(id: string) {
    const s = find(id);
    if (!s) return;
    s.output = "";
    emit();
  }

  async function close(id: string) {
    const s = find(id);
    if (!s) return;
    await stop(id);
    // Lire jusqu'à la fin fait oublier la commande au moteur (et ses fichiers temporaires).
    for (let i = 0; s.started && i < 20; i++) {
      const chunk = deps.driver.read(id);
      if (!chunk || chunk.done) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    finish(s);
    sessions.set(s.repo, (sessions.get(s.repo) ?? []).filter((x) => x.id !== id));
    emit();
    await persist(s.repo);
  }

  /** Dépôt supprimé : tout arrêter et oublier. */
  async function closeRepo(repo: string) {
    for (const s of [...(sessions.get(repo) ?? [])]) await close(s.id);
    sessions.delete(repo);
    histories.delete(repo);
    await deps.storage.removeItem(storageKey(repo)).catch(() => undefined);
    emit();
  }

  return {
    open,
    add,
    run,
    send,
    endInput,
    stop,
    clear,
    close,
    closeRepo,
    poll,
    list: (repo: string): Session[] => sessions.get(repo) ?? [],
    history: (repo: string): string[] => histories.get(repo) ?? [],
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: () => version,
    isOutside: (s: Session, repoDir: string) => !isInside(s.cwd, repoDir),
  };
}
