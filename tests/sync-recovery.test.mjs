// Synchro complète (liste des dépôts + moteur Git + serveur) après une app tuée.
import assert from "node:assert/strict";
import path from "node:path";
import test, { after } from "node:test";

import { commit, git, onServer, startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({
  "@react-native-async-storage/async-storage": "./async-storage.mjs",
  "@/utils/secrets": "./secrets.mjs",
  "@/utils/accounts": "./accounts.mjs",
  "react-native": "./app.mjs",
  "../errorLog": "./app.mjs",
  "../native": "./app.mjs",
  "./syncLog": "./app.mjs",
});
const disk = await import("./helpers/node-fs.mjs");
const store = await import("../utils/git/store.ts");
const sync = await import("../utils/git/sync.ts");
const server = await startGitServer();
after(() => server.close());

test("conflit non mémorisé : l'écran le retrouve, et la synchro reste bloquée tant qu'il existe", async () => {
  const { bare, dir } = server.create({ "app.txt": "base\n" });
  server.pushFromElsewhere(bare, { "app.txt": "serveur\n" });
  commit(dir, { "app.txt": "telephone\n" }, "telephone");
  const folder = path.relative(disk.REPOS_PATH, dir);
  await store.addContainer({ id: "r", name: "r", url: "x", folder, createdAt: 1, auth: "none", author: { name: "t", email: "t@t" }, remote: "origin", sync: store.DEFAULT_SYNC });

  const engine = await import("../utils/git/engine.ts");
  await engine.pullRemote(await store.ctxFor(await store.getContainer("r")));
  assert.equal((await store.getContainer("r")).merge, undefined); // jamais enregistré

  await assert.rejects(sync.syncContainer("r", "manual"), (e) => e.code === "MergePending");
  assert.deepEqual((await store.getContainer("r")).merge.conflicts, ["app.txt"]);
  assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "telephone");
  assert.equal(onServer(bare, "app.txt"), "serveur\n");
});

test("commande du terminal en cours : la synchro refuse sans rien commiter, puis reprend", async () => {
  const { bare, dir } = server.create({ "app.txt": "base\n" });
  const folder = path.relative(disk.REPOS_PATH, dir);
  await store.addContainer({ id: "t", name: "t", url: "x", folder, createdAt: 1, auth: "none", author: { name: "t", email: "t@t" }, remote: "origin", sync: store.DEFAULT_SYNC });
  const fsp = await import("node:fs/promises");
  await fsp.writeFile(path.join(dir, "app.txt"), "a moitie ecrit\n");

  const { markTerminalBusy } = await import("../utils/terminal/busy.ts");
  const release = markTerminalBusy("t");
  await assert.rejects(sync.syncContainer("t", "schedule"), (e) => e.code === "TerminalBusy");
  await assert.rejects(sync.pullContainer("t"), (e) => e.code === "TerminalBusy");
  assert.equal(onServer(bare, "app.txt"), "base\n");

  release();
  await sync.syncContainer("t", "manual");
  assert.equal(onServer(bare, "app.txt"), "a moitie ecrit\n");
});

test("merge ou rebase de git resté en plan : rien n'est commité ni envoyé", async () => {
  const { bare, dir } = server.create({ "app.txt": "base\n" });
  const folder = path.relative(disk.REPOS_PATH, dir);
  await store.addContainer({ id: "x", name: "x", url: "x", folder, createdAt: 1, auth: "none", author: { name: "t", email: "t@t" }, remote: "origin", sync: store.DEFAULT_SYNC });
  const fsp = await import("node:fs/promises");
  await fsp.writeFile(path.join(dir, "app.txt"), "<<<<<<< HEAD\nmoi\n=======\neux\n>>>>>>> autre\n");
  const head = git(dir, "rev-parse", "HEAD").trim();

  for (const mark of ["MERGE_HEAD", "CHERRY_PICK_HEAD"]) {
    await fsp.writeFile(path.join(dir, ".git", mark), `${head}\n`);
    await assert.rejects(sync.syncContainer("x", "manual"), (e) => e.code === "ExternalGitOp");
    await assert.rejects(sync.pullContainer("x"), (e) => e.code === "ExternalGitOp");
    await fsp.rm(path.join(dir, ".git", mark));
  }
  await fsp.mkdir(path.join(dir, ".git", "rebase-merge"));
  await assert.rejects(sync.syncContainer("x", "schedule"), (e) => e.code === "ExternalGitOp");
  assert.equal(git(dir, "rev-parse", "HEAD").trim(), head);
  assert.equal(onServer(bare, "app.txt"), "base\n");
});

test("node_modules créé par le terminal : la synchro ne l'envoie pas", async () => {
  const { dir, bare } = server.create({ "app.txt": "base\n" });
  const folder = path.relative(disk.REPOS_PATH, dir);
  await store.addContainer({ id: "n", name: "n", url: "x", folder, createdAt: 1, auth: "none", author: { name: "t", email: "t@t" }, remote: "origin", sync: store.DEFAULT_SYNC });
  const fsp = await import("node:fs/promises");
  const { mergeExclude } = await import("../utils/terminal/exclude.ts");
  await fsp.mkdir(path.join(dir, ".git", "info"), { recursive: true });
  await fsp.writeFile(path.join(dir, ".git", "info", "exclude"), mergeExclude(""));
  await fsp.mkdir(path.join(dir, "web", "node_modules", "x"), { recursive: true });
  await fsp.writeFile(path.join(dir, "web", "node_modules", "x", "index.js"), "1\n");
  await fsp.writeFile(path.join(dir, "web", "main.js"), "2\n");

  await sync.syncContainer("n", "manual");
  assert.equal(onServer(bare, "web/main.js"), "2\n");
  assert.equal(git(bare, "ls-tree", "-r", "--name-only", "main").includes("node_modules"), false);
});
