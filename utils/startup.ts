/**
 * Chrono du démarrage : millisecondes réellement écoulées depuis le lancement du
 * processus Android (module natif). Rien n'est estimé : sans module natif (web,
 * ancien APK), aucune mesure n'est affichée.
 *
 * L'import de ce module marque l'étape « code » : il doit rester en tête de
 * app/_layout.tsx.
 */
import { Native } from "@/utils/native";
import { usableTiming, type StartupMarks, type StartupStep } from "@/utils/startupPure";

const marks: StartupMarks = {};

/** Seule la première mesure de chaque étape compte. */
export function markStartup(step: StartupStep): void {
  if (marks[step] !== undefined) return;
  const ms = Native?.msSinceProcessStart?.();
  if (typeof ms === "number") marks[step] = Math.round(ms);
}

export const startupTiming = () => usableTiming(marks);

markStartup("code");
