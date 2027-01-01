// Gestionnaire de fichiers : emplacements, listes et contenu virtuel des archives.
import assert from "node:assert/strict";
import test from "node:test";

import {
  archiveStem,
  breadcrumb,
  conflictsWith,
  formatSize,
  freeName,
  isArchiveName,
  joinPath,
  listArchive,
  reposTouched,
  singleFolder,
  sortEntries,
  upFrom,
} from "../utils/fm/model.ts";

const places = {
  reposPath: "/data/app/files/repos",
  storage: [{ path: "/storage/emulated/0", kind: "internal" }, { path: "/storage/AB12", kind: "sd" }],
  repos: [{ id: "b", folder: "site", name: "Mon site" }, { id: "a", folder: "app", name: "App" }],
};
const labels = { repos: "Dépôts", internal: "Stockage interne", sd: "Carte SD" };
const dir = (path) => ({ kind: "dir", path });
const entry = (name, isDir = false, size = 0, mtime = 0) => ({ name, dir: isDir, link: false, size, mtime });
const item = (path, isDir = false, size = 1) => ({ path, dir: isDir, size, encrypted: false });

test("remonter s'arrête à la racine du stockage et à la liste des dépôts", () => {
  assert.deepEqual(upFrom(dir("/storage/emulated/0/Download"), places), dir("/storage/emulated/0"));
  assert.equal(upFrom(dir("/storage/emulated/0"), places), null);
  assert.deepEqual(upFrom(dir("/data/app/files/repos/site"), places), { kind: "repos" });
  assert.equal(upFrom({ kind: "repos" }, places), null);
  const inside = { kind: "archive", file: "/storage/emulated/0/Download/p.zip", inner: "a/b" };
  assert.deepEqual(upFrom(inside, places), { ...inside, inner: "a" });
  assert.deepEqual(upFrom({ ...inside, inner: "" }, places), dir("/storage/emulated/0/Download"));
});

test("fil d'Ariane lisible, dépôts compris", () => {
  assert.equal(breadcrumb(dir("/storage/emulated/0/Download"), places, labels), "Stockage interne › Download");
  assert.equal(breadcrumb(dir("/storage/AB12"), places, labels), "Carte SD");
  assert.equal(breadcrumb(dir("/data/app/files/repos/site/src"), places, labels), "Dépôts › Mon site › src");
  assert.equal(
    breadcrumb({ kind: "archive", file: "/storage/emulated/0/p.tar.gz", inner: "x" }, places, labels),
    "Stockage interne › p.tar.gz › x"
  );
});

test("dépôts touchés par une opération : ordre stable, sans doublon", () => {
  assert.deepEqual(
    reposTouched(["/data/app/files/repos/site/a", "/storage/emulated/0/x", "/data/app/files/repos/app", "/data/app/files/repos/site"], places),
    ["a", "b"]
  );
});

test("tri : dossiers d'abord, ordre naturel, fichiers cachés sur demande", () => {
  const list = [entry("f10.txt", false, 5), entry("f2.txt", false, 50), entry(".env"), entry("zeta", true)];
  assert.deepEqual(sortEntries(list, "name", false).map((e) => e.name), ["zeta", "f2.txt", "f10.txt"]);
  assert.deepEqual(sortEntries(list, "size", true).map((e) => e.name), ["zeta", "f2.txt", "f10.txt", ".env"]);
});

test("contenu d'une archive, dossiers implicites compris", () => {
  const items = [item("projet/src/a.ts"), item("projet/README.md", false, 7), item("projet", true)];
  assert.deepEqual(listArchive(items, "").map((e) => [e.name, e.dir]), [["projet", true]]);
  assert.deepEqual(listArchive(items, "projet").map((e) => [e.name, e.dir, e.size]), [["src", true, 0], ["README.md", false, 7]]);
  assert.equal(singleFolder(items, ""), "projet");
  assert.equal(singleFolder(items, "projet"), null);
  assert.equal(singleFolder([...items, item("__MACOSX/x")], ""), "projet");
});

test("noms : archives reconnues, dossier d'extraction, noms libres et conflits", () => {
  for (const name of ["a.zip", "a.RAR", "a.tar", "a.tar.gz", "a.tgz", "a.7z", "a.apk", "log.gz"]) assert.ok(isArchiveName(name), name);
  for (const name of ["a.txt", "zip", "a.zip.bak"]) assert.ok(!isArchiveName(name), name);
  assert.equal(archiveStem("projet.tar.gz"), "projet");
  assert.equal(archiveStem("film.part01.rar"), "film");
  assert.equal(archiveStem(".zip"), ".zip");
  assert.equal(freeName("projet", ["Projet", "projet (1)"]), "projet (2)");
  assert.deepEqual(conflictsWith(["a", "b"], [entry("b", true)]), ["b"]);
  assert.equal(joinPath("/a/b/", "c"), "/a/b/c");
  assert.equal(formatSize(512, ["o", "Ko"]), "512 o");
  assert.equal(formatSize(5 * 1024, ["o", "Ko"]), "5.0 Ko");
});
