// Liste des dépôts : une lecture ratée ne doit jamais l'effacer.
import assert from "node:assert/strict";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({
  "@react-native-async-storage/async-storage": "./async-storage.mjs",
  "@/utils/secrets": "./secrets.mjs",
  "@/utils/accounts": "./accounts.mjs",
});
const storage = await import("./helpers/async-storage.mjs");
const KEY = "@gitcrush_containers_v1";
const repo = (id) => ({ id, name: id, url: "", folder: id, createdAt: 1, auth: "none", author: { name: "t", email: "t@t" }, remote: "origin", sync: {} });
/** Un nouveau « démarrage de l'app » : la mémoire du module repart de zéro. */
const start = (n) => import(`../utils/git/store.ts?demarrage=${n}`);

test("lecture impossible : erreur, rien d'écrit, liste intacte ensuite", async () => {
  storage.data.clear();
  storage.data.set(KEY, JSON.stringify([repo("un"), repo("deux")]));
  const store = await start(1);
  storage.failing.read = true;
  await assert.rejects(store.loadContainers());
  await assert.rejects(store.addContainer(repo("trois")));
  storage.failing.read = false;
  assert.equal(JSON.parse(storage.data.get(KEY)).length, 2);
  await store.addContainer(repo("trois"));
  assert.deepEqual(JSON.parse(storage.data.get(KEY)).map((c) => c.id), ["un", "deux", "trois"]);
});

test("liste abîmée : le contenu brut est mis de côté avant de repartir", async () => {
  storage.data.clear();
  storage.data.set(KEY, "[{\"id\":\"un\"");
  const store = await start(2);
  assert.deepEqual(await store.loadContainers(), []);
  await store.addContainer(repo("neuf"));
  assert.equal(storage.data.get(`${KEY}_corrupt`), "[{\"id\":\"un\"");
});
