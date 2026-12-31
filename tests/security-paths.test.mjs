// Un dépôt piégé ne doit ni lire, ni écrire, ni supprimer hors de son dossier : vrais liens
// symboliques (ceux que crée le git du terminal) face au VRAI adaptateur de fichiers de l'app.
import assert from "node:assert/strict";
import * as disk from "node:fs";
import path from "node:path";
import test from "node:test";

import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({ "expo-file-system/legacy": "./expo-fs.mjs" });

// Le module natif : mêmes comportements que File.canonicalPath, Os.readlink et removeTree.
const { Native } = await import("./helpers/native.mjs");
const canonical = (p) => {
  try {
    return disk.realpathSync(p);
  } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(canonical(parent), path.basename(p));
  }
};
Object.assign(Native, {
  realPath: canonical,
  linkTarget(p) {
    try {
      return disk.lstatSync(p).isSymbolicLink() ? disk.readlinkSync(p) : null;
    } catch {
      return null;
    }
  },
  removeTree: async (p) => disk.rmSync(p, { recursive: true, force: true }),
});

const app = await import("../utils/git/fs.ts");
const git = await import("isomorphic-git");
const { fs } = app;

const base = app.ROOT_PATH;
const repo = `${app.REPOS_PATH}/piege`;
const outside = `${base}/prive`;
disk.mkdirSync(`${outside}/dossier`, { recursive: true });
disk.writeFileSync(`${outside}/secret.txt`, "SECRET-HORS-DEPOT");
disk.writeFileSync(`${outside}/dossier/autre.txt`, "AUTRE-SECRET");
disk.mkdirSync(repo, { recursive: true });
await git.init({ fs, dir: repo, defaultBranch: "main" });
disk.writeFileSync(`${repo}/normal.txt`, "normal\n");
const link = (name, to) => disk.symlinkSync(to, `${repo}/${name}`);
link("fuite.txt", "../../prive/secret.txt");
link("absolu.txt", `${outside}/secret.txt`);
link("dossier", "../../prive/dossier");
link("pendant.txt", "../../prive/cree-par-l-app.txt");
link("chaine.txt", "fuite.txt");
link("config.txt", ".git/config");
link("interne.txt", "normal.txt");

const text = (b) => Buffer.from(b ?? "").toString("utf8");
const refused = (p) => assert.rejects(p, (e) => e.code === "EACCES");
const untouched = () => {
  assert.equal(disk.readFileSync(`${outside}/secret.txt`, "utf8"), "SECRET-HORS-DEPOT");
  assert.deepEqual(disk.readdirSync(outside).sort(), ["dossier", "secret.txt"]);
  assert.deepEqual(disk.readdirSync(`${outside}/dossier`), ["autre.txt"]);
};

test("lecture : un lien sortant ne donne que sa cible, jamais le contenu visé", async () => {
  for (const name of ["fuite.txt", "absolu.txt", "chaine.txt", "config.txt"]) {
    const seen = [text(await app.readBytes(`${repo}/${name}`)), await app.readText(`${repo}/${name}`), text(await fs.promises.readFile(`${repo}/${name}`))];
    for (const s of seen) assert.doesNotMatch(s, /SECRET|repositoryformatversion/, `${name} : ${s}`);
  }
  assert.equal(await app.readText(`${repo}/interne.txt`), "normal\n", "un lien interne reste utilisable");
});

test("dossier lié hors du dépôt : ni lu ni listé", async () => {
  await refused(app.readBytes(`${repo}/dossier/autre.txt`));
  await refused(app.readText(`${repo}/dossier/autre.txt`));
  await refused(fs.promises.readFile(`${repo}/dossier/autre.txt`));
  await refused(app.listEntries(`${repo}/dossier`));
  await refused(fs.promises.readdir(`${repo}/dossier`));
  const entries = await app.listEntries(repo);
  assert.equal(entries.find((e) => e.name === "dossier").isDir, false, "la recherche n'y descend pas");
});

test("écriture et suppression hors du dépôt : refusées", async () => {
  for (const name of ["fuite.txt", "absolu.txt", "pendant.txt", "chaine.txt", "config.txt", "dossier/neuf.txt"]) {
    await refused(app.writeTextDeep(`${repo}/${name}`, "PIRATE"));
    await refused(app.writeBytesDeep(`${repo}/${name}`, Buffer.from("PIRATE")));
    await refused(fs.promises.writeFile(`${repo}/${name}`, "PIRATE"));
  }
  await refused(app.removePath(`${repo}/dossier/autre.txt`));
  await refused(fs.promises.unlink(`${repo}/dossier/autre.txt`));
  await refused(fs.promises.mkdir(`${repo}/dossier/sous`));
  await refused(app.movePath(`${repo}/normal.txt`, `${repo}/dossier/normal.txt`));
  assert.doesNotMatch(disk.readFileSync(`${repo}/.git/config`, "utf8"), /PIRATE/);
  untouched();
});

test("isomorphic-git voit des liens (et ne les suit pas)", async () => {
  assert.ok((await fs.promises.lstat(`${repo}/fuite.txt`)).isSymbolicLink());
  assert.equal(await fs.promises.readlink(`${repo}/fuite.txt`), "../../prive/secret.txt");
  await git.add({ fs, dir: repo, filepath: "fuite.txt" });
  const [oid] = await git.walk({ fs, dir: repo, trees: [git.STAGE()], map: async (p, [s]) => (p === "fuite.txt" ? s.oid() : undefined) });
  const { blob } = await git.readBlob({ fs, dir: repo, oid });
  assert.equal(text(blob), "../../prive/secret.txt", "c'est le lien qui est commité, pas le secret");
});

test("checkout d'un lien par-dessus un lien sortant : le lien est remplacé, la cible intacte", async () => {
  await fs.promises.symlink("normal.txt", `${repo}/absolu.txt`);
  assert.equal(disk.lstatSync(`${repo}/absolu.txt`).isSymbolicLink(), false);
  untouched();
});

test("supprimer un lien, puis le dépôt entier : rien ne disparaît ailleurs", async () => {
  await app.removePath(`${repo}/fuite.txt`);
  untouched();
  await app.removePath(repo);
  assert.equal(disk.existsSync(repo), false);
  untouched();
});

test("résolution : boucles, « .. » et les deux écritures du dossier privé d'Android", async () => {
  const { resolveInRepo } = await import("../utils/git/linksPure.ts");
  const root = "/data/user/0/app/files/repos/r";
  const links = { a: "b", b: "a", sortie: "../autre", retour: "d/../../r/x", double: "/data/data/app/files/repos/r/x", ailleurs: "/data/data/app/files/repos/autre/x", g: "d/../.git/config" };
  const link = (p) => links[p.slice(root.length + 1)] ?? null;
  const at = (name, follow = true) => resolveInRepo(root, `${root}/${name}`, link, follow, () => "/data/data/app/files/repos/r");
  assert.equal(at("a"), null, "boucle");
  assert.equal(at("a", false), `${root}/a`, "le lien lui-même reste supprimable");
  assert.equal(at("sortie"), null);
  assert.equal(at("retour"), null, "sortir puis revenir est refusé aussi");
  assert.equal(at("double"), `${root}/x`);
  assert.equal(at("ailleurs"), null);
  assert.equal(at("g"), null, "pas de détour vers .git");
  assert.equal(at(".git/config"), `${root}/.git/config`, "les fichiers internes de Git restent accessibles à l'app");
});

test("« .. » dans un chemin (lien externe gitcrush://…) : refusé", async () => {
  disk.mkdirSync(repo, { recursive: true });
  await refused(app.readText(`${repo}/../../prive/secret.txt`));
  await refused(app.writeTextDeep(`${repo}/../autre/x.txt`, "PIRATE"));
  untouched();
});
