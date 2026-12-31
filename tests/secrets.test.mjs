// Coffre indisponible : aucun nouveau secret écrit en clair, anciennes valeurs encore lues.
import assert from "node:assert/strict";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({
  "@react-native-async-storage/async-storage": "./async-storage.mjs",
  "expo-secure-store": "./secure-store-broken.mjs",
  "react-native": "./platform-android.mjs",
});
const AsyncStorage = (await import("./helpers/async-storage.mjs")).default;
const secrets = await import("../utils/secrets.ts");

test("coffre en échec : le secret reste en mémoire, jamais en clair sur le téléphone", async () => {
  await AsyncStorage.setItem("@ancien", "valeur-existante");
  assert.equal(await secrets.getSecret("ancien"), "valeur-existante");

  await secrets.setSecret("jeton", "ghp_nouveau");
  assert.equal(await secrets.getSecret("jeton"), "ghp_nouveau");
  assert.equal(await AsyncStorage.getItem("@jeton"), null);
  assert.equal((await secrets.secretsStatus()).degraded, true);

  await secrets.setSecret("ancien", "remplacée");
  assert.equal(await AsyncStorage.getItem("@ancien"), null);
  assert.equal(await secrets.getSecret("ancien"), "remplacée");
});
