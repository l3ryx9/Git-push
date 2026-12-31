// Supprimer une branche du serveur ne doit viser que celle-là (vrai serveur Git).
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { git, startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const server = await startGitServer();
after(() => server.close());

test("branche distante sans copie locale, ou dont la copie locale suit une autre branche", async () => {
  const { dir, bare } = server.create({ "a.txt": "un\n" });
  const ctx = { dir, creds: null, author: { name: "t", email: "t@t" }, remote: "origin" };
  for (const b of ["seule", "piege", "precieuse"]) git(bare, "branch", b, "main");
  await engine.fetchRemote(ctx);
  // « piege » locale suit « precieuse » : supprimer origin/piege ne doit pas toucher « precieuse ».
  git(dir, "branch", "piege", "main");
  git(dir, "config", "branch.piege.remote", "origin");
  git(dir, "config", "branch.piege.merge", "refs/heads/precieuse");

  await engine.pushRemote(ctx, "seule", { remote: "origin", delete: true });
  await engine.pushRemote(ctx, "piege", { remote: "origin", delete: true });

  const left = git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n").sort();
  assert.deepEqual(left, ["main", "precieuse"]);
  assert.equal(git(dir, "branch", "--list", "piege").trim(), "piege", "la branche locale reste");
});
