/**
 * Ce que l'agent IA a le droit de faire. Le niveau est choisi par l'utilisateur
 * à l'écran et appliqué par le code de la boucle (utils/ai/agent.ts), jamais
 * seulement par le prompt : un fichier du dépôt peut tenter de manipuler l'IA.
 */

import { riskOf, type Risk } from "../terminal/pure";

export type AiLevel = "read" | "propose" | "edit" | "command";
export const AI_LEVELS: readonly AiLevel[] = ["read", "propose", "edit", "command"];

/** read : ne change rien ; write : fichiers du dépôt ; git : commit, envoi, nouveau dépôt ; command : shell. */
export type ToolKind = "read" | "write" | "git" | "command";

const ALLOWED: Record<AiLevel, readonly ToolKind[]> = {
  read: ["read"],
  propose: ["read", "write"],
  edit: ["read", "write", "git"],
  command: ["read", "write", "git", "command"],
};

/** L'outil est-il proposé au modèle à ce niveau ? */
export const levelAllows = (level: AiLevel, kind: ToolKind): boolean => ALLOWED[level]?.includes(kind) === true;

/** L'outil peut-il réellement s'exécuter ? Au niveau « Proposer », les écritures sont montrées, jamais faites. */
export const levelExecutes = (level: AiLevel, kind: ToolKind): boolean => levelAllows(level, kind) && (kind === "read" || level !== "propose");

/** Anciennes sessions enregistrées : « chat » → lecture, « agent » (ou rien) → modification. */
export function normalizeLevel(value: unknown): AiLevel {
  if (value === "chat") return "read";
  if (value === undefined || value === null || value === "agent") return "edit";
  return AI_LEVELS.includes(value as AiLevel) ? (value as AiLevel) : "read";
}

// ─── Fichiers qui déclenchent une exécution ──────────────────────────────────

/** Workflows CI et crochets Git : leur contenu s'exécute tout seul, parfois avec des secrets. */
export function isAutomationPath(path: string): boolean {
  return /^\.github\/(workflows|actions)\//i.test(path) || /^\.gitlab-ci\.yml$/i.test(path) || /^\.husky\//i.test(path);
}

function scriptsOf(text: string | null): string {
  if (!text?.trim()) return "{}";
  try {
    return JSON.stringify(JSON.parse(text)?.scripts ?? {});
  } catch {
    return "illisible";
  }
}

/** Écrire ce fichier change-t-il ce qui s'exécute automatiquement ? (validation à la main obligatoire) */
export function changesAutomation(path: string, before: string | null, after: string | null): boolean {
  if (isAutomationPath(path)) return true;
  if (after === null || !/(^|\/)package\.json$/i.test(path)) return false;
  return scriptsOf(before) !== scriptsOf(after);
}

/** Le fichier est-il vidé, ou réduit à presque rien ? C'est une suppression qui ne dit pas son nom. */
export function losesContent(before: string | null, after: string): boolean {
  if (!before?.trim()) return false;
  return !after.trim() || (before.length > 400 && after.length < before.length / 4);
}

// ─── Commandes ───────────────────────────────────────────────────────────────

export const MAX_COMMAND = 2000;

// Caractères de contrôle ou invisibles : l'aperçu pourrait montrer autre chose que ce qui s'exécute.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

/** Raison de refuser la commande avant même de la montrer, ou null. */
export function commandProblem(command: string): string | null {
  if (!command.trim()) return "commande vide";
  if (command.length > MAX_COMMAND) return `commande trop longue pour être relue (plus de ${MAX_COMMAND} caractères) : découpe-la`;
  if (HIDDEN.test(command)) return "la commande contient des caractères invisibles ou de contrôle : l'aperçu ne serait pas fidèle";
  if (/__SECRET_[0-9a-f]{8}__/.test(command)) return "un secret ne peut pas être passé à une commande";
  return null;
}

export type CommandWarning = Risk | "push" | "network" | "code";

/** En plus des garde-fous du terminal (utils/terminal/pure.ts, riskOf). */
const WARNINGS: [CommandWarning, RegExp][] = [
  ["push", /\bgit\b[^;&|\n]*\bpush\b|\bnpm\s+publish\b|\btwine\s+upload\b/],
  ["network", /(^|[\s;&|(`])(curl|wget|nc|ssh|scp|sftp|ftp|telnet)(\s|$)|\bnpm\s+(i|install|ci|add|update|publish)\b|\bnpx\b|\bpip3?\s+(install|download)\b|\bgit\b[^;&|\n]*\b(clone|fetch|pull|push)\b|https?:\/\//],
  ["code", /(^|[\s;&|(`])(npm|npx|yarn|pnpm|node|python3?|make)(\s|$)|(^|[\s;&|])\.\//],
];

/**
 * Indices pour aider à relire, pas une barrière : un script peut faire tout cela
 * sans que la ligne le montre. La protection, c'est la validation de chaque commande.
 */
export function commandWarnings(command: string, repoDir: string): CommandWarning[] {
  return [...riskOf(command, repoDir, repoDir), ...WARNINGS.filter(([, re]) => re.test(command)).map(([key]) => key)];
}
