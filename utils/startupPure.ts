/** Partie pure du chrono de démarrage (testable sans téléphone). */
export type StartupStep = "code" | "ready" | "home";

export type StartupMarks = Partial<Record<StartupStep, number>>;

export const STARTUP_STEPS: StartupStep[] = ["code", "ready", "home"];

/**
 * Au-delà, ce n'est plus un temps de démarrage : le processus tournait déjà
 * (synchro en arrière-plan) ou la connexion a été faite bien plus tard.
 */
export const STARTUP_MAX_MS = 60_000;

/** Ne garde que les mesures plausibles. Sans « fin du logo », rien n'est affiché. */
export function usableTiming(marks: StartupMarks): StartupMarks | null {
  const ok: StartupMarks = {};
  for (const step of STARTUP_STEPS) {
    const ms = marks[step];
    if (ms !== undefined && ms >= 0 && ms <= STARTUP_MAX_MS) ok[step] = ms;
  }
  return ok.ready === undefined ? null : ok;
}

export const fmtSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
