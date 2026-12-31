/**
 * Bug Hunter : contrôle local du dépôt, SANS rien exécuter. Il repère des
 * problèmes visibles dans les fichiers ; les erreurs de types ou d'exécution
 * ne se voient qu'en lançant les tests ou le build. Indépendant d'Android.
 */
import { diagnose, jsonErrorAt, languageOf } from "./analyze";

export type Finding = {
  severity: "error" | "warning";
  path: string;
  line?: number;
  /** Clé de texte « bh.<key> ». */
  key: string;
  vars?: Record<string, string | number>;
};

export type ScanInput = {
  /** Chemins relatifs (dossiers générés exclus). */
  files: string[];
  /** null : binaire, trop gros ou illisible. */
  read: (path: string) => Promise<string | null>;
  exists: (path: string) => Promise<boolean>;
  lintWorkflow?: (text: string) => string[];
  isSensitive?: (path: string) => boolean;
  git?: { tracked?: string[]; detached?: boolean; merging?: boolean };
};

export type ScanReport = { findings: Finding[]; total: number; scanned: number; skipped: number };

export const MAX_FINDINGS = 60;
const MAX_TEXT = 200_000;
const CHECKED = new Set(["js", "py", "kt", "java", "css", "c", "json"]);
const JSONC = /(^|\/)(tsconfig[^/]*|jsconfig[^/]*|devcontainer)\.json$|(^|\/)(\.vscode|\.devcontainer)\/|(^|\/)\.eslintrc[^/]*$|\.jsonc$/i;
const SCRIPT = /\.(tsx?|jsx?|mjs|cjs)$/i;
const VENDORED = /\.min\.(js|css)$|(^|\/)(vendor|third_party)\//i;
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".d.ts"];
const PLATFORMS = ["android", "ios", "native", "web"];
const BUILTINS = new Set(
  "assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split(" ")
);

const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (a: string, b: string) => (a ? `${a}/${b}` : b);
const lineAt = (text: string, at: number) => text.slice(0, at).split("\n").length;

/** Résout « . » et « .. » ; null si le chemin sort du dépôt. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

/**
 * Même texte, même longueur, mais commentaires effacés et contenu des chaînes
 * remplacé : un « require » écrit dans une chaîne n'est pas un import.
 */
function maskText(source: string): string {
  const out = source.split("");
  const blank = (from: number, to: number, fill: string) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== "\n") out[i] = fill;
  };
  let previous = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
      const line = source[i + 1] === "/";
      const at = source.indexOf(line ? "\n" : "*/", i + 2);
      const end = at < 0 ? source.length : line ? at : at + 2;
      blank(i, end, " ");
      i = end - 1;
      continue;
    }
    const regex = c === "/" && source[i + 1] !== ">" && (previous === "" || "(=,:[!&|?{;".includes(previous));
    if (c === '"' || c === "'" || c === "`" || regex) {
      let end = i + 1;
      let inClass = false;
      while (end < source.length && (c === "`" || source[end] !== "\n") && (source[end] !== c || inClass)) {
        if (source[end] === "\\") end++;
        else if (regex && source[end] === "[") inClass = true;
        else if (regex && source[end] === "]") inClass = false;
        end++;
      }
      // Une apostrophe seule (texte JSX) n'ouvre pas une chaîne.
      if (source[end] === c) {
        blank(i + 1, end, "_");
        i = end;
      }
      previous = "a";
      continue;
    }
    if (!/\s/.test(c)) previous = c;
  }
  return out.join("");
}

/** Modules importés par un fichier JS / TS (commentaires et chaînes ignorés). */
export function importsOf(source: string): { spec: string; line: number }[] {
  const text = maskText(source);
  const out: { spec: string; line: number }[] = [];
  const patterns = [
    /^[ \t]*(?:import|export)\s[^'";`]*?\bfrom\s*(['"])([^'"\n]+)\1/gm,
    /^[ \t]*import\s*(['"])([^'"\n]+)\1/gm,
    /(?<![\w.'"`])(?:require|import)\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      // Le nom réel est repris dans le texte d'origine, entre les mêmes guillemets.
      const end = (m.index ?? 0) + m[0].lastIndexOf(m[1]);
      out.push({ spec: source.slice(end - m[2].length, end), line: lineAt(text, end) });
    }
  }
  return out;
}

async function resolves(base: string, exists: ScanInput["exists"]): Promise<boolean> {
  const tries = [base, ...EXTENSIONS.map((e) => base + e)];
  for (const platform of PLATFORMS) for (const e of EXTENSIONS) tries.push(`${base}.${platform}${e}`);
  for (const e of EXTENSIONS) tries.push(join(base, `index${e}`));
  // TypeScript en modules ES : « ./a.js » désigne « ./a.ts ».
  const js = /^(.*)\.(m|c)?jsx?$/.exec(base);
  if (js) tries.push(`${js[1]}.ts`, `${js[1]}.tsx`, `${js[1]}.mts`, `${js[1]}.cts`);
  tries.push(join(base, "package.json"));
  for (const t of tries) if (t && (await exists(t))) return true;
  return false;
}

type Alias = { prefix: string; targets: string[] };

async function readAliases(input: ScanInput): Promise<Alias[]> {
  const raw = await input.read("tsconfig.json");
  if (!raw) return [];
  try {
    const clean = raw.replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (_m, str) => str ?? "").replace(/,(\s*[}\]])/g, "$1");
    const options = JSON.parse(clean)?.compilerOptions ?? {};
    const base = String(options.baseUrl ?? ".");
    return Object.entries(options.paths ?? {})
      .filter(([key]) => key.endsWith("/*"))
      .map(([key, targets]) => ({
        prefix: key.slice(0, -1),
        targets: (targets as string[]).map((t) => join(base, t.replace(/\*$/, ""))),
      }));
  } catch {
    return [];
  }
}

function parseJson(text: string | null): any | null {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const packageName = (spec: string) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

export async function scanProject(input: ScanInput): Promise<ScanReport> {
  const findings: Finding[] = [];
  const add = (f: Finding) => void findings.push(f);
  let scanned = 0;
  let skipped = 0;

  const packages = new Map<string, any>();
  for (const f of input.files) {
    if (f === "package.json" || f.endsWith("/package.json")) {
      const json = parseJson(await input.read(f));
      if (json && typeof json === "object") packages.set(dirname(f), json);
    }
  }
  const workspaces = [...packages.values()].some((p) => p.workspaces);
  const aliases = await readAliases(input);
  const undeclared = new Set<string>();

  /** package.json qui couvrent ce fichier, du plus proche à la racine. */
  const owners = (file: string) => {
    const out: any[] = [];
    let dir = dirname(file);
    for (;;) {
      if (packages.has(dir)) out.push(packages.get(dir));
      if (!dir) return out;
      dir = dirname(dir);
    }
  };

  for (const file of input.files) {
    const lang = languageOf(file);
    const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(file);
    if ((!CHECKED.has(lang) && !workflow) || VENDORED.test(file) || /(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(file)) continue;
    const text = await input.read(file);
    if (text === null || text.length > MAX_TEXT) {
      skipped++;
      continue;
    }
    scanned++;

    const conflict = /^<{7}( |$)/m.exec(text);
    if (conflict && /^>{7}( |$)/m.test(text)) {
      add({ severity: "error", path: file, line: lineAt(text, conflict.index), key: "conflict" });
      continue; // le reste des anomalies viendrait des marqueurs
    }

    if (lang === "json") {
      const at = text.trim() ? jsonErrorAt(text, JSONC.test(file)) : null;
      if (at !== null) add({ severity: "error", path: file, line: lineAt(text, at), key: "json" });
      continue;
    }

    if (workflow) {
      for (const issue of input.lintWorkflow?.(text) ?? []) add({ severity: "error", path: file, key: "workflow", vars: { issue } });
      // Une autre dossier de travail changerait le sens des chemins : on s'abstient.
      if (!/working-directory\s*:|(^|\s)cd\s/m.test(text)) {
        const scripts = packages.get("")?.scripts ?? {};
        for (const m of text.matchAll(/\bnpm run (?!-)([\w:.-]+)(?![^\n]*--if-present)/g)) {
          if (packages.has("") && !scripts[m[1]]) add({ severity: "error", path: file, line: lineAt(text, m.index ?? 0), key: "ciScript", vars: { name: m[1] } });
        }
        for (const m of text.matchAll(/\bnode (?:\.\/)?([\w./-]+\.(?:js|mjs|cjs))\b/g)) {
          const target = normalize(m[1]);
          if (target && !(await input.exists(target))) add({ severity: "warning", path: file, line: lineAt(text, m.index ?? 0), key: "ciFile", vars: { name: m[1] } });
        }
      }
      continue;
    }

    const problem = diagnose(text, file);
    if (problem && problem.kind !== "json") {
      add({ severity: "warning", path: file, line: problem.line + 1, key: problem.kind === "unclosed" ? "unclosed" : "unexpected", vars: { char: problem.char ?? "" } });
    }

    if (lang === "py") {
      const tabs = /^\t+\S/m.exec(text);
      const spaces = /^ +\S/m.exec(text);
      if (tabs && spaces) add({ severity: "warning", path: file, line: lineAt(text, Math.max(tabs.index, spaces.index)), key: "pyIndent" });
    }

    if (!SCRIPT.test(file)) continue;
    for (const { spec, line } of importsOf(text)) {
      const clean = spec.replace(/\?.*$/, "");
      if (clean === "." || clean === ".." || clean.startsWith("./") || clean.startsWith("../")) {
        const base = normalize(join(dirname(file), clean));
        if (base !== null && !(await resolves(base, input.exists))) add({ severity: "error", path: file, line, key: "missingFile", vars: { name: spec } });
        continue;
      }
      const alias = aliases.find((a) => clean.startsWith(a.prefix));
      if (alias) {
        let found = false;
        for (const t of alias.targets) {
          const base = normalize(join(t, clean.slice(alias.prefix.length)));
          if (base !== null && (await resolves(base, input.exists))) found = true;
        }
        if (!found) add({ severity: "error", path: file, line, key: "missingFile", vars: { name: spec } });
        continue;
      }
      if (workspaces || /^[#~/$]|^@\/|:/.test(clean)) continue;
      const name = packageName(clean);
      if (BUILTINS.has(name)) continue;
      const own = owners(file);
      if (!own.length || undeclared.has(name)) continue;
      const types = name.startsWith("@") ? `@types/${name.slice(1).replace("/", "__")}` : `@types/${name}`;
      const declared = own.some((p) => p.name === name || DEP_FIELDS.some((field) => p[field]?.[name] || p[field]?.[types]));
      if (!declared) {
        undeclared.add(name);
        add({ severity: "warning", path: file, line, key: "undeclared", vars: { name } });
      }
    }
  }

  // Dépendances : package.json comparé au fichier de verrouillage (sinon « npm ci » échoue).
  for (const [dir, pkg] of packages) {
    const path = join(dir, "package.json");
    for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
      const dev = pkg.devDependencies?.[name];
      if (dev && dev !== range) add({ severity: "warning", path, key: "twice", vars: { name } });
    }
    const lockPath = join(dir, "package-lock.json");
    if (!input.files.includes(lockPath) && !(await input.exists(lockPath))) continue;
    const lock = parseJson(await input.read(lockPath));
    const root = lock?.packages?.[""];
    if (!root) continue;
    for (const field of ["dependencies", "devDependencies"] as const) {
      for (const [name, range] of Object.entries(pkg[field] ?? {})) {
        const locked = root.dependencies?.[name] ?? root.devDependencies?.[name] ?? root.optionalDependencies?.[name];
        if (locked === undefined || !lock.packages[`node_modules/${name}`]) add({ severity: "error", path, key: "notLocked", vars: { name } });
        else if (locked !== range) add({ severity: "error", path, key: "lockOld", vars: { name, range: String(range), locked: String(locked) } });
      }
    }
  }

  if (input.git?.merging) add({ severity: "error", path: ".git", key: "merging" });
  if (input.git?.detached) add({ severity: "warning", path: ".git", key: "detached" });
  for (const f of input.git?.tracked ?? []) if (input.isSensitive?.(f)) add({ severity: "warning", path: f, key: "trackedSecret" });

  findings.sort((a, b) => (a.severity === b.severity ? a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0) : a.severity === "error" ? -1 : 1));
  return { findings: findings.slice(0, MAX_FINDINGS), total: findings.length, scanned, skipped };
}

/** Rapport en texte ; `t` traduit les clés « bh.* ». */
export function formatReport(report: ScanReport, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const head = t("bh.head", { n: report.scanned, skipped: report.skipped });
  const lines = report.findings.map((f) => `${f.severity === "error" ? "✖" : "⚠"} ${f.path}${f.line ? `:${f.line}` : ""} — ${t(`bh.${f.key}`, f.vars)}`);
  if (!lines.length) return `${head}\n${t("bh.none")}`;
  if (report.total > report.findings.length) lines.push(t("bh.more", { n: report.total - report.findings.length }));
  return `${head}\n${lines.join("\n")}\n${t("bh.limits")}`;
}
