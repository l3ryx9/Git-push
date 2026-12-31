// Bugs trouvés pendant l'audit : synchro et fichiers déjà préparés, annulation des modifications.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import { context, git, startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const { exactText } = await import("../utils/git/diff.ts");
const server = await startGitServer();
after(() => server.close());

const FAKE_TOKEN = "ghp_" + "q7Zp2LmX9aVb4TnK8sRd3JhW6yCf1GuE5oPi";
const onServer = (bare) => git(bare, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean).sort();
const staged = async (dir) => (await engine.getStatus(dir)).filter((s) => s.staged).map((s) => s.path);

test("synchro : un secret préparé à l'avance ne part pas tout seul", async () => {
  const { dir, bare } = server.create({ "a.txt": "1\n" });
  writeFileSync(`${dir}/.env`, "API_KEY=abc\n");
  writeFileSync(`${dir}/conf.js`, `const t = '${FAKE_TOKEN}';\n`);
  writeFileSync(`${dir}/note.txt`, "normal\n");
  await engine.stagePaths(dir, [".env", "conf.js", "note.txt"]);

  const { summary } = await engine.syncRepo(context(dir), { message: () => "sync" });

  assert.equal(summary.pushed, true);
  assert.deepEqual(onServer(bare), ["a.txt", "note.txt"]);
  assert.deepEqual([...summary.skippedSensitive].sort(), [".env", "conf.js"]);
  // Les fichiers restent sur le téléphone, hors de l'index.
  assert.equal(readFileSync(`${dir}/.env`, "utf8"), "API_KEY=abc\n");
  assert.ok(existsSync(`${dir}/conf.js`));
  assert.deepEqual(await staged(dir), []);
});

test("synchro : un fichier sensible déjà suivi continue d'être synchronisé", async () => {
  const { dir, bare } = server.create({ ".env": "MODE=a\n" });
  writeFileSync(`${dir}/.env`, "MODE=b\n");
  await engine.stagePaths(dir, [".env"]);

  const { summary } = await engine.syncRepo(context(dir), { message: () => "sync" });

  assert.deepEqual(summary.skippedSensitive, []);
  assert.equal(git(bare, "show", "main:.env"), "MODE=b\n");
});

test("annuler : les modifications préparées sont annulées aussi, sans toucher aux voisins", async () => {
  const { dir } = server.create({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n", "d.txt": "d\n", "main.js": "js\n", "main.json": "json\n" });
  writeFileSync(`${dir}/a.txt`, "préparé\n");
  writeFileSync(`${dir}/b.txt`, "préparé\n");
  await engine.stagePaths(dir, ["a.txt", "b.txt"]);
  writeFileSync(`${dir}/b.txt`, "puis modifié encore\n");
  unlinkSync(`${dir}/c.txt`);
  await engine.stagePaths(dir, ["c.txt"]); // suppression préparée
  unlinkSync(`${dir}/d.txt`); // suppression non préparée
  writeFileSync(`${dir}/nouveau.txt`, "x\n");
  await engine.stagePaths(dir, ["nouveau.txt"]);
  writeFileSync(`${dir}/main.js`, "à annuler\n");
  writeFileSync(`${dir}/main.json`, "à garder\n");

  const status = await engine.getStatus(dir);
  await engine.discardChanges(dir, status.filter((s) => s.path !== "main.json"));

  for (const [file, text] of [["a.txt", "a\n"], ["b.txt", "b\n"], ["c.txt", "c\n"], ["d.txt", "d\n"], ["main.js", "js\n"], ["main.json", "à garder\n"]]) {
    assert.equal(readFileSync(`${dir}/${file}`, "utf8"), text, file);
  }
  assert.ok(!existsSync(`${dir}/nouveau.txt`));
  assert.equal(git(dir, "status", "--porcelain"), " M main.json\n");
});

const latin1 = (text) => Buffer.from(text, "latin1");
const lines = (first, last) => `${first}\n1\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;

test("synchro : un fichier non UTF-8 modifié des deux côtés n'est jamais réécrit", async () => {
  const { dir, bare } = server.create({ "vieux.txt": latin1(lines("été", "fin")) });
  server.pushFromElsewhere(bare, { "vieux.txt": latin1(lines("été", "fin serveur")) });
  writeFileSync(`${dir}/vieux.txt`, latin1(lines("été téléphone", "fin")));

  const { summary } = await engine.syncRepo(context(dir), { message: () => "sync" });

  assert.equal(summary.pulled, "conflict");
  assert.equal(summary.pushed, false);
  // Les octets des deux versions sont intacts.
  assert.deepEqual(readFileSync(`${dir}/vieux.txt`), latin1(lines("été téléphone", "fin")));
  assert.deepEqual(execFileSync("git", ["-C", bare, "show", "main:vieux.txt"]), latin1(lines("été", "fin serveur")));
});

test("texte exact : UTF-8 accepté, autre encodage et binaire refusés", () => {
  assert.equal(exactText(new TextEncoder().encode("é 😀\r\n")), "é 😀\r\n");
  assert.equal(exactText(Buffer.from("\uFEFFavec BOM", "utf8")), "\uFEFFavec BOM");
  assert.equal(exactText(latin1("été")), null);
  assert.equal(exactText(new Uint8Array([65, 0, 66])), null);
});
