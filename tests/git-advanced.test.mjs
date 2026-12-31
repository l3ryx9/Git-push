// Stash, cherry-pick, réécriture, rebasage et stage par ligne, vérifiés avec le vrai git.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";

import { commit, context, git, read, startGitServer, write } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const stash = await import("../utils/git/stash.ts");
const history = await import("../utils/git/history.ts");
const backups = await import("../utils/git/backups.ts");
const partial = await import("../utils/git/partial.ts");
const { applySelection, changeBlocks } = await import("../utils/git/linesPure.ts");
const { lfsPatterns, matchesPattern, isLfsPointer } = await import("../utils/git/lfsPure.ts");
const disk = await import("./helpers/node-fs.mjs");
const server = await startGitServer();
after(() => server.close());

const lines = (...l) => l.map((x) => `${x}\n`).join("");
const BASE = { "a.txt": lines("un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"), "b.txt": "b\n", "d/c.txt": "c\n" };

function fresh(files = BASE) {
  const repo = server.create(files);
  return { ...repo, ctx: context(repo.dir) };
}
/** Après des commandes git « à la main », on oublie ce que l'app avait en cache. */
const outside = (dir, ...args) => {
  const out = git(dir, ...args);
  engine.dropCache(dir);
  return out;
};
const porcelain = (dir) => git(dir, "status", "--porcelain").split("\n").filter(Boolean).sort();
const head = (dir) => git(dir, "rev-parse", "HEAD").trim();
const subjects = (dir, ref = "HEAD") => git(dir, "log", "--format=%s", ref).split("\n").filter(Boolean);
const code = (c) => (e) => e.code === c;
const snapshot = (dir, names) => Object.fromEntries(names.map((n) => [n, existsSync(path.join(dir, n)) ? read(dir, n) : null]));
const NAMES = ["a.txt", "b.txt", "d/c.txt", "neuf.txt", "libre.txt"];

/** Changements préparés, non préparés, en partie préparés, supprimés et non suivis. */
function dirty(dir) {
  write(dir, { "a.txt": read(dir, "a.txt").replace("un\n", "UN\n") });
  git(dir, "add", "a.txt");
  write(dir, { "a.txt": read(dir, "a.txt").replace("dix\n", "DIX\n"), "neuf.txt": "neuf\n" });
  git(dir, "add", "neuf.txt");
  rmSync(path.join(dir, "b.txt"));
  write(dir, { "libre.txt": "pas suivi\n" });
  engine.dropCache(dir);
}

// ─── Stash ────────────────────────────────────────────────────────────────────

test("stash : copie propre ensuite, et le vrai git sait tout rendre", async () => {
  const { dir, ctx } = fresh();
  dirty(dir);
  const before = { files: snapshot(dir, NAMES), status: porcelain(dir), staged: git(dir, "diff", "--cached") };
  const res = await stash.pushStash(ctx, { includeUntracked: true, message: "essai" });
  assert.deepEqual(res.kept, []);
  assert.deepEqual(porcelain(dir), []);
  assert.match(git(dir, "stash", "list"), /stash@\{0\}: On main: essai/);
  outside(dir, "stash", "pop", "--index", "-q");
  assert.deepEqual(snapshot(dir, NAMES), before.files);
  assert.deepEqual(porcelain(dir), before.status);
  assert.equal(git(dir, "diff", "--cached"), before.staged);
});

test("stash : reprise par l'app, y compris ce qui n'était préparé qu'en partie", async () => {
  const { dir, ctx } = fresh();
  dirty(dir);
  const before = { files: snapshot(dir, NAMES), status: porcelain(dir), staged: git(dir, "diff", "--cached") };
  await stash.pushStash(ctx, { includeUntracked: true });
  await stash.applyStash(ctx, 0, { drop: true });
  assert.deepEqual(snapshot(dir, NAMES), before.files);
  assert.deepEqual(porcelain(dir), before.status);
  assert.equal(git(dir, "diff", "--cached"), before.staged);
  assert.deepEqual(await stash.listStashes(dir), []);
  assert.equal((await backups.listBackups(dir))[0].kind, "stash"); // toujours récupérable
});

test("stash : sans les non suivis, ils restent en place ; une entrée faite par git est lue", async () => {
  const { dir, ctx } = fresh();
  dirty(dir);
  await stash.pushStash(ctx);
  assert.equal(read(dir, "libre.txt"), "pas suivi\n");
  assert.deepEqual(porcelain(dir), ["?? libre.txt"]);
  write(dir, { "b.txt": "fait par git\n" });
  outside(dir, "stash", "push", "-q", "-m", "du terminal");
  const list = await stash.listStashes(dir);
  assert.equal(list.length, 2);
  assert.match(list[0].message, /du terminal/);
  await stash.applyStash(ctx, 0);
  assert.equal(read(dir, "b.txt"), "fait par git\n");
});

test("stash : au moindre conflit, rien n'est écrit et l'entrée est gardée ; la branche dédiée passe", async () => {
  const { dir, ctx } = fresh();
  write(dir, { "a.txt": read(dir, "a.txt").replace("un\n", "MIEN\n"), "b.txt": "stash b\n" });
  await stash.pushStash(ctx);
  commit(dir, { "a.txt": read(dir, "a.txt").replace("un\n", "AUTRE\n") }, "change la même ligne");
  engine.dropCache(dir);
  const before = snapshot(dir, NAMES);
  await assert.rejects(stash.applyStash(ctx, 0, { drop: true }), code("StashConflict"));
  assert.deepEqual(snapshot(dir, NAMES), before);
  assert.deepEqual(porcelain(dir), []);
  assert.equal((await stash.listStashes(dir)).length, 1);
  await stash.stashToBranch(ctx, 0, "reprise");
  assert.equal(git(dir, "branch", "--show-current").trim(), "reprise");
  assert.equal(read(dir, "b.txt"), "stash b\n");
  assert.match(read(dir, "a.txt"), /^MIEN\n/);
});

test("stash : changements sur des lignes différentes fusionnés ; fichiers modifiés ou non suivis jamais écrasés", async () => {
  const { dir, ctx } = fresh();
  write(dir, { "a.txt": read(dir, "a.txt").replace("un\n", "MIEN\n") });
  write(dir, { "libre.txt": "du stash\n" });
  await stash.pushStash(ctx, { includeUntracked: true });
  write(dir, { "libre.txt": "écrit depuis\n" });
  await assert.rejects(stash.applyStash(ctx, 0), code("StashConflict"));
  assert.equal(read(dir, "libre.txt"), "écrit depuis\n");
  rmSync(path.join(dir, "libre.txt"));
  write(dir, { "a.txt": "travail en cours\n" });
  engine.dropCache(dir);
  await assert.rejects(stash.applyStash(ctx, 0), code("DirtyWorktree"));
  assert.equal(read(dir, "a.txt"), "travail en cours\n");
  outside(dir, "checkout", "-q", "a.txt");
  commit(dir, { "a.txt": read(dir, "a.txt").replace("dix\n", "AUTRE\n") }, "autre ligne");
  engine.dropCache(dir);
  await stash.applyStash(ctx, 0);
  assert.match(read(dir, "a.txt"), /^MIEN\n[\s\S]*AUTRE\n$/);
});

test("stash : supprimé puis récupéré", async () => {
  const { dir, ctx } = fresh();
  write(dir, { "b.txt": "un\n" });
  await stash.pushStash(ctx, { message: "premier" });
  write(dir, { "b.txt": "deux\n" });
  await stash.pushStash(ctx, { message: "second" });
  await stash.dropStash(dir, 1);
  assert.deepEqual((await stash.listStashes(dir)).map((s) => s.message), ["On main: second"]);
  const [backup] = await backups.listBackups(dir);
  await stash.restoreStash(ctx, backup.ref);
  assert.equal((await stash.listStashes(dir))[0].message, "On main: premier");
  assert.equal(git(dir, "stash", "list").split("\n").filter(Boolean).length, 2);
});

test("stash : application tuée à CHAQUE écriture, le travail n'est jamais perdu", async () => {
  for (const operation of ["push", "apply"]) {
    let points = 0;
    for (let n = 0; ; n++) {
      const { dir, ctx } = fresh();
      write(dir, { "a.txt": "modifié\n", "libre.txt": "non suivi\n" });
      engine.dropCache(dir);
      if (operation === "apply") await stash.pushStash(ctx, { includeUntracked: true });
      disk.killAfter(n);
      let finished = false;
      try {
        if (operation === "push") await stash.pushStash(ctx, { includeUntracked: true });
        else await stash.applyStash(ctx, 0, { drop: true });
        finished = true;
      } catch (e) {
        assert.ok(e, "coupure simulée");
      } finally {
        disk.revive();
      }
      engine.dropCache(dir);
      const listed = existsSync(path.join(dir, ".git/refs/stash")) ? git(dir, "rev-parse", "refs/stash").trim() : null;
      const has = (file, text, rev) => {
        if (existsSync(path.join(dir, file)) && read(dir, file) === text) return true;
        try {
          return !!rev && git(dir, "show", `${rev}:${file}`) === text;
        } catch {
          return false;
        }
      };
      assert.ok(has("a.txt", "modifié\n", listed), `${operation} : a.txt perdu à l'écriture ${n}`);
      assert.ok(has("libre.txt", "non suivi\n", listed && `${listed}^3`), `${operation} : libre.txt perdu à l'écriture ${n}`);
      if (finished) break;
      points++;
      assert.ok(points < 300, "boucle sans fin");
    }
    assert.ok(points > 3, `${operation} : ${points} points de coupure`);
  }
});

// ─── Réécriture ───────────────────────────────────────────────────────────────

/** Trois commits locaux sur le commit déjà envoyé. */
function threeCommits() {
  const repo = fresh();
  commit(repo.dir, { "a.txt": read(repo.dir, "a.txt").replace("un\n", "UN\n") }, "c1");
  commit(repo.dir, { "b.txt": "b2\n" }, "c2");
  commit(repo.dir, { "a.txt": read(repo.dir, "a.txt").replace("dix\n", "DIX\n"), "neuf.txt": "n\n" }, "c3");
  engine.dropCache(repo.dir);
  return repo;
}
const plan = async (dir) => {
  const h = await history.editableHistory(dir);
  return { base: h.base, head: h.head, items: h.commits.filter((c) => !c.published).map((c) => ({ oid: c.oid, action: "pick" })) };
};
/** Plan sur les seuls commits locaux. */
async function localPlan(dir) {
  const p = await plan(dir);
  p.base = git(dir, "rev-parse", "refs/remotes/origin/main").trim();
  return p;
}

test("historique : commits envoyés marqués, arrêt au premier commit", async () => {
  const { dir } = threeCommits();
  const h = await history.editableHistory(dir);
  assert.equal(h.stoppedAt, "root");
  assert.deepEqual(h.commits.map((c) => c.message), ["c1", "c2", "c3"]);
  assert.deepEqual(h.commits.map((c) => c.published), [false, false, false]);
  assert.equal(h.base, git(dir, "rev-parse", "origin/main").trim());
});

test("squash et fixup : même contenu final, historique réduit, ancien état sauvegardé", async () => {
  const { dir, ctx } = threeCommits();
  const old = head(dir);
  const tree = git(dir, "rev-parse", "HEAD^{tree}");
  const p = await localPlan(dir);
  p.items[1].action = "squash";
  p.items[2].action = "fixup";
  const res = await history.rewrite(ctx, p);
  assert.equal(res.kind, "updated");
  assert.deepEqual(subjects(dir), ["c1", "base"]);
  assert.match(git(dir, "log", "-1", "--format=%B"), /c1\n\nc2/);
  assert.equal(git(dir, "rev-parse", "HEAD^{tree}"), tree);
  assert.deepEqual(porcelain(dir), []);
  const [backup] = await backups.listBackups(dir);
  assert.equal(backup.oid, old);
  await history.resetToBackup(ctx, backup.ref);
  assert.equal(head(dir), old);
  assert.deepEqual(porcelain(dir), []);
});

test("renommer, supprimer, réordonner", async () => {
  const { dir, ctx } = threeCommits();
  const p = await localPlan(dir);
  const [c1, c2, c3] = p.items;
  p.items = [{ ...c3 }, { ...c1, action: "reword", message: "premier renommé" }, { ...c2, action: "drop" }];
  await history.rewrite(ctx, p);
  assert.deepEqual(subjects(dir), ["premier renommé", "c3", "base"]);
  assert.equal(read(dir, "b.txt"), "b\n"); // c2 supprimé
  assert.match(read(dir, "a.txt"), /^UN\n[\s\S]*DIX\n$/);
  assert.equal(read(dir, "neuf.txt"), "n\n");
  assert.deepEqual(porcelain(dir), []);
  git(dir, "fsck", "--full");
});

test("conflit pendant la réécriture : rien ne bouge", async () => {
  const { dir, ctx } = fresh();
  commit(dir, { "b.txt": "x\n" }, "x");
  commit(dir, { "b.txt": "y\n" }, "y");
  engine.dropCache(dir);
  const old = head(dir);
  const p = await localPlan(dir);
  p.items[0].action = "drop";
  await assert.rejects(history.rewrite(ctx, p), code("RewriteConflict"));
  assert.equal(head(dir), old);
  assert.equal(read(dir, "b.txt"), "y\n");
  assert.deepEqual(porcelain(dir), []);
  assert.deepEqual(await backups.listBackups(dir), []);
});

test("commits déjà envoyés : pas de réécriture sur place, mais possible dans une nouvelle branche", async () => {
  const { dir, bare, ctx } = threeCommits();
  git(dir, "push", "-q", bare, "main");
  outside(dir, "update-ref", "refs/remotes/origin/main", "main");
  const old = head(dir);
  const h = await history.editableHistory(dir);
  assert.ok(h.commits.every((c) => c.published));
  const p = { base: h.base, head: h.head, items: h.commits.map((c, i) => ({ oid: c.oid, action: i ? "fixup" : "pick" })) };
  await assert.rejects(history.rewrite(ctx, p), code("RewritePublished"));
  assert.equal(head(dir), old);
  const res = await history.rewrite(ctx, { ...p, newBranch: "propre" });
  assert.deepEqual(res, { kind: "branch", name: "propre", emptied: [] });
  assert.equal(head(dir), old);
  assert.equal(subjects(dir, "propre").length, h.commits.length - 1); // tout fondu dans le premier
});

test("refus : copie modifiée, plan périmé, commit oublié, squash en tête", async () => {
  const { dir, ctx } = threeCommits();
  const old = head(dir);
  const p = await localPlan(dir);
  p.items[1].action = "drop";
  write(dir, { "d/c.txt": "en cours\n" });
  engine.dropCache(dir);
  await assert.rejects(history.rewrite(ctx, p), code("DirtyWorktree"));
  assert.equal(read(dir, "d/c.txt"), "en cours\n");
  outside(dir, "checkout", "-q", "d/c.txt");
  await assert.rejects(history.rewrite(ctx, { ...p, items: p.items.slice(1) }), code("HistoryChanged"));
  await assert.rejects(history.rewrite(ctx, { ...p, items: [{ ...p.items[0], action: "squash" }, ...p.items.slice(1)] }), code("RewriteNothingToSquash"));
  commit(dir, { "b.txt": "encore\n" }, "c4");
  engine.dropCache(dir);
  await assert.rejects(history.rewrite(ctx, p), code("HistoryChanged"));
  assert.equal(subjects(dir)[1], "c3");
  assert.equal(git(dir, "rev-parse", "HEAD~1").trim(), old);
});

test("réécriture tuée à CHAQUE écriture : ancien ou nouvel historique, jamais un mélange", async () => {
  let points = 0;
  for (let n = 0; ; n++) {
    const { dir, ctx } = threeCommits();
    const old = head(dir);
    const p = await localPlan(dir);
    p.items[1].action = "drop";
    disk.killAfter(n);
    let finished = false;
    try {
      await history.rewrite(ctx, p);
      finished = true;
    } catch (e) {
      assert.ok(e);
    } finally {
      disk.revive();
    }
    engine.dropCache(dir);
    rmSync(path.join(dir, ".git/index.lock"), { force: true });
    await engine.recoverMerge(dir);
    engine.dropCache(dir);
    assert.deepEqual(porcelain(dir), [], `écriture ${n}`);
    assert.ok(head(dir) === old || subjects(dir).join() === "c3,c1,base", `écriture ${n} : ${subjects(dir).join()}`);
    if (finished) break;
    assert.ok(++points < 300);
  }
  assert.ok(points > 3, `${points} points de coupure`);
});

// ─── Rebasage et cherry-pick ──────────────────────────────────────────────────

function diverged(mine, theirs) {
  const repo = fresh();
  git(repo.dir, "checkout", "-qb", "autre");
  commit(repo.dir, theirs, "autre");
  git(repo.dir, "checkout", "-q", "main");
  commit(repo.dir, mine, "mien");
  engine.dropCache(repo.dir);
  return repo;
}
const edit = (from, to) => ({ "a.txt": BASE["a.txt"].replace(`${from}\n`, `${to}\n`) });

test("rebasage : même résultat que git rebase", async () => {
  const { dir, ctx } = diverged(edit("un", "UN"), { ...edit("dix", "DIX"), "neuf.txt": "n\n" });
  git(dir, "branch", "temoin");
  const old = head(dir);
  await history.rebaseOnto(ctx, "refs/heads/autre");
  assert.deepEqual(subjects(dir), ["mien", "autre", "base"]);
  assert.deepEqual(porcelain(dir), []);
  const tree = git(dir, "rev-parse", "HEAD^{tree}");
  git(dir, "checkout", "-q", "temoin");
  git(dir, "rebase", "-q", "autre");
  assert.equal(git(dir, "rev-parse", "HEAD^{tree}"), tree);
  assert.equal((await backups.listBackups(dir))[0].oid, old);
});

test("rebasage en conflit : rien ne bouge", async () => {
  const { dir, ctx } = diverged(edit("un", "MIEN"), edit("un", "AUTRE"));
  const old = head(dir);
  await assert.rejects(history.rebaseOnto(ctx, "refs/heads/autre"), (e) => e.code === "RewriteConflict" && e.data.files[0] === "a.txt");
  assert.equal(head(dir), old);
  assert.deepEqual(porcelain(dir), []);
});

test("cherry-pick : auteur conservé, un seul parent", async () => {
  const { dir, ctx } = diverged(edit("un", "UN"), { ...edit("dix", "DIX"), "neuf.txt": "n\n" });
  outside(dir, "checkout", "-q", "autre");
  git(dir, "commit", "-q", "--amend", "--no-edit", "--author=Autrice <a@x>");
  const oid = head(dir);
  outside(dir, "checkout", "-q", "main");
  const res = await history.cherryPick(ctx, oid);
  assert.equal(res.kind, "picked");
  assert.equal(git(dir, "log", "-1", "--format=%an|%s|%p").trim().split("|")[0], "Autrice");
  assert.equal(git(dir, "log", "-1", "--format=%p").trim().split(" ").length, 1);
  assert.match(read(dir, "a.txt"), /^UN\n[\s\S]*DIX\n$/);
  assert.equal(read(dir, "neuf.txt"), "n\n");
  assert.deepEqual(porcelain(dir), []);
  assert.deepEqual(await history.cherryPick(ctx, oid), { kind: "empty" });
});

test("cherry-pick en conflit : résolu puis terminé, ou abandonné sans trace", async () => {
  for (const end of ["finish", "abort", "kept-ours"]) {
    const { dir, ctx } = diverged(edit("un", "MIEN"), { ...edit("un", "AUTRE"), "neuf.txt": "n\n" });
    const oid = git(dir, "rev-parse", "autre").trim();
    const old = head(dir);
    const res = await history.cherryPick(ctx, oid);
    assert.equal(res.kind, "conflict");
    assert.deepEqual(res.merge.conflicts, ["a.txt"]);
    assert.match(read(dir, "a.txt"), /^<<<<<<< /m);
    assert.equal((await engine.recoverMerge(dir)).kind, "conflict"); // app relancée
    if (end === "abort") {
      await engine.abortMerge(dir, res.merge);
      assert.equal(head(dir), old);
      assert.deepEqual(porcelain(dir), []);
      assert.equal(existsSync(path.join(dir, "neuf.txt")), false);
      continue;
    }
    writeFileSync(path.join(dir, "a.txt"), end === "finish" ? "résolu\n" : edit("un", "MIEN")["a.txt"]);
    await engine.resolveConflict(dir, res.merge, "a.txt", "worktree");
    await engine.finishMerge(ctx, res.merge);
    await engine.finishMerge(ctx, res.merge); // double appui : pas de second commit
    assert.deepEqual(subjects(dir), ["autre", "mien", "base"]);
    assert.equal((await engine.recoverMerge(dir)).kind, "none");
    assert.deepEqual(porcelain(dir), []);
  }
});

test("cherry-pick refusé : déjà présent, commit de fusion, copie modifiée", async () => {
  const { dir, ctx } = diverged(edit("un", "UN"), edit("dix", "DIX"));
  await assert.rejects(history.cherryPick(ctx, head(dir)), code("PickAlready"));
  write(dir, { "b.txt": "en cours\n" });
  engine.dropCache(dir);
  await assert.rejects(history.cherryPick(ctx, git(dir, "rev-parse", "autre").trim()), code("DirtyWorktree"));
  assert.equal(read(dir, "b.txt"), "en cours\n");
  outside(dir, "checkout", "-q", "b.txt");
  git(dir, "checkout", "-qb", "fusion", "autre");
  git(dir, "merge", "-q", "--no-ff", "-m", "m", "main");
  const merge = head(dir);
  outside(dir, "checkout", "-q", "main");
  await assert.rejects(history.cherryPick(ctx, merge), code("PickMerge"));
});

// ─── Ligne par ligne ──────────────────────────────────────────────────────────

test("sélection de lignes : rien = origine, tout = arrivée, à l'octet près", () => {
  const samples = ["", "a", "a\n", "a\nb\nc\n", "a\r\nb\r\n", "c\nb\na", "x\n\n\ny\n"];
  for (const a of samples) {
    for (const b of samples) {
      const all = new Set(changeBlocks(a, b).flatMap((x) => x.rows).filter((r) => r.t !== 0).map((r) => r.op));
      assert.equal(applySelection(a, b, new Set()), a);
      assert.equal(applySelection(a, b, all), b, JSON.stringify([a, b]));
    }
  }
  // Une dernière ligne sans saut de ligne ne se colle pas à l'ajout choisi.
  const rows = changeBlocks("c", "c\nd\n").flatMap((b) => b.rows);
  assert.equal(applySelection("c", "c\nd\n", new Set([rows.find((r) => r.text === "d").op])), "c\nd\n");
});

const pick = (pair, ...texts) =>
  new Set(changeBlocks(pair.from, pair.to).flatMap((b) => b.rows).filter((r) => r.t !== 0 && texts.includes(r.text)).map((r) => r.op));
const cached = (dir) => git(dir, "diff", "--cached", "-U0").split("\n").filter((l) => /^[+-](?![+-])/.test(l));

test("stage par ligne : seul l'index change, le fichier reste intact", async () => {
  const { dir } = fresh();
  const work = read(dir, "a.txt").replace("un\n", "UN\n").replace("dix\n", "DIX\n");
  write(dir, { "a.txt": work });
  engine.dropCache(dir);
  let pair = await partial.linePair(dir, "a.txt", "stage");
  await partial.applyLines(dir, "a.txt", "stage", pick(pair, "un", "UN"), pair);
  assert.deepEqual(cached(dir), ["-un", "+UN"]);
  assert.equal(read(dir, "a.txt"), work);
  const [status] = await engine.getStatus(dir);
  assert.deepEqual([status.staged, status.unstaged], [true, true]);
  // Retirer : on revient à l'état du dernier commit pour les lignes choisies.
  pair = await partial.linePair(dir, "a.txt", "unstage");
  await partial.applyLines(dir, "a.txt", "unstage", pick(pair, "un", "UN"), pair);
  assert.deepEqual(cached(dir), []);
  assert.equal(read(dir, "a.txt"), work);
});

test("stage par ligne : le commit contient exactement la sélection", async () => {
  const { dir, ctx } = fresh();
  write(dir, { "a.txt": read(dir, "a.txt").replace("un\n", "UN\n").replace("dix\n", "DIX\n"), "neuf.txt": "p\nq\n" });
  engine.dropCache(dir);
  let pair = await partial.linePair(dir, "a.txt", "stage");
  await partial.applyLines(dir, "a.txt", "stage", pick(pair, "dix", "DIX"), pair);
  pair = await partial.linePair(dir, "neuf.txt", "stage");
  await partial.applyLines(dir, "neuf.txt", "stage", pick(pair, "p"), pair);
  await engine.commitStaged(ctx, "partiel");
  assert.equal(git(dir, "show", "HEAD:neuf.txt"), "p\n");
  assert.match(git(dir, "show", "HEAD:a.txt"), /^un\n[\s\S]*DIX\n$/);
  assert.equal(read(dir, "neuf.txt"), "p\nq\n");
});

test("stage par ligne : refusé si le fichier a changé, s'il est binaire ou pas en UTF-8", async () => {
  const { dir } = fresh();
  write(dir, { "b.txt": "autre\n" });
  engine.dropCache(dir);
  const pair = await partial.linePair(dir, "b.txt", "stage");
  write(dir, { "b.txt": "changé entre-temps\n" });
  await assert.rejects(partial.applyLines(dir, "b.txt", "stage", pick(pair, "autre"), pair), code("FileChanged"));
  assert.deepEqual(cached(dir), []);
  writeFileSync(path.join(dir, "b.txt"), Buffer.from([0x63, 0xe9, 0x0a])); // latin-1
  assert.deepEqual(await partial.linePair(dir, "b.txt", "stage"), { ok: false, reason: "binary" });
  writeFileSync(path.join(dir, "b.txt"), Buffer.from([0, 1, 2]));
  assert.deepEqual(await partial.linePair(dir, "b.txt", "stage"), { ok: false, reason: "binary" });
  rmSync(path.join(dir, "b.txt"));
  assert.deepEqual(await partial.linePair(dir, "b.txt", "stage"), { ok: false, reason: "deleted" });
});

// ─── LFS ──────────────────────────────────────────────────────────────────────

test("LFS : détecté, et un fichier qui serait enregistré tel quel est signalé", async () => {
  assert.deepEqual(lfsPatterns("# c\n*.psd filter=lfs diff=lfs merge=lfs -text\n*.txt text\nbig/** filter=lfs\n"), ["*.psd", "big/**"]);
  assert.ok(matchesPattern("x/y/a.psd", "*.psd"));
  assert.ok(matchesPattern("big/a/b.bin", "big/**"));
  assert.ok(!matchesPattern("autre/a.bin", "big/**"));
  const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 1\n";
  assert.ok(isLfsPointer(Buffer.from(pointer)));
  const { dir } = fresh({ ".gitattributes": "*.psd filter=lfs -text\n" });
  write(dir, { "gros.psd": "contenu réel", "ok.psd": pointer });
  // Comme sur le téléphone : aucun filtre LFS ne transforme le contenu.
  git(dir, "-c", "filter.lfs.clean=cat", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false", "add", "gros.psd", "ok.psd");
  engine.dropCache(dir);
  assert.deepEqual(await engine.lfsStagedAsPlain(dir, ["gros.psd", "ok.psd"]), ["gros.psd"]);
  assert.equal(readFileSync(path.join(dir, "gros.psd"), "utf8"), "contenu réel");
});
