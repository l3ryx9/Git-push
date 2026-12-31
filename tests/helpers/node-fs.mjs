// Équivalent Node de utils/git/fs.ts (même notification des écritures), avec une
// « coupure » simulée : après N écritures, tout échoue, comme si l'app était tuée.
import { Buffer } from "node:buffer";
import nodefs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

let hook = null;
let budget = Infinity;
export const writes = { count: 0 };

export function killAfter(n) {
  budget = n;
  writes.count = 0;
}
export function revive() {
  budget = Infinity;
}

function spend() {
  if (budget <= 0) throw Object.assign(new Error("application tuée"), { code: "KILLED" });
  budget--;
  writes.count++;
}

export const onRepoWrite = (fn) => {
  hook = fn;
};
const touched = (p) => {
  if (hook && typeof p === "string") hook(p);
};

const promises = { ...nodefs.promises };
for (const name of ["writeFile", "mkdir", "rmdir", "rm", "unlink", "symlink"]) {
  const orig = promises[name];
  promises[name] = async (...args) => {
    spend();
    const r = await orig(...args);
    touched(name === "symlink" ? args[1] : args[0]);
    return r;
  };
}
export const fs = { promises };

export const ROOT_PATH = "/";
// Les dépôts de test sont créés dans le dossier temporaire du système.
export const REPOS_PATH = tmpdir();
export const toUri = (p) => `file://${p}`;

export async function pathInfo(abs) {
  try {
    const s = await nodefs.promises.stat(abs);
    return { exists: true, isDirectory: s.isDirectory(), size: s.size };
  } catch {
    return { exists: false, isDirectory: false, size: 0 };
  }
}
export const pathExists = async (abs) => (await pathInfo(abs)).exists;
export async function readBytes(abs) {
  try {
    return new Uint8Array(await nodefs.promises.readFile(abs));
  } catch {
    return null;
  }
}
export async function writeBytesDeep(abs, data) {
  spend();
  await nodefs.promises.mkdir(path.dirname(abs), { recursive: true });
  await nodefs.promises.writeFile(abs, data);
  touched(abs);
}
export const writeTextDeep = (abs, text) => writeBytesDeep(abs, Buffer.from(text, "utf8"));
export async function removePath(abs) {
  spend();
  await nodefs.promises.rm(abs, { recursive: true, force: true });
  touched(abs);
}
export async function movePath(from, to) {
  spend();
  await nodefs.promises.mkdir(path.dirname(to), { recursive: true });
  await nodefs.promises.rename(from, to);
  touched(from);
  touched(to);
}
export async function listEntries(absDir) {
  const list = await nodefs.promises.readdir(absDir, { withFileTypes: true });
  return Promise.all(
    list.map(async (e) => {
      const p = path.join(absDir, e.name);
      const s = await nodefs.promises.stat(p);
      return { name: e.name, path: p, isDir: e.isDirectory(), size: s.size, mtime: s.mtimeMs };
    })
  );
}
export const mapLimit = async (items, _limit, fn) => Promise.all(items.map(fn));
export const decodeUtf8 = (b) => Buffer.from(b).toString("utf8");
export const encodeUtf8 = (t) => new Uint8Array(Buffer.from(t, "utf8"));
