/**
 * Lancement d'un workflow à la main : lit dans son fichier les réglages demandés par
 * « workflow_dispatch ». Aucune dépendance à l'application, pour être testé sur Node.
 */
import { parseDocument } from "yaml";

export interface DispatchInput {
  name: string;
  type: "string" | "boolean" | "choice" | "number" | "environment";
  description: string;
  required: boolean;
  default: string;
  options: string[];
}

const TYPES: DispatchInput["type"][] = ["string", "boolean", "choice", "number", "environment"];

/** Réglages d'un workflow lançable à la main, ou `null` s'il ne l'est pas (ou est illisible). */
export function dispatchInputs(source: string): DispatchInput[] | null {
  let on: any;
  try {
    const doc = parseDocument(source);
    if (doc.errors.length) return null;
    on = (doc.toJS() as any)?.on;
  } catch {
    return null;
  }
  let trigger: any;
  if (on === "workflow_dispatch" || (Array.isArray(on) && on.includes("workflow_dispatch"))) trigger = {};
  else if (on && typeof on === "object" && !Array.isArray(on) && "workflow_dispatch" in on) trigger = on.workflow_dispatch ?? {};
  else return null;

  return Object.entries(trigger.inputs ?? {}).map(([name, raw]) => {
    const spec = (raw ?? {}) as Record<string, unknown>;
    const type = TYPES.find((x) => x === spec.type) ?? "string";
    const options = Array.isArray(spec.options) ? spec.options.map(String) : [];
    // Comme le formulaire de GitHub : sans valeur par défaut, « non » et le premier choix.
    const fallback = type === "boolean" ? "false" : type === "choice" ? options[0] ?? "" : "";
    return {
      name,
      type,
      description: String(spec.description ?? ""),
      required: spec.required === true,
      default: spec.default === undefined || spec.default === null ? fallback : String(spec.default),
      options,
    };
  });
}

/** Valeurs à envoyer à GitHub, et nom du premier champ obligatoire resté vide. */
export function dispatchPayload(defs: DispatchInput[], values: Record<string, string>): { inputs: Record<string, string>; missing?: string } {
  const inputs: Record<string, string> = {};
  for (const def of defs) {
    const value = (values[def.name] ?? def.default).trim();
    if (value) inputs[def.name] = value;
    else if (def.required) return { inputs, missing: def.name };
  }
  return { inputs };
}
