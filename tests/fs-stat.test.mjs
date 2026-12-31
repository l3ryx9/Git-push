// L'adaptateur de fichiers utilise le module natif, qui ne calcule pas la taille des dossiers.
import assert from "node:assert/strict";
import * as disk from "node:fs";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({ "expo-file-system/legacy": "./expo-fs.mjs" });
const { Native } = await import("./helpers/native.mjs");
const asked = [];
Native.statPath = async (p) => {
  asked.push(p);
  if (!disk.existsSync(p)) return null;
  const s = disk.statSync(p);
  return { isDirectory: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, modificationTime: s.mtimeMs / 1000 };
};
const app = await import("../utils/git/fs.ts");

test("stat passe par le module natif, fichiers, dossiers et absents", async () => {
  const dir = `${app.ROOT_PATH}/essai`;
  disk.mkdirSync(dir, { recursive: true });
  disk.writeFileSync(`${dir}/a.txt`, "abc");
  const file = await app.fs.promises.stat(`${dir}/a.txt`);
  assert.equal(file.size, 3);
  assert.ok(file.isFile());
  assert.ok((await app.fs.promises.lstat(dir)).isDirectory());
  await assert.rejects(app.fs.promises.stat(`${dir}/absent`), { code: "ENOENT" });
  assert.deepEqual(await app.fs.promises.readdir(dir), ["a.txt"]);
  assert.ok(asked.includes(`${dir}/a.txt`));
});
