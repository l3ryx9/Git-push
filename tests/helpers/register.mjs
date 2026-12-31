import { register } from "node:module";

const here = (name) => new URL(name, import.meta.url).href;

/** Active le chargement des sources ; `extra` : nom d'import -> fichier de remplacement (dans ce dossier). */
export function useProjectSources(extra = {}) {
  const stubs = {
    "./fs": here("./node-fs.mjs"),
    "@/utils/git/fs": here("./node-fs.mjs"),
    "./http": here("./node-http.mjs"),
    "@/utils/native": here("./native.mjs"),
  };
  for (const [spec, file] of Object.entries(extra)) stubs[spec] = here(file);
  register("./loader.mjs", import.meta.url, { data: { stubs } });
}
