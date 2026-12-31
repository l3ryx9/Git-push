// Clonage : l'écran doit rester utilisable et Git ne doit pas parcourir les dossiers à chaque accès.
import assert from "node:assert/strict";
import * as disk from "node:fs";
import test, { after } from "node:test";

import { startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const engine = await import("../utils/git/engine.ts");
const server = await startGitServer();
after(() => server.close());

test("clonage : la main est rendue pendant la lecture du paquet reçu", async () => {
  const files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f${i}.txt`, `${i}\n`.repeat(40)]));
  const { dir } = server.create(files);
  const url = (await import("node:child_process")).execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const copy = `${dir}-clone`;
  disk.mkdirSync(copy);
  const now = Date.now;
  let clock = now();
  let yields = 0;
  Date.now = () => (clock += 60); // chaque message de progression « dure » 60 ms
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms === 0) yields++;
    return realTimeout(fn, ms, ...rest);
  };
  try {
    await engine.cloneRepo({ dir: copy, creds: null, author: { name: "t", email: "t@t" }, remote: "origin", onProgress: () => {} }, url, {});
  } finally {
    Date.now = now;
    globalThis.setTimeout = realTimeout;
  }
  assert.ok(yields > 20, `la main n'a été rendue que ${yields} fois`);
  assert.equal(disk.readFileSync(`${copy}/f7.txt`, "utf8"), "7\n".repeat(40));
});
