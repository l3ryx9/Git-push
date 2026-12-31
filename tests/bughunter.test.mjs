// Bug Hunter : contrôle local sur de vrais fichiers.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const { scanProject, importsOf, formatReport } = await import("../utils/code/bugHunter.ts");

function project(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "gitpush-bh-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}
const list = (dir, rel = "") =>
  readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]));
const scan = (files, more = {}) => {
  const dir = project(files);
  return scanProject({
    files: list(dir),
    read: async (p) => (existsSync(path.join(dir, p)) ? readFileSync(path.join(dir, p), "utf8") : null),
    exists: async (p) => existsSync(path.join(dir, p)),
    ...more,
  });
};
const keys = (report) => report.findings.map((f) => `${f.key} ${f.path}${f.line ? `:${f.line}` : ""}${f.vars?.name ? ` ${f.vars.name}` : ""}`);

test("projet sain : rien à signaler", async () => {
  const report = await scan({
    "package.json": JSON.stringify({ name: "a", dependencies: { react: "1", "@s/x": "1" }, devDependencies: { "@types/estree": "1" } }),
    "tsconfig.json": '{\n // commentaire\n "compilerOptions": { "paths": { "@/*": ["./*"] }, },\n}',
    "src/a.ts": 'import React from "react";\nimport type { X } from "estree";\nimport { y } from "@s/x/sub";\nimport fs from "node:fs";\nimport path from "path";\nimport { b } from "./b";\nimport c from "@/src/c.js";\nimport d from "./dir";\nimport img from "./logo.png";\nimport p from "./p";\n// import z from "./absent";\n/* require("./absent") */\n',
    "src/b.tsx": "export const b = 1;\n",
    "src/c.ts": "export default 1;\n",
    "src/dir/index.js": "module.exports = 1;\n",
    "src/logo.png": "x",
    "src/p.android.ts": "export default 1;\n",
  });
  assert.deepEqual(keys(report), []);
});

test("fichiers absents, paquets non déclarés, JSON, conflits, accolades, indentation", async () => {
  const report = await scan({
    "package.json": JSON.stringify({ dependencies: {} }),
    "a.js": 'const x = require("./nope");\nimport left from "left-pad";\nimport again from "left-pad";\n',
    "bad.json": '{\n  "a": 1,\n}\n',
    "c.ts": "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> autre\n",
    "d.kt": "fun a() {\n  if (true) {\n}\n",
    "e.py": "def a():\n\treturn 1\ndef b():\n    return 2\n",
  });
  assert.deepEqual(keys(report), [
    "missingFile a.js:1 ./nope",
    "json bad.json:3",
    "conflict c.ts:1",
    "undeclared a.js:2 left-pad",
    "unclosed d.kt:1",
    "pyIndent e.py:4",
  ]);
});

test("dépendances non verrouillées, workflow et état Git", async () => {
  const report = await scan(
    {
      "package.json": JSON.stringify({ scripts: { test: "x" }, dependencies: { a: "^2.0.0", b: "1" }, devDependencies: { a: "^1.0.0" } }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { a: "^1.0.0" }, devDependencies: {} }, "node_modules/a": {} } }),
      ".github/workflows/ci.yml": "on: push\njobs:\n  a:\n    steps:\n      - run: npm run lint\n      - run: npm run test\n      - run: node ci/absent.js\n",
    },
    { git: { tracked: [".env", "src/a.ts"], detached: true, merging: true }, isSensitive: (f) => f === ".env", lintWorkflow: () => [] }
  );
  const found = keys(report).join("\n");
  for (const expected of ["notLocked package.json b", "lockOld package.json a", "twice package.json a", "ciScript .github/workflows/ci.yml:5 lint", "ciFile .github/workflows/ci.yml:7 ci/absent.js", "merging .git", "detached .git", "trackedSecret .env"]) {
    assert.ok(found.includes(expected), `${expected}\n${found}`);
  }
  assert.ok(!found.includes("ci.yml:6"));
});

test("imports : multi-lignes, dynamiques ; pas le texte d'une chaîne", () => {
  const found = importsOf('import {\n  a,\n  b,\n} from "./a";\nexport * from "./b";\nimport "./c";\nconst d = await import("./d");\nconst s = "require(\'./non\')";\nArray.from("abc");\n');
  assert.deepEqual(found.map((f) => f.spec).sort(), ["./a", "./b", "./c", "./d"]);
});

test("rapport : texte traduit et limites annoncées", async () => {
  const report = await scan({ "x.json": "{" });
  const text = formatReport(report, (key) => key);
  assert.match(text, /^bh\.head\n✖ x\.json:1 — bh\.json\nbh\.limits$/);
});
