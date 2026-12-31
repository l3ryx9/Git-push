/** Complétion, symboles et vérifications simples d'un fichier. Fonctions pures. */

export type Lang = "js" | "py" | "json" | "kt" | "java" | "css" | "c" | "sh" | "md" | "other";

export function languageOf(path: string): Lang {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase() ?? "";
  if (["js", "jsx", "ts", "tsx", "mjs", "cjs"].includes(ext)) return "js";
  if (ext === "py") return "py";
  if (ext === "json") return "json";
  if (ext === "kt" || ext === "kts" || ext === "gradle") return "kt";
  if (ext === "java") return "java";
  if (ext === "css" || ext === "scss") return "css";
  if (["c", "h", "cpp", "hpp", "cs", "go", "rs", "swift", "dart", "php"].includes(ext)) return "c";
  if (ext === "sh" || ext === "bash") return "sh";
  if (ext === "md" || ext === "markdown") return "md";
  return "other";
}

// ─── Complétion ───────────────────────────────────────────────────────────────

const KEYWORDS: Partial<Record<Lang, string>> = {
  js: "async await break case catch class const continue default delete else export extends false finally for from function if import instanceof interface let new null return static super switch this throw true try type typeof undefined var while yield console useEffect useState useMemo useCallback useRef",
  py: "and assert async await break class continue def del elif else except False finally for from global if import in lambda None nonlocal not or pass print raise return self True try while with yield",
  kt: "abstract class companion constructor continue data else enum false for fun if import in interface internal is null object override package private protected return sealed super suspend this throw true try typealias val var when while",
  java: "abstract boolean break case catch class continue default else extends final finally for if implements import instanceof int interface new null package private protected public return static String super switch this throw throws try void while",
};

export function completions(text: string, cursor: number, path: string, max = 8): { prefix: string; items: string[] } {
  const prefix = /[A-Za-z_$][\w$]*$/.exec(text.slice(Math.max(0, cursor - 60), cursor))?.[0] ?? "";
  if (prefix.length < 2 || /[\w$]/.test(text[cursor] ?? "")) return { prefix, items: [] };
  const count = new Map<string, number>();
  const nearby = text.slice(Math.max(0, cursor - 100_000), cursor - prefix.length) + " " + text.slice(cursor, cursor + 100_000);
  for (const [word] of nearby.matchAll(/[A-Za-z_$][\w$]*/g)) count.set(word, (count.get(word) ?? 0) + 1);
  for (const word of (KEYWORDS[languageOf(path)] ?? "").split(" ")) if (word && !count.has(word)) count.set(word, 0);
  const lower = prefix.toLowerCase();
  const items = [...count.keys()]
    .filter((w) => w !== prefix && w.toLowerCase().startsWith(lower))
    .sort((a, b) => Number(b.startsWith(prefix)) - Number(a.startsWith(prefix)) || count.get(b)! - count.get(a)! || a.length - b.length || a.localeCompare(b))
    .slice(0, max);
  return { prefix, items };
}

// ─── Symboles ─────────────────────────────────────────────────────────────────

export type CodeSymbol = { name: string; kind: string; line: number };

type Rule = [RegExp, (m: RegExpExecArray) => [string, string]];

const kindName: Rule[1] = (m) => [m[1], m[2]];
const fn: Rule[1] = (m) => ["function", m[1]];

const RULES: Partial<Record<Lang, Rule[]>> = {
  js: [
    [/^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/, kindName],
    [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, fn],
    [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+?)?=>|[A-Za-z_$][\w$]*\s*=>|(?:async\s*)?\($)/, fn],
    [/^\s+(?:(?:public|private|protected|static|async|get|set|override)\s+)*(?!(?:if|for|while|switch|catch|function|return)\b)([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*(?::\s*[^{=]+)?\{\s*$/, (m) => ["method", m[1]]],
  ],
  py: [[/^\s*(?:async\s+)?(def|class)\s+(\w+)/, (m) => [m[1] === "def" ? "function" : "class", m[2]]]],
  kt: [
    [/^\s*(?:(?:private|public|internal|protected|open|data|sealed|abstract|override|suspend|inline|companion|enum|annotation)\s+)*(fun|class|object|interface)\s+(?:<[^>]*>\s*)?(?:[\w<>?]+\.)?(\w+)/, (m) => [m[1] === "fun" ? "function" : m[1], m[2]]],
  ],
  java: [
    [/^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*(class|interface|enum|record)\s+(\w+)/, kindName],
    [/^\s*(?:(?:public|private|protected|static|final|abstract|synchronized)\s+)+[\w<>\[\], ?]+\s+(\w+)\s*\(/, (m) => ["method", m[1]]],
  ],
  c: [
    [/^\s*(?:(?:pub|public|private|export)\s+)*(class|struct|enum|trait|interface)\s+(\w+)/, kindName],
    [/^\s*(?:(?:pub|public|private|static|async|export)\s+)*(?:fn|func|function)\s+(?:\([^)]*\)\s*)?(\w+)/, fn],
  ],
  css: [[/^([^\s@/][^{};]*?)\s*\{/, (m) => ["rule", m[1]]]],
  sh: [[/^\s*(?:function\s+)?([\w-]+)\s*\(\)/, fn]],
  md: [[/^(#{1,4})\s+(.+)/, (m) => [m[1], m[2].trim()]]],
};

export function symbols(text: string, path: string, max = 500): CodeSymbol[] {
  const rules = RULES[languageOf(path)];
  if (!rules) return [];
  const out: CodeSymbol[] = [];
  const lines = text.split("\n");
  for (let line = 0; line < lines.length && out.length < max; line++) {
    if (lines[line].length > 400) continue;
    for (const [re, read] of rules) {
      const m = re.exec(lines[line]);
      if (!m) continue;
      const [kind, name] = read(m);
      out.push({ kind, name, line });
      break;
    }
  }
  return out;
}

// ─── Vérifications ────────────────────────────────────────────────────────────

export type Problem = { line: number; kind: "json" | "unclosed" | "unexpected"; char?: string };

const lineAt = (text: string, at: number) => {
  let line = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
  return line;
};

/** Position de la première erreur d'un JSON (commentaires tolérés pour tsconfig), ou null. */
export function jsonErrorAt(text: string, comments = false): number | null {
  let i = 0;
  let failed: number | null = null;
  const fail = () => {
    failed ??= Math.min(i, text.length);
    return false;
  };
  const space = () => {
    for (;;) {
      while (/\s/.test(text[i] ?? "")) i++;
      if (comments && text.startsWith("//", i)) while (i < text.length && text[i] !== "\n") i++;
      else if (comments && text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
      } else return;
    }
  };
  const literal = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const value = (depth: number): boolean => {
    space();
    const c = text[i];
    if (depth > 200) return fail();
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      space();
      if (text[i] === close) return ++i > 0;
      for (;;) {
        if (c === "{") {
          space();
          if (text[i] !== '"' || !value(depth + 1)) return fail();
          space();
          if (text[i] !== ":") return fail();
          i++;
        }
        if (!value(depth + 1)) return false;
        space();
        if (text[i] === close) return ++i > 0;
        if (text[i] !== ",") return fail();
        i++;
        space();
        if (comments && text[i] === close) return ++i > 0;
      }
    }
    literal.lastIndex = i;
    if (!literal.exec(text)) return fail();
    i = literal.lastIndex;
    return true;
  };
  if (value(0)) {
    space();
    if (i < text.length) fail();
  }
  return failed;
}

/** Position de l'accent grave qui ferme le gabarit ouvert en `start` (ou la fin du texte). */
function templateEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === "`") return i;
    else if (text.startsWith("${", i)) {
      let depth = 1;
      for (i += 2; i < text.length && depth; i++) {
        const c = text[i];
        if (c === "`") i = templateEnd(text, i);
        else if (c === '"' || c === "'") {
          let end = i + 1;
          while (end < text.length && text[end] !== c && text[end] !== "\n") end += text[end] === "\\" ? 2 : 1;
          if (text[end] === c) i = end;
        } else if (c === "{") depth++;
        else if (c === "}") depth--;
      }
    } else i++;
  }
  return text.length;
}

function bracketProblem(text: string, lang: Lang): Problem | null {
  const stack: { char: string; at: number }[] = [];
  const slashes = lang !== "py";
  let previous = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ((lang === "py" && c === "#") || (slashes && lang !== "css" && c === "/" && text[i + 1] === "/")) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (slashes && c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    const triple = (lang === "py" || lang === "kt") && (text.startsWith('"""', i) || text.startsWith("'''", i));
    if (c === "`" && lang === "js") {
      // Gabarit : ${…} peut contenir d'autres gabarits.
      i = templateEnd(text, i);
      previous = "a";
      continue;
    }
    if (triple) {
      const mark = text.slice(i, i + 3);
      let end = i + mark.length;
      while (end < text.length && !text.startsWith(mark, end)) end += text[end] === "\\" ? 2 : 1;
      i = end + mark.length - 1;
      previous = "a";
      continue;
    }
    // Chaîne (ou expression régulière) : ignorée si elle se referme sur la même ligne.
    const regex = lang === "js" && c === "/" && text[i + 1] !== ">" && (previous === "" || "(=,:[!&|?{;".includes(previous));
    if (c === '"' || c === "'" || regex) {
      let end = i + 1;
      let inClass = false;
      while (end < text.length && text[end] !== "\n" && (text[end] !== c || inClass)) {
        if (text[end] === "\\") end++;
        else if (regex && text[end] === "[") inClass = true;
        else if (regex && text[end] === "]") inClass = false;
        end++;
      }
      if (text[end] === c) i = end;
      previous = "a";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") stack.push({ char: c, at: i });
    else if (c === ")" || c === "]" || c === "}") {
      const open = stack.pop();
      if (!open || open.char !== (c === ")" ? "(" : c === "]" ? "[" : "{")) return { kind: "unexpected", char: c, line: lineAt(text, i) };
    }
    if (!/\s/.test(c)) previous = c;
  }
  const open = stack.pop();
  return open ? { kind: "unclosed", char: open.char, line: lineAt(text, open.at) } : null;
}

/**
 * Première anomalie visible du fichier : JSON invalide, parenthèse ou accolade orpheline.
 * Ce n'est pas un compilateur : un résultat est à vérifier, l'absence ne garantit rien.
 */
export function diagnose(text: string, path: string): Problem | null {
  const lang = languageOf(path);
  if (!text.trim() || text.length > 200_000) return null;
  if (lang === "json") {
    const at = jsonErrorAt(text, /(^|\/)(tsconfig|jsconfig)[^/]*\.json$|\.vscode\//i.test(path));
    return at === null ? null : { kind: "json", line: lineAt(text, at) };
  }
  return ["js", "py", "kt", "java", "css", "c"].includes(lang) ? bracketProblem(text, lang) : null;
}
