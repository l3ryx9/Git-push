// Dépôt piégé : des arbres Git fabriqués à la main (« .. », « .git », barres obliques) ne doivent
// rien écrire hors du dossier de travail ni dans .git, quelle que soit l'opération de l'app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { context, git, startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const stash = await import("../utils/git/stash.ts");
const history = await import("../utils/git/history.ts");
const server = await startGitServer();
after(() => server.close());

const raw = (dir, args, input) => execFileSync("git", ["-C", dir, ...args], { input, encoding: "utf8" }).trim();
const blob = (dir, text) => raw(dir, ["hash-object", "-w", "--stdin"], text);
/** Arbre écrit octet par octet : git refuserait ces noms par la voie normale. */
const tree = (dir, entries) =>
  raw(
    dir,
    ["hash-object", "-t", "tree", "-w", "--stdin", "--literally"],
    Buffer.concat(entries.map(([mode, name, oid]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, "hex")])))
  );

const TRAPS = {
  "dossier « .. »": (d, f) => [["40000", "..", tree(d, [["100644", "evade.txt", f]])]],
  "fichier « ../evade.txt »": (d, f) => [["100644", "../evade.txt", f]],
  "dossier « .git »": (d, f) => [["40000", ".git", tree(d, [["100755", "evade.txt", f]])]],
  "dossier « .GIT »": (d, f) => [["40000", ".GIT", tree(d, [["100644", "evade.txt", f]])]],
  "alias « git~1 »": (d, f) => [["40000", "git~1", tree(d, [["100644", "evade.txt", f]])]],
  "« .. » imbriqué": (d, f) => [["40000", "a", tree(d, [["40000", "..", tree(d, [["40000", "..", tree(d, [["100644", "evade.txt", f]])]])]])]],
};

const escaped = (root) => readdirSync(root, { recursive: true }).filter((p) => /(^|\/)evade\.txt$/.test(String(p)));

/** Dépôt sain, plus une branche dont le commit contient l'arbre piégé. */
function trapped(build) {
  const repo = server.create({ "a.txt": "a\n" });
  const d = repo.dir;
  const base = git(d, "rev-parse", "HEAD").trim();
  const file = blob(d, "PIRATE\n");
  const a = blob(d, "a\n");
  const bad = tree(d, [...build(d, file), ["100644", "a.txt", a]].sort((x, y) => (x[1] < y[1] ? -1 : 1)));
  const evil = raw(d, ["-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", bad, "-p", base, "-m", "piege"]);
  git(d, "update-ref", "refs/heads/piege", evil);
  git(d, "push", "-q", repo.bare, "piege");
  return { ...repo, evil, base };
}

for (const [name, build] of Object.entries(TRAPS)) {
  test(`${name} : clone, changement de branche, fusion, cherry-pick et rebasage refusés`, async () => {
    const repo = trapped(build);
    const url = git(repo.dir, "remote", "get-url", "origin").trim();
    const attempts = {
      clone: async (dir) => engine.cloneRepo(context(dir), url, { ref: "piege" }),
      branche: async () => engine.checkoutBranch(repo.dir, "piege"),
      fusion: async () => engine.mergeInto(context(repo.dir), "refs/heads/piege", "piege"),
      cherry: async () => history.cherryPick(context(repo.dir), repo.evil),
      rebase: async () => history.rebaseOnto(context(repo.dir), repo.evil),
    };
    for (const [label, run] of Object.entries(attempts)) {
      const box = mkdtempSync(path.join(tmpdir(), "gitpush-piege-"));
      const target = path.join(box, "sous", "clone");
      await assert.rejects(run(target), undefined, `${label} devait échouer`);
      engine.dropCache(repo.dir);
      assert.deepEqual(escaped(box), [], `${label} a écrit dans le clone ou à côté`);
    }
    assert.deepEqual(escaped(server.root), [], "un fichier piégé a été écrit");
    assert.equal(git(repo.dir, "rev-parse", "HEAD").trim(), repo.base, "la branche n'a pas bougé");
    assert.equal(git(repo.dir, "status", "--porcelain"), "", "la copie de travail reste propre");
  });
}

test("stash piégé (fabriqué à la main) : la reprise n'écrit rien", async () => {
  for (const build of Object.values(TRAPS)) {
    const repo = server.create({ "a.txt": "a\n" });
    const d = repo.dir;
    const base = git(d, "rev-parse", "HEAD").trim();
    const file = blob(d, "PIRATE\n");
    const bad = tree(d, [...build(d, file), ["100644", "a.txt", blob(d, "a\n")]].sort((x, y) => (x[1] < y[1] ? -1 : 1)));
    const who = ["-c", "user.name=t", "-c", "user.email=t@t", "commit-tree"];
    const index = raw(d, [...who, raw(d, ["rev-parse", "HEAD^{tree}"]), "-p", base, "-m", "index"]);
    const commit = raw(d, [...who, bad, "-p", base, "-p", index, "-m", "On main: piege"]);
    git(d, "update-ref", "--create-reflog", "-m", "On main: piege", "refs/stash", commit);
    await assert.rejects(stash.applyStash(context(d), 0));
    assert.deepEqual(escaped(d), []);
    assert.equal(existsSync(path.join(d, "..", "evade.txt")), false);
    assert.equal(readFileSync(path.join(d, "a.txt"), "utf8"), "a\n");
  }
});
