/**
 * Exécute UNE commande jusqu'à sa fin et rend sa sortie (utilisé par l'agent IA,
 * après validation). Indépendant d'Android : le pilote est injecté.
 */
import type { Driver } from "./sessions";

/** Début et fin de la sortie conservés ; le milieu d'une longue sortie est coupé. */
const HEAD = 2000;
const TAIL = 6000;
/** Temps laissé à la commande pour s'arrêter avant d'abandonner l'attente. */
const STOP_GRACE_MS = 5000;

export type OnceResult = {
  output: string;
  /** null : la commande ne s'est pas terminée normalement. */
  code: number | null;
  timedOut: boolean;
  stopped: boolean;
  /** Processus d'arrière-plan encore vivants à la fin (arrêtés par le module natif). */
  leftovers: number;
};

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b(?:\[[0-9;:?<=>]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])?/g;

export async function runOnce(
  driver: Driver,
  o: { key: string; command: string; cwd: string; timeoutMs: number; signal?: AbortSignal; pollMs?: number }
): Promise<OnceResult> {
  const pollMs = o.pollMs ?? 100;
  let head = "";
  let tail = "";
  let cut = 0;
  const append = (text: string) => {
    const room = HEAD - head.length;
    if (room > 0) head += text.slice(0, room);
    tail += text.slice(Math.max(0, room));
    if (tail.length > TAIL) {
      cut += tail.length - TAIL;
      tail = tail.slice(-TAIL);
    }
  };
  const result = (code: number | null, timedOut: boolean, stopped: boolean, leftovers: number): OnceResult => ({
    output: (cut ? `${head}\n…[${cut} caractères coupés]…\n${tail}` : head + tail).replace(ANSI, ""),
    code,
    timedOut,
    stopped,
    leftovers,
  });

  if (o.signal?.aborted) return result(null, false, true, 0);
  await driver.start(o.key, o.command, o.cwd);
  // Personne ne peut répondre à une question posée par la commande : fin de saisie tout de suite.
  await driver.closeInput(o.key);

  const started = Date.now();
  let stopAt = 0;
  let timedOut = false;
  let stopped = false;
  for (;;) {
    const chunk = driver.read(o.key);
    if (!chunk) return result(null, timedOut, stopped, 0);
    if (chunk.dropped > 0) cut += chunk.dropped;
    if (chunk.out) append(chunk.out);
    if (chunk.done) return result(timedOut || stopped ? null : chunk.code, timedOut, stopped, chunk.leftovers);
    if (!stopAt) {
      stopped = !!o.signal?.aborted;
      timedOut = !stopped && Date.now() - started >= o.timeoutMs;
      if (stopped || timedOut) {
        stopAt = Date.now();
        await driver.stop(o.key);
      }
    } else if (Date.now() - stopAt > STOP_GRACE_MS) return result(null, timedOut, stopped, 0);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
