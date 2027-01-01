// Lancement d'un workflow : réglages lus dans le fichier et valeurs envoyées.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { dispatchInputs, dispatchPayload } from "../utils/workflowDispatch.ts";

const workflow = (name) => fs.readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");

test("les trois workflows du projet sont lançables, avec leurs réglages", () => {
  const build = dispatchInputs(workflow("build-apk.yml"));
  assert.deepEqual(build.map((i) => i.name), ["build_type", "abi", "minify", "publish", "runtimes", "random_signature"]);
  assert.deepEqual(build[0], { name: "build_type", type: "choice", description: "Type de build", required: false, default: "release", options: ["release", "debug"] });
  assert.equal(build.find((i) => i.name === "runtimes").default, "true");

  const release = dispatchInputs(workflow("release.yml"));
  assert.equal(release.find((i) => i.name === "tag").required, true);
  assert.deepEqual(dispatchInputs(workflow("lockfile.yml")), []);
});

test("déclencheur écrit seul, en liste ou absent", () => {
  assert.deepEqual(dispatchInputs("on: workflow_dispatch\n"), []);
  assert.deepEqual(dispatchInputs("on: [push, workflow_dispatch]\n"), []);
  assert.equal(dispatchInputs("on: push\n"), null);
  assert.equal(dispatchInputs("on:\n  push:\n"), null);
  assert.equal(dispatchInputs("name: rien\n"), null);
  assert.equal(dispatchInputs("on: [\n"), null);
  assert.equal(dispatchInputs(""), null);
});

test("sans valeur par défaut : « non » et le premier choix, comme sur GitHub", () => {
  const defs = dispatchInputs(`
on:
  workflow_dispatch:
    inputs:
      ok: { type: boolean }
      cible: { type: choice, options: [a, b] }
      texte:
`);
  assert.deepEqual(defs.map((d) => [d.type, d.default]), [["boolean", "false"], ["choice", "a"], ["string", ""]]);
});

test("valeurs envoyées : champs vides omis, champ obligatoire signalé", () => {
  const defs = dispatchInputs(workflow("release.yml"));
  assert.equal(dispatchPayload(defs, {}).missing, "tag");
  assert.equal(dispatchPayload(defs, { tag: "   " }).missing, "tag");
  const sent = dispatchPayload(defs, { tag: " v2.2.0 ", random_signature: "true" });
  assert.equal(sent.missing, undefined);
  assert.deepEqual(sent.inputs, { tag: "v2.2.0", prerelease: "false", random_signature: "true" });
});
