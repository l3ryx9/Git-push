// Commande unique de l'agent : vrai shell de la machine de test à la place du module Android.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const { runOnce } = await import("../utils/terminal/once.ts");

/** Même contrat que TerminalRunner.kt (lecture par morceaux, arrêt du groupe de processus). */
function shellDriver() {
  const runs = new Map();
  const log = [];
  return {
    log,
    async start(key, command, cwd) {
      log.push(["start", command]);
      const child = spawn("/bin/sh", ["-c", command], { cwd, detached: true });
      const run = { child, out: "", done: false, code: null };
      child.stdout.on("data", (d) => (run.out += d));
      child.stderr.on("data", (d) => (run.out += d));
      child.on("close", (code) => Object.assign(run, { done: true, code }));
      runs.set(key, run);
    },
    read(key) {
      const run = runs.get(key);
      if (!run) return null;
      const out = run.out;
      run.out = "";
      if (run.done) runs.delete(key);
      return { out, dropped: 0, done: run.done, code: run.done ? run.code : null, cwd: null, leftovers: 0 };
    },
    async write() {
      return false;
    },
    async closeInput(key) {
      runs.get(key)?.child.stdin.end();
    },
    async stop(key) {
      log.push(["stop", key]);
      const run = runs.get(key);
      if (run) process.kill(-run.child.pid, "SIGKILL");
    },
  };
}
const opts = (command, more = {}) => ({ key: "k", command, cwd: process.cwd(), timeoutMs: 10000, pollMs: 10, ...more });

test("sortie et code de retour réels, couleurs retirées", async () => {
  const r = await runOnce(shellDriver(), opts("printf '\\033[31mrouge\\033[0m\\n'; echo err >&2; exit 3"));
  assert.equal(r.code, 3);
  assert.match(r.output, /rouge/);
  assert.match(r.output, /err/);
  assert.ok(!r.output.includes("\u001b"));
});

test("aucune saisie possible : une commande qui lit l'entrée se termine", async () => {
  const r = await runOnce(shellDriver(), opts("cat; echo fini"));
  assert.equal(r.code, 0);
  assert.equal(r.output, "fini\n");
});

test("longue sortie : début et fin gardés", async () => {
  const r = await runOnce(shellDriver(), opts("echo DEBUT; yes abcdefghi | head -n 3000; echo FIN"));
  assert.ok(r.output.startsWith("DEBUT"));
  assert.ok(r.output.endsWith("FIN\n"));
  assert.match(r.output, /caractères coupés/);
  assert.ok(r.output.length < 8200);
});

test("délai dépassé : arrêtée", async () => {
  const driver = shellDriver();
  const r = await runOnce(driver, opts("sleep 20", { timeoutMs: 100 }));
  assert.equal(r.timedOut, true);
  assert.equal(r.code, null);
  assert.ok(driver.log.some(([what]) => what === "stop"));
});

test("arrêt demandé par l'utilisateur, avant ou pendant", async () => {
  const driver = shellDriver();
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 80);
  const r = await runOnce(driver, opts("sleep 20", { signal: abort.signal }));
  assert.equal(r.stopped, true);
  assert.equal(r.code, null);
  const second = shellDriver();
  assert.equal((await runOnce(second, opts("echo jamais", { signal: abort.signal }))).stopped, true);
  assert.deepEqual(second.log, []);
});
