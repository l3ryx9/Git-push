import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const E = await import("../utils/code/edit.ts");
const A = await import("../utils/code/analyze.ts");
const S = await import("../utils/code/repoScan.ts");
const T = await import("../utils/code/tabs.ts");

/** « | » marque le curseur, « [ … ] » n'est pas utilisé : deux « | » font une sélection. */
const at = (marked) => {
  const start = marked.indexOf("|");
  const rest = marked.slice(start + 1);
  const second = rest.indexOf("|");
  const text = marked.replaceAll("|", "");
  return { text, start, end: second < 0 ? start : start + second };
};
const show = (e) => (e.start === e.end ? `${e.text.slice(0, e.start)}|${e.text.slice(e.start)}` : `${e.text.slice(0, e.start)}|${e.text.slice(e.start, e.end)}|${e.text.slice(e.end)}`);

test("indentation : celle du fichier, sinon celle du langage", () => {
  assert.equal(E.indentUnit("a\n    b\n        c\n", "x.js"), "    ");
  assert.equal(E.indentUnit("a\n  b\n", "x.py"), "  ");
  assert.equal(E.indentUnit("a\n\tb\n\tc\n", "x.js"), "\t");
  assert.equal(E.indentUnit("", "x.py"), "    ");
  assert.equal(E.indentUnit("", "x.ts"), "  ");
  assert.equal(E.indentUnit("", "Makefile"), "\t");
});

test("indenter et désindenter la ligne ou la sélection", () => {
  assert.equal(show(E.indent(at("a\nb|c\n"), "  ")), "a\n  b|c\n");
  assert.equal(show(E.indent(at("|a\n\nb|\nc"), "  ")), "|  a\n\n  b|\nc");
  assert.equal(show(E.outdent(at("    x|"), "  ")), "  x|");
  assert.equal(show(E.outdent(at("\tx|"), "  ")), "x|");
  assert.equal(show(E.outdent(at("x|"), "  ")), "x|");
  assert.equal(show(E.outdent(at("\n  a|"), "  ")), "\na|");
  assert.equal(show(E.indent(at("|\nb"), "  ")), "  |\nb");
});

test("paires, insertion, duplication", () => {
  assert.equal(show(E.pair(at("f|"), "(", ")")), "f(|)");
  assert.equal(show(E.pair(at("a |b| c"), '"', '"')), 'a "|b|" c');
  assert.equal(show(E.insert(at("a|zz|b"), ";")), "a;|b");
  assert.equal(show(E.duplicateLines(at("un\nde|ux\ntrois"))), "un\ndeux\nde|ux\ntrois");
});

test("commenter puis décommenter selon le langage", () => {
  const js = E.toggleComment(at("|  a();\n  b();|"), "x.ts");
  assert.equal(js.text, "  // a();\n  // b();");
  assert.equal(E.toggleComment(js, "x.ts").text, "  a();\n  b();");
  assert.equal(E.toggleComment(at("x = 1|"), "x.py").text, "# x = 1");
  const css = E.toggleComment(at("a{}|"), "s.css");
  assert.equal(css.text, "/* a{} */");
  assert.equal(E.toggleComment(css, "s.css").text, "a{}");
  assert.equal(E.toggleComment(at("{}|"), "a.json").text, "{}");
});

test("Entrée : indentation reprise, ouverte, et fermeture replacée", () => {
  const enter = (marked, p = "x.js") => {
    const e = at(marked);
    const typed = `${e.text.slice(0, e.start)}\n${e.text.slice(e.start)}`;
    const out = E.autoIndent(e.text, typed, e.start, "  ", p);
    return out ? show(out) : null;
  };
  assert.equal(enter("  a();|"), "  a();\n  |");
  assert.equal(enter("if (x) {|}"), "if (x) {\n  |\n}");
  assert.equal(enter("  f([|"), "  f([\n    |");
  assert.equal(enter("def f():|", "x.py"), "def f():\n  |");
  assert.equal(enter("abc|"), null);
  assert.equal(E.autoIndent("ab", "abc", 2, "  ", "x.js"), null);
});

test("annuler et rétablir : les frappes rapprochées comptent pour une", () => {
  const h = new E.History();
  const s = (text) => ({ text, start: 0, end: 0 });
  h.record(s(""), 1000, true);
  h.record(s("a"), 1200, true);
  h.record(s("ab"), 3000, true);
  h.record(s("abc"), 3100, false);
  assert.equal(h.undo(s("ABC")).text, "abc");
  assert.equal(h.undo(s("abc")).text, "ab");
  assert.equal(h.redo(s("ab")).text, "abc");
  assert.equal(h.undo(s("abc")).text, "ab");
  assert.equal(h.undo(s("ab")).text, "");
  assert.equal(h.undo(s("")), null);
});

test("complétion : mots du fichier et mots-clés", () => {
  const code = "const userName = 1;\nconst userList = [userName];\nus";
  assert.deepEqual(A.completions(code, code.length, "a.ts"), { prefix: "us", items: ["userName", "userList", "useRef", "useMemo", "useState", "useEffect", "useCallback"] });
  assert.deepEqual(A.completions("retu", 4, "a.ts").items, ["return"]);
  assert.deepEqual(A.completions("userName", 3, "a.ts").items, [], "au milieu d'un mot");
  assert.deepEqual(A.completions("u", 1, "a.ts").items, []);
});

test("symboles par langage", () => {
  const names = (code, p) => A.symbols(code, p).map((s) => `${s.kind} ${s.name} ${s.line}`);
  assert.deepEqual(names("export default function App() {}\nconst go = async (a) => a;\nclass B {\n  run(x: number): void {\n    if (x) {\n    }\n  }\n}\ntype T = {};\nconst n = 1;", "a.ts"), [
    "function App 0",
    "function go 1",
    "class B 2",
    "method run 3",
    "type T 8",
  ]);
  assert.deepEqual(names("class A:\n    async def f(self):\n        pass", "a.py"), ["class A 0", "function f 1"]);
  assert.deepEqual(names("data class P(val a: Int)\nprivate suspend fun String.load() {}", "a.kt"), ["class P 0", "function load 1"]);
  assert.deepEqual(names("# Titre\n## Sous", "a.md"), ["# Titre 0", "## Sous 1"]);
  assert.deepEqual(names("x", "a.bin"), []);
});

test("vérifications : JSON", () => {
  assert.equal(A.diagnose('{"a": [1, 2.5e3, true, null, "\\n"]}', "a.json"), null);
  assert.deepEqual(A.diagnose('{\n "a": 1,\n}', "a.json"), { kind: "json", line: 2 });
  assert.equal(A.diagnose('{\n // ok\n "a": 1,\n}', "tsconfig.json"), null);
  assert.equal(A.diagnose('{"a" 1}', "a.json").kind, "json");
  assert.equal(A.diagnose("{} x", "a.json").kind, "json");
});

test("vérifications : parenthèses, sans fausse alerte sur les chaînes et commentaires", () => {
  for (const [code, p] of [
    ['const a = "(";  // )\n/* ] */ f(`}\n${x}`);', "a.ts"],
    ["const re = /\\(/g; s.split(/[)]/);", "a.js"],
    ["<Text>l'app (ici)</Text>\n{ok ? <A {...p} /> : null}", "a.tsx"],
    ['s = """(\n"""\n# [', "a.py"],
    ["a { b: url('(') }", "a.css"],
  ]) {
    assert.equal(A.diagnose(code, p), null, code);
  }
  assert.deepEqual(A.diagnose("function f() {\n  g(1;\n}", "a.js"), { kind: "unexpected", char: "}", line: 2 });
  assert.deepEqual(A.diagnose("class A {\n  fun f() {\n  }\n", "a.kt"), { kind: "unclosed", char: "{", line: 0 });
  assert.equal(A.diagnose("a)", "a.sh"), null);
});

const io = {
  list: async (dir) => readdirSync(dir).map((name) => ({ name, isDir: statSync(path.join(dir, name)).isDirectory(), size: statSync(path.join(dir, name)).size })),
  read: async (p) => new Uint8Array(readFileSync(p)),
};

test("remplacement multi-fichiers : aperçu, fichiers ignorés, fichier modifié entre-temps", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "scan-"));
  const put = (name, data) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), data);
  };
  put("a.ts", "\uFEFFfoo();\r\nfoo();\r\n");
  put("src/b.ts", "const Foo = foo;\n");
  put("node_modules/x.js", "foo");
  put(".git/config", "foo");
  put("latin1.txt", Buffer.from([0x66, 0x6f, 0x6f, 0x20, 0xe9]));
  put("image.bin", Buffer.from([0x66, 0x6f, 0x6f, 0x00]));

  const plan = await S.planReplace(io, root, "foo", "bar", true);
  assert.deepEqual(plan.changes.map((c) => [c.path, c.count]), [["a.ts", 2], ["src/b.ts", 1]]);
  assert.equal(readFileSync(path.join(root, "a.ts"), "utf8").includes("bar"), false, "l'aperçu n'écrit rien");

  writeFileSync(path.join(root, "src/b.ts"), "autre chose\n");
  const found = [];
  await S.scanText(io, root, (p) => void found.push(p));
  assert.ok(found.includes("latin1.txt"), "la recherche simple le lit quand même");
  const result = await S.applyReplace(plan.changes, {
    read: async (p) => S.strictUtf8(readFileSync(path.join(root, p))),
    write: async (p, text) => writeFileSync(path.join(root, p), text),
  });
  assert.deepEqual(result, { written: ["a.ts"], skipped: ["src/b.ts"] });
  assert.equal(readFileSync(path.join(root, "a.ts"), "utf8"), "\uFEFFbar();\r\nbar();\r\n", "BOM et fins de ligne conservés");
  assert.equal(readFileSync(path.join(root, "src/b.ts"), "utf8"), "autre chose\n");
  rmSync(root, { recursive: true, force: true });
});

test("onglets : limite, saisies gardées", () => {
  T.openTab("r", "a");
  T.setDraft("r", "a", { text: "x", original: "", disk: null });
  for (const p of ["b", "c", "d", "e", "f", "g", "g"]) T.openTab("r", p);
  assert.deepEqual(T.openPaths("r"), ["a", "c", "d", "e", "f", "g"], "le brouillon n'est pas fermé");
  assert.equal(T.getDraft("r", "a").text, "x");
  T.closeTab("r", "a");
  assert.equal(T.getDraft("r", "a"), undefined);
});

test("onglets : renommer ou supprimer un fichier ou un dossier", () => {
  for (const p of ["src/a", "src/b", "srcx", "c"]) T.openTab("m", p);
  T.setDraft("m", "src/a", { text: "x", original: "", disk: "" });
  T.moveTabs("m", "src", "lib");
  assert.deepEqual(T.openPaths("m"), ["lib/a", "lib/b", "srcx", "c"]);
  assert.equal(T.getDraft("m", "lib/a").text, "x", "la saisie suit le fichier");
  T.closeUnder("m", "lib");
  assert.deepEqual(T.openPaths("m"), ["srcx", "c"]);
});
