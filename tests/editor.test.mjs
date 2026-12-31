import assert from "node:assert/strict";
import test from "node:test";

import { changedSinceLoad } from "../utils/editorPure.ts";

test("éditeur : avertit seulement si le fichier a réellement changé entre-temps", () => {
  assert.equal(changedSinceLoad("a", "a", "b"), false);
  assert.equal(changedSinceLoad("serveur", "a", "b"), true);
  assert.equal(changedSinceLoad("b", "a", "b"), false); // déjà identique
  assert.equal(changedSinceLoad(null, "a", "b"), true); // supprimé entre-temps
  assert.equal(changedSinceLoad(null, null, "b"), false); // nouveau fichier
  assert.equal(changedSinceLoad("x", null, "b"), true); // créé entre-temps
});
