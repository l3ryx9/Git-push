// Fusion ou récupération coupée en route (app tuée) : rien de faux ne doit partir sur le serveur.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";

import { commit, context, git, onServer, read, startGitServer, write } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const disk = await import("./helpers/node-fs.mjs");
const server = await startGitServer();
after(() => server.close());

const message = () => "Sync auto";
const file = (v) => `ligne 1\nVALEUR = ${v}\nligne 3\n`;
const BASE = { "app.txt": file("base"), "b.txt": "b\n", "c.txt": "c\n" };
const journal = (dir) => path.join(dir, ".git", "gitpush-merge.json");
const sync = (dir) => engine.syncRepo(context(dir), { message });

/** Le même fichier modifié des deux côtés, plus des changements distants sans conflit. */
function conflicting() {
  const repo = server.create(BASE);
  server.pushFromElsewhere(repo.bare, { "app.txt": file("serveur"), "b.txt": "b serveur\n", "neuf.txt": "neuf\n" });
  commit(repo.dir, { "app.txt": file("telephone") }, "telephone");
  return repo;
}

function assertNothingWrongOnServer(bare) {
  assert.equal(onServer(bare, "app.txt"), file("serveur"));
  assert.equal(onServer(bare, "b.txt"), "b serveur\n");
  assert.equal(onServer(bare, "neuf.txt"), "neuf\n");
}

test("état de conflit non mémorisé : la synchro suivante le retrouve au lieu de commiter les marqueurs", async () => {
  const { bare, dir } = conflicting();
  const first = await engine.pullRemote(context(dir));
  assert.equal(first.kind, "conflict");
  engine.dropCache(dir); // l'app est tuée ici, avant d'avoir enregistré l'état

  const { summary, merge } = await sync(dir);
  assert.equal(summary.pulled, "conflict");
  assert.equal(summary.committed, 0);
  assert.equal(summary.pushed, false);
  assert.deepEqual(merge.conflicts, ["app.txt"]);
  assert.match(read(dir, "app.txt"), /^<<<<<<< /m);
  assertNothingWrongOnServer(bare);
});

test("coupure à CHAQUE écriture d'une récupération avec conflit", async () => {
  let points = 0;
  for (let n = 0; ; n++) {
    const { bare, dir } = conflicting();
    git(dir, "fetch", "-q", bare, "+main:refs/remotes/origin/main");
    disk.killAfter(n);
    let finished = false;
    try {
      await engine.mergeInto(context(dir), "refs/remotes/origin/main", "origin/main");
      finished = true;
    } catch {
      /* application « tuée » */
    }
    disk.revive();
    engine.dropCache(dir);

    const { summary, merge } = await sync(dir);
    assert.equal(summary.pulled, "conflict", `coupure après ${n} écritures`);
    assert.equal(summary.pushed, false, `coupure après ${n} écritures`);
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "telephone", `commit parasite (${n})`);
    assert.deepEqual(merge.conflicts, ["app.txt"]);
    assert.equal(read(dir, "b.txt"), "b serveur\n");
    assert.equal(read(dir, "neuf.txt"), "neuf\n");
    assertNothingWrongOnServer(bare);
    points++;
    if (finished) break;
  }
  assert.ok(points > 5, `${points} points de coupure seulement`);
});

for (const [title, local] of [
  ["avance rapide", null],
  ["fusion sans conflit", { "c.txt": "c telephone\n" }],
]) {
  test(`coupure à CHAQUE écriture d'une ${title} : les changements distants ne sont jamais annulés`, async () => {
    let points = 0;
    for (let n = 0; ; n++) {
      const { bare, dir } = server.create(BASE);
      server.pushFromElsewhere(bare, { "app.txt": file("serveur"), "b.txt": "b serveur\n", "neuf.txt": "neuf\n" });
      if (local) commit(dir, local, "telephone");
      git(dir, "fetch", "-q", bare, "+main:refs/remotes/origin/main");
      disk.killAfter(n);
      let finished = false;
      try {
        await engine.mergeInto(context(dir), "refs/remotes/origin/main", "origin/main");
        finished = true;
      } catch {
        /* application « tuée » */
      }
      disk.revive();
      engine.dropCache(dir);

      await sync(dir);
      assertNothingWrongOnServer(bare);
      assert.equal(read(dir, "b.txt"), "b serveur\n", `coupure après ${n} écritures`);
      assert.equal(read(dir, "neuf.txt"), "neuf\n", `coupure après ${n} écritures`);
      if (local) assert.equal(onServer(bare, "c.txt"), "c telephone\n", `commit local perdu (${n})`);
      assert.equal(git(dir, "status", "--porcelain"), "", `copie sale après ${n} écritures`);
      assert.ok(!existsSync(journal(dir)));
      points++;
      if (finished) break;
    }
    assert.ok(points > 3, `${points} points de coupure seulement`);
  });
}

test("abandonner ou terminer la fusion efface le journal", async () => {
  for (const end of ["abort", "finish"]) {
    const { dir } = conflicting();
    const { merge } = await engine.pullRemote(context(dir));
    assert.ok(existsSync(journal(dir)));
    if (end === "abort") await engine.abortMerge(dir, merge);
    else {
      await engine.resolveConflict(dir, merge, "app.txt", "theirs");
      await engine.finishMerge(context(dir), merge);
    }
    assert.ok(!existsSync(journal(dir)), end);
    assert.equal((await engine.recoverMerge(dir)).kind, "none", end);
  }
});

test("fichier non suivi présent avant la fusion : conservé après un retour en arrière", async () => {
  const repo = server.create(BASE);
  server.pushFromElsewhere(repo.bare, { "neuf.txt": "neuf\n", "b.txt": "b serveur\n" });
  write(repo.dir, { "neuf.txt": "neuf\n" }); // identique à la version distante : autorisé
  git(repo.dir, "fetch", "-q", repo.bare, "+main:refs/remotes/origin/main");
  disk.killAfter(6);
  await engine.mergeInto(context(repo.dir), "refs/remotes/origin/main", "origin/main").catch(() => {});
  disk.revive();
  engine.dropCache(repo.dir);
  await engine.recoverMerge(repo.dir);
  assert.equal(read(repo.dir, "neuf.txt"), "neuf\n");
});

test("marqueurs apparus dans un fichier : la synchro s'arrête ; marqueurs déjà versionnés : acceptés", async () => {
  const marked = "<<<<<<< a\n1\n=======\n2\n>>>>>>> b\n";
  const fresh = server.create(BASE);
  write(fresh.dir, { "b.txt": marked });
  await assert.rejects(sync(fresh.dir), (e) => e.code === "ConflictMarkers" && e.data.files.includes("b.txt"));
  assert.equal(onServer(fresh.bare, "b.txt"), "b\n");

  const documented = server.create({ "doc.md": marked });
  write(documented.dir, { "doc.md": `${marked}suite\n` });
  assert.equal((await sync(documented.dir)).summary.pushed, true);
});
