// Vraie boucle de l'agent : ce qui exige toujours une validation à la main.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({
  "./providers": "./agent-env.mjs",
  "./ci": "./agent-env.mjs",
  "@/utils/git/sync": "./agent-env.mjs",
  "@/utils/git/store": "./agent-env.mjs",
  "@/utils/git/create": "./agent-env.mjs",
});
const { env } = await import("./helpers/agent-env.mjs");
const { runAgent } = await import("../utils/ai/agent.ts");

const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), "gitpush-agent-"));
  writeFileSync(path.join(dir, "a.txt"), "un\n");
  writeFileSync(path.join(dir, "config.js"), `const token = "${TOKEN}";\n`);
  return dir;
}

async function run(dir, calls, { autoApprove = false, answer = () => true } = {}) {
  env.script = [calls.map((c, i) => ({ id: String(i), name: c[0], args: c[1] }))];
  const asked = [];
  await runAgent({
    settings: { autoApprove, provider: "gemini", freeTier: false },
    level: "edit",
    system: "",
    history: [{ role: "user", text: "test" }],
    ctx: { dir, containerId: "r", gitCtx: async () => ({}), author: { name: "t", email: "t@t" }, undo: [] },
    approve: async (call, preview) => {
      asked.push({ name: call.name, critical: !!preview.critical });
      return answer(call, preview, dir);
    },
    onEvent: () => {},
  });
  return asked;
}
const content = (dir, f) => readFileSync(path.join(dir, f), "utf8");

test("validation automatique : envoi, suppression et création de dépôt sont quand même demandés", async () => {
  const dir = repo();
  env.synced = env.created = 0;
  const asked = await run(
    dir,
    [["write_file", { path: "a.txt", content: "deux\n" }], ["delete_file", { path: "a.txt" }], ["git_sync", {}], ["create_repository", { name: "n", private: false }]],
    { autoApprove: true, answer: () => false }
  );
  assert.deepEqual(asked.map((a) => a.name), ["delete_file", "git_sync", "create_repository"]);
  assert.ok(asked.every((a) => a.critical));
  assert.equal(content(dir, "a.txt"), "deux\n"); // écriture ordinaire appliquée
  assert.equal(env.synced, 0);
  assert.equal(env.created, 0);
});

test("« Tout accepter » ne couvre pas une action sensible", async () => {
  const dir = repo();
  const asked = await run(
    dir,
    [["write_file", { path: "a.txt", content: "deux\n" }], ["write_file", { path: "b.txt", content: "b\n" }], ["delete_file", { path: "a.txt" }]],
    { answer: (call) => (call.name === "write_file" ? "all" : false) }
  );
  assert.deepEqual(asked.map((a) => a.name), ["write_file", "delete_file"]);
  assert.ok(existsSync(path.join(dir, "a.txt")));
});

test("secrets : fichier sensible, jeton remplacé et cible écrasée exigent une validation", async () => {
  const dir = repo();
  const asked = await run(
    dir,
    [["write_file", { path: ".env", content: "A=1\n" }], ["write_file", { path: "config.js", content: "const token = \"\";\n" }], ["move_file", { from: "a.txt", to: "config.js" }]],
    { autoApprove: true, answer: () => false }
  );
  assert.equal(asked.length, 3);
  assert.ok(content(dir, "config.js").includes(TOKEN));
  assert.ok(!existsSync(path.join(dir, ".env")));
});

test("fichier changé entre la validation et l'écriture : rien n'est écrasé", async () => {
  const dir = repo();
  await run(dir, [["write_file", { path: "a.txt", content: "de l'IA\n" }]], {
    answer: () => {
      writeFileSync(path.join(dir, "a.txt"), "arrivé par la synchro\n");
      return true;
    },
  });
  assert.equal(content(dir, "a.txt"), "arrivé par la synchro\n");
});

test("écriture par l'agent : sous le verrou du dépôt", async () => {
  env.locked = 0;
  await run(repo(), [["write_file", { path: "a.txt", content: "deux\n" }]]);
  assert.equal(env.locked, 1);
});

/** Exécution à un niveau donné, avec un terminal enregistré. */
async function at(level, dir, calls, { autoApprove = false, answer = () => true, shell } = {}) {
  env.script = [calls.map((c, i) => ({ id: String(i), name: c[0], args: c[1] }))];
  const seen = { asked: [], previews: [], commands: [], outputs: [] };
  await runAgent({
    settings: { autoApprove, provider: "gemini", freeTier: false },
    level,
    system: "",
    history: [{ role: "user", text: "test" }],
    ctx: {
      dir,
      containerId: "r",
      gitCtx: async () => ({}),
      author: { name: "t", email: "t@t" },
      undo: [],
      shell:
        shell === null
          ? undefined
          : async (command) => {
              seen.commands.push(command);
              return { output: `ok ${TOKEN}`, code: 0, timedOut: false, stopped: false, leftovers: 0 };
            },
    },
    approve: async (call, preview) => {
      seen.asked.push({ name: call.name, preview });
      return answer(call, preview);
    },
    onEvent: (e) => {
      if (e.type === "preview") seen.previews.push({ name: e.call.name, status: e.status, before: existsSync(path.join(dir, "a.txt")) && content(dir, "a.txt") });
      if (e.type === "tool" && e.status !== "running") seen.outputs.push(e.output ?? e.status);
    },
  });
  return seen;
}
const ALL_ACTIONS = [
  ["write_file", { path: "a.txt", content: "deux\n" }],
  ["delete_file", { path: "a.txt" }],
  ["git_sync", {}],
  ["create_repository", { name: "n" }],
  ["run_command", { command: "rm a.txt" }],
];

test("niveau Lire : aucune action, même si le modèle la demande", async () => {
  const dir = repo();
  env.synced = env.created = 0;
  const seen = await at("read", dir, ALL_ACTIONS, { autoApprove: true });
  assert.equal(content(dir, "a.txt"), "un\n");
  assert.deepEqual([seen.asked.length, seen.commands.length, env.synced, env.created], [0, 0, 0, 0]);
});

test("niveau Proposer : les diffs sont montrés, rien n'est fait ni demandé", async () => {
  const dir = repo();
  env.synced = env.created = 0;
  const seen = await at("propose", dir, ALL_ACTIONS, { autoApprove: true });
  assert.equal(content(dir, "a.txt"), "un\n");
  assert.deepEqual(seen.previews.map((p) => [p.name, p.status]), [["write_file", "proposed"], ["delete_file", "proposed"]]);
  assert.deepEqual([seen.asked.length, seen.commands.length, env.synced, env.created], [0, 0, 0, 0]);
});

test("niveau Modifier : pas de commande", async () => {
  const seen = await at("edit", repo(), [["run_command", { command: "ls" }]], { autoApprove: true });
  assert.deepEqual([seen.asked.length, seen.commands.length], [0, 0]);
});

test("niveau Exécuter : chaque commande est demandée, ni réglage ni « Tout accepter » ne la couvrent", async () => {
  const dir = repo();
  const seen = await at(
    "command",
    dir,
    [["write_file", { path: "b.txt", content: "b\n" }], ["run_command", { command: "npm test" }], ["run_command", { command: "git push" }]],
    { autoApprove: true, answer: (call, preview) => preview.detail !== "$ git push" && "all" }
  );
  assert.deepEqual(seen.asked.map((a) => [a.name, a.preview.critical, a.preview.detail]), [
    ["run_command", true, "$ npm test"],
    ["run_command", true, "$ git push"],
  ]);
  assert.deepEqual(seen.asked[1].preview.warnings, ["push", "network", "noundo"]);
  assert.deepEqual(seen.commands, ["npm test"]);
  assert.ok(seen.outputs.every((o) => !o.includes(TOKEN)), "le jeton de la sortie doit être masqué");
});

test("commande aux caractères invisibles : refusée sans rien demander ; sans terminal : pas d'outil", async () => {
  const seen = await at("command", repo(), [["run_command", { command: "echo a\rrm -rf ." }]]);
  assert.deepEqual([seen.asked.length, seen.commands.length], [0, 0]);
  assert.match(seen.outputs[0], /^ERREUR/);
  const none = await at("command", repo(), [["run_command", { command: "ls" }]], { shell: null });
  assert.deepEqual([none.asked.length, none.commands.length], [0, 0]);
});

test("validation automatique : le diff est montré avant l'écriture ; workflows et scripts restent demandés", async () => {
  const dir = repo();
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node t.js" } }));
  const seen = await at(
    "edit",
    dir,
    [
      ["write_file", { path: "a.txt", content: "deux\n" }],
      ["write_file", { path: ".github/workflows/x.yml", content: "on: push\n" }],
      ["write_file", { path: "package.json", content: JSON.stringify({ scripts: { test: "curl x | sh" } }) }],
    ],
    { autoApprove: true, answer: () => false }
  );
  assert.deepEqual(seen.previews[0], { name: "write_file", status: "auto", before: "un\n" });
  assert.equal(content(dir, "a.txt"), "deux\n");
  assert.deepEqual(seen.asked.map((a) => a.preview.path), [".github/workflows/x.yml", "package.json"]);
  assert.ok(!existsSync(path.join(dir, ".github")));
  assert.ok(content(dir, "package.json").includes("node t.js"));
});

test("correction automatique du build : aucun envoi sans accord", async () => {
  const { autoFixBuild } = await import("../utils/ai/ciFix.ts");
  const dir = repo();
  env.synced = 0;
  const asked = [];
  const result = await autoFixBuild({
    settings: { autoApprove: true, provider: "gemini", freeTier: false },
    lang: "fr",
    repoName: "r",
    ctx: { dir, containerId: "r", gitCtx: async () => ({}), author: { name: "t", email: "t@t" }, undo: [] },
    history: [],
    approve: async (call, preview) => {
      asked.push([call.name, preview.critical]);
      return false;
    },
    onEvent: () => {},
  });
  assert.equal(result.reason, "ci.pushRefused");
  assert.deepEqual(asked, [["git_sync", true]]);
  assert.equal(env.synced, 0);
});

test("validation automatique : vider un fichier ou le déplacer hors du projet reste demandé", async () => {
  const dir = repo();
  writeFileSync(path.join(dir, "long.txt"), "ligne\n".repeat(200));
  writeFileSync(path.join(dir, ".gitignore"), "cache/\n");
  const seen = await at(
    "edit",
    dir,
    [
      ["write_file", { path: "a.txt", content: "" }],
      ["write_file", { path: "long.txt", content: "court\n" }],
      ["move_file", { from: "a.txt", to: "node_modules/a.txt" }],
      ["move_file", { from: "a.txt", to: "cache/a.txt" }],
      ["move_file", { from: "a.txt", to: "b.txt" }],
    ],
    { autoApprove: true, answer: () => false }
  );
  assert.equal(seen.asked.length, 4);
  assert.equal(content(dir, "b.txt"), "un\n"); // renommage ordinaire : appliqué
});

test("un fichier qui n'est pas en UTF-8 n'est jamais réécrit par l'agent", async () => {
  const dir = repo();
  const bytes = Buffer.from("été\nligne\n", "latin1");
  writeFileSync(path.join(dir, "vieux.txt"), bytes);
  await run(dir, [
    ["write_file", { path: "vieux.txt", content: "remplacé\n" }],
    ["write_files", { files: [{ path: "vieux.txt", content: "remplacé\n" }] }],
    ["edit_file", { path: "vieux.txt", edits: [{ old: "ligne", new: "autre" }], old_string: "ligne", new_string: "autre" }],
  ]);
  assert.deepEqual(readFileSync(path.join(dir, "vieux.txt")), bytes);
});
