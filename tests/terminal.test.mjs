// Terminal : logique pure et sessions (le moteur natif est vérifié par tests/native).
import assert from "node:assert/strict";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources();
const P = await import("../utils/terminal/pure.ts");
const { createTerminal, MAX_SESSIONS } = await import("../utils/terminal/sessions.ts");
const { isTerminalBusy, markTerminalBusy } = await import("../utils/terminal/busy.ts");

test("couleurs ANSI : rendues, séquences inconnues retirées, barre de progression", () => {
  const lines = P.ansiLines("\x1b[1;32mok\x1b[0m suite\r\n\x1b]0;titre\x07\x1b[2K10%\r50%\r100%\n\x1b[38;5;200mrose\x1b[91mvif");
  assert.deepEqual(lines[0], [{ text: "ok", color: 2, bold: true }, { text: " suite" }]);
  assert.deepEqual(lines[1], [{ text: "100%" }]);
  assert.deepEqual(lines[2], [{ text: "rose" }, { text: "vif", color: 9 }]);
  assert.equal(P.plainText("a\x1b[31mb\x07\n"), "ab");
});

test("sortie bornée : la fin est gardée, coupée à une ligne entière", () => {
  const r = P.appendOutput("aaa\nbbb\n", "ccc\n", 9);
  assert.deepEqual(r, { text: "bbb\nccc\n", cut: true });
});

test("garde-fous : suppressions, .git, scripts et sorties du dépôt sont signalés", () => {
  const repo = "/data/user/0/app/files/repos/x";
  const risk = (cmd, cwd = repo) => P.riskOf(cmd, repo, cwd);
  for (const cmd of ["rm a.txt", "cd a && rm -rf .", "find . -name x -delete", "ls | xargs rm", "/system/bin/rm a", "echo x;rmdir d"]) {
    assert.ok(risk(cmd).includes("delete"), cmd);
  }
  assert.ok(risk("cat .git/config").includes("gitdir"));
  assert.ok(risk("sh build.sh").includes("script"));
  assert.ok(risk("cat install | sh").includes("script"));
  assert.ok(risk(". ./env").includes("script"));
  for (const cmd of ["cat /data/user/0/app/files/secret", "ls ~", "cat ../../prefs.xml", "cp a $HOME/b"]) {
    assert.ok(risk(cmd).includes("outside"), cmd);
  }
  for (const cmd of ["ls -la", "cat .gitignore", "grep -r term src", "echo format", "ls /system/bin", "cat ../README.md"]) {
    assert.deepEqual(risk(cmd, `${repo}/src`), [], cmd);
  }
});

test("garde-fous : installations et commandes git destructrices", () => {
  const repo = "/data/user/0/app/files/repos/x";
  const risk = (cmd) => P.riskOf(cmd, repo, repo);
  for (const cmd of ["npm install", "npm i lodash", "cd web && npm ci", "npm --prefix web install", "npx vite", "pip install requests", "pip3 install -r r.txt", "python3 -m pip install x", "yarn add react"]) {
    assert.ok(risk(cmd).includes("install"), cmd);
  }
  for (const cmd of ["git reset --hard HEAD~1", "git clean -fd", "git checkout -- .", "git checkout .", "git restore a.txt", "git push --force", "git push -f origin main", "git branch -D essai", "git stash drop", "git rebase main", "git commit --amend -m x", "git -C sub reset --hard"]) {
    assert.ok(risk(cmd).includes("history"), cmd);
  }
  for (const cmd of ["npm test", "npm run build", "pip list", "git status", "git log --oneline", "git checkout main", "git checkout -b essai", "git commit -m 'fix'", "git push", "git add -A && git diff --cached", "git branch -d fini"]) {
    assert.deepEqual(risk(cmd), [], cmd);
  }
});

test("dossiers générés : ajoutés une seule fois à .git/info/exclude", async () => {
  const { mergeExclude } = await import("../utils/terminal/exclude.ts");
  const first = mergeExclude("# à moi\nsecret.txt");
  assert.match(first, /^# à moi\nsecret\.txt\n/);
  assert.match(first, /\nnode_modules\/\n/);
  assert.equal(mergeExclude(first), null);
});

test("complétion : commande, chemin, dossier, noms avec espaces", () => {
  let c = P.completionTarget("gr");
  assert.equal(c.command, true);
  assert.equal(P.complete(c, ["grep", "gzip", "ls"]).value, "grep ");
  c = P.completionTarget("cat src/Ma");
  assert.deepEqual([c.command, c.folder, c.prefix], [false, "src/", "Ma"]);
  assert.equal(P.completionDir(c, "/r"), "/r/src");
  assert.deepEqual(P.complete(c, ["Main.kt", "Makefile", ".Ma"]), { value: "cat src/Ma", choices: ["Main.kt", "Makefile"] });
  assert.equal(P.complete(P.completionTarget("cd mon"), ["mon dossier/"]).value, "cd mon\\ dossier/");
  assert.equal(P.complete(P.completionTarget("ls a; ec"), ["echo"]).value, "ls a; echo ");
});

function fixture() {
  const calls = [];
  const queue = new Map();
  const saved = new Map();
  let gate = Promise.resolve();
  const hooks = {};
  const driver = {
    start: async (key, command, cwd) => {
      calls.push(["start", command, cwd]);
      await hooks.start?.(key);
    },
    read: (key) => queue.get(key)?.shift() ?? { out: "", dropped: 0, done: false, code: null, cwd: null, leftovers: 0 },
    write: async (key, text) => (calls.push(["write", text]), true),
    closeInput: async () => void calls.push(["eof"]),
    stop: async (key) => void calls.push(["stop"]),
  };
  const storage = {
    getItem: async (k) => saved.get(k) ?? null,
    setItem: async (k, v) => void saved.set(k, v),
    removeItem: async (k) => void saved.delete(k),
  };
  const terminal = createTerminal({
    driver,
    storage,
    gate: (repo, fn) => gate.then(fn),
    isDir: async (p) => p.startsWith("/repo"),
  });
  const notes = { waiting: "ATTENTE", code: (c) => `CODE ${c}`, stopped: "ARRETE", leftovers: (n) => `RESTE ${n}`, lost: (n) => `PERDU ${n}`, noDir: "PAS DE DOSSIER", tooMany: "TROP", failed: (m) => `ECHEC ${m}` };
  const done = (patch = {}) => ({ out: "", dropped: 0, done: true, code: 0, cwd: "/repo", leftovers: 0, ...patch });
  return { terminal, calls, hooks, queue, saved, notes, done, hold: () => { let free; gate = new Promise((r) => (free = r)); return free; } };
}
const REPO = { id: "r1", name: "demo", dir: "/repo" };

test("session : commande, sortie, code, dossier suivant, dépôt occupé pendant l'exécution", async () => {
  const f = fixture();
  await f.terminal.open(REPO, f.notes);
  const [s] = f.terminal.list("r1");
  await f.terminal.run(s.id, "cd src");
  assert.equal(isTerminalBusy("r1"), true);
  await f.terminal.run(s.id, "ignorée");
  f.queue.set(s.id, [f.done({ out: "salut\n", code: 2, cwd: "/repo/src" })]);
  f.terminal.poll();
  assert.equal(isTerminalBusy("r1"), false);
  assert.equal(s.running, false);
  assert.equal(s.cwd, "/repo/src");
  assert.match(P.plainText(s.output), /^demo \$ cd src\nsalut\nCODE 2$/);
  assert.deepEqual(f.calls, [["start", "cd src", "/repo"]]);
});

test("session : la commande attend la synchro en cours, et peut être annulée pendant l'attente", async () => {
  const f = fixture();
  await f.terminal.open(REPO, f.notes);
  const [s] = f.terminal.list("r1");
  const free = f.hold();
  const running = f.terminal.run(s.id, "ls");
  assert.equal(isTerminalBusy("r1"), false);
  await f.terminal.stop(s.id);
  free();
  await running;
  assert.deepEqual(f.calls, []);
  assert.equal(s.running, false);
  assert.match(s.output, /ARRETE/);
});

test("session : saisie, fin de saisie, arrêt, fermeture et limite", async () => {
  const f = fixture();
  await f.terminal.open(REPO, f.notes);
  const [s] = f.terminal.list("r1");
  await f.terminal.run(s.id, "cat");
  await f.terminal.send(s.id, "bonjour");
  await f.terminal.endInput(s.id);
  await f.terminal.stop(s.id);
  f.queue.set(s.id, [f.done({ code: 143 })]);
  f.terminal.poll();
  assert.deepEqual(f.calls.map((c) => c[0]), ["start", "write", "eof", "stop"]);
  assert.match(s.output, /bonjour\nARRETE/);
  assert.doesNotMatch(s.output, /CODE 143/);
  for (let i = 1; i < MAX_SESSIONS; i++) assert.ok(f.terminal.add(REPO, f.notes));
  assert.equal(f.terminal.add(REPO, f.notes), null);
  await f.terminal.closeRepo("r1");
  assert.deepEqual(f.terminal.list("r1"), []);
  assert.equal(f.saved.size, 0);
});

test("historique : gardé d'un lancement à l'autre, sans les jetons tapés", async () => {
  const f = fixture();
  await f.terminal.open(REPO, f.notes);
  const [s] = f.terminal.list("r1");
  for (const cmd of ["echo ghp_abcdefghijklmnopqrstuvwxyz0123456789", "wget https://moi:motdepasse@exemple.test/x", "ls"]) {
    await f.terminal.run(s.id, cmd);
    f.queue.set(s.id, [f.done()]);
    f.terminal.poll();
  }
  const stored = f.saved.get("@terminal_r1");
  assert.doesNotMatch(stored, /ghp_abc|motdepasse/);
  assert.deepEqual(f.terminal.history("r1").at(-1), "ls");
});

test("session : dossier disparu signalé, et fermeture pendant le démarrage sans processus oublié", async () => {
  const f = fixture();
  await f.terminal.open(REPO, f.notes);
  const [s] = f.terminal.list("r1");
  s.cwd = "/repo/efface";
  f.hooks.start = () => {
    throw new Error("Call to function 'terminalStart' has been rejected. Caused by: TERM_NO_DIR");
  };
  await f.terminal.run(s.id, "ls");
  assert.equal(s.cwd, "/repo");
  assert.match(s.output, /PAS DE DOSSIER/);
  assert.equal(isTerminalBusy("r1"), false);

  f.hooks.start = () => f.terminal.close(s.id);
  await f.terminal.run(s.id, "sleep 9");
  assert.equal(f.calls.at(-1)[0], "stop");
  assert.equal(isTerminalBusy("r1"), false);
});

test("dépôt occupé : la libération ne compte qu'une fois", () => {
  const a = markTerminalBusy("z");
  const b = markTerminalBusy("z");
  a();
  a();
  assert.equal(isTerminalBusy("z"), true);
  b();
  assert.equal(isTerminalBusy("z"), false);
});
