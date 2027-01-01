// Gestionnaire de fichiers : FileManager.java (le code de l'APK) sur de vrais fichiers et de
// vraies archives, RAR compris. La liaison de la bibliothèque libarchive-android est compilée
// contre la libarchive de l'ordinateur. Seul le pont Kotlin n'est pas couvert ici.
//
// Demande javac, gcc, unzip, libarchive-dev et deux fichiers de libarchive-android 1.1.7 :
//   LIBARCHIVE_AAR=…/library-1.1.7.aar   (Maven Central, ou le cache Gradle après un build)
//   LIBARCHIVE_JNI_C=…/archive-jni.c     (github.com/zhanghai/libarchive-android, v1.1.7)
// Sinon : ignoré.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, "../modules/gitcrush-native/android/src/main/java/expo/modules/gitcrushnative/FileManager.java");

function findAar(dir) {
  if (!existsSync(dir)) return undefined;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const found = findAar(full);
      if (found) return found;
    } else if (/^library-.*\.aar$/.test(e.name)) return full;
  }
}

const aar = process.env.LIBARCHIVE_AAR || findAar(path.join(homedir(), ".gradle/caches/modules-2/files-2.1/me.zhanghai.android.libarchive"));
const jniC = process.env.LIBARCHIVE_JNI_C;
const has = (bin, arg) => {
  try {
    execFileSync(bin, [arg], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const skip = !aar
  ? "libarchive-android introuvable (LIBARCHIVE_AAR)"
  : !jniC
    ? "liaison C absente (LIBARCHIVE_JNI_C)"
    : !has("javac", "-version") || !has("gcc", "--version") || !existsSync("/usr/include/archive.h")
      ? "javac, gcc ou libarchive-dev absent"
      : false;

let work;
let classpath;
let repos;
let storage;

function build() {
  work = mkdtempSync(path.join(tmpdir(), "gp-files-"));
  mkdirSync(path.join(work, "stub/android"), { recursive: true });
  writeFileSync(
    path.join(work, "stub/android/log.h"),
    "#define ANDROID_LOG_VERBOSE 2\n#define ANDROID_LOG_DEBUG 3\n#define ANDROID_LOG_INFO 4\n#define ANDROID_LOG_WARN 5\n#define ANDROID_LOG_ERROR 6\n#define __android_log_print(level, tag, ...) ((void)0)\n"
  );
  const javaHome = path.dirname(path.dirname(execFileSync("readlink", ["-f", execFileSync("which", ["javac"]).toString().trim()]).toString().trim()));
  // Quelques fonctions de libarchive 3.8 manquent à une version plus ancienne : inutilisées ici.
  execFileSync("gcc", ["-shared", "-fPIC", "-w", "-I", path.join(work, "stub"), "-I", `${javaHome}/include`, "-I", `${javaHome}/include/linux`, "-o", path.join(work, "libarchive-jni.so"), "-include", path.join(here, "native/archive-shim.h"), jniC, path.join(here, "native/archive-shim.c"), "-larchive"]);
  execFileSync("unzip", ["-oq", aar, "classes.jar", "-d", work]);
  const jar = path.join(work, "classes.jar");
  const stubs = path.join(here, "native/stubs/android/system");
  execFileSync("javac", ["-nowarn", "-cp", jar, "-d", path.join(work, "out"), source, path.join(here, "native/FileManagerCli.java"), `${stubs}/Os.java`, `${stubs}/ErrnoException.java`], { stdio: ["ignore", "pipe", "pipe"] });
  classpath = `${path.join(work, "out")}:${jar}`;
  repos = path.join(work, "repos");
  // /dev/shm est un autre volume : le déplacement doit alors copier puis supprimer, comme sur Android.
  const shm = existsSync("/dev/shm") && statSync("/dev/shm").dev !== statSync(work).dev;
  storage = mkdtempSync(path.join(shm ? "/dev/shm" : work, "gp-storage-"));
  mkdirSync(repos);
}

if (!skip) build();
after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
  if (storage) rmSync(storage, { recursive: true, force: true });
});

const env = { ...process.env, LC_ALL: "C.UTF-8" };
// Évitent les messages « Picked up … » de la machine virtuelle Java.
delete env.JAVA_TOOL_OPTIONS;
delete env._JAVA_OPTIONS;

function run(...args) {
  try {
    const out = execFileSync("java", [`-Djava.library.path=${work}`, "-cp", classpath, "FileManagerCli", repos, storage, ...args], {
      env,
      cwd: work,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 1 << 24,
    });
    return JSON.parse(out.toString());
  } catch (e) {
    throw new Error(`${args.join(" ")} (code ${e.status ?? e.signal})\n${e.stdout ?? ""}\n${e.stderr ?? e.message}`);
  }
}

let n = 0;
/** Deux dossiers vides : un dans le stockage, un dans un dépôt. */
function fresh() {
  const s = path.join(storage, `s${++n}`);
  const r = path.join(repos, `depot${n}`);
  mkdirSync(s);
  mkdirSync(path.join(r, ".git"), { recursive: true });
  writeFileSync(path.join(r, ".git/config"), "config d'origine");
  return { s, r };
}
const put = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const text = (file) => readFileSync(file, "utf8");
/** Tous les fichiers sous un dossier, en chemins relatifs. */
function tree(dir, base = "") {
  return readdirSync(path.join(dir, base), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? tree(dir, path.join(base, e.name)) : [path.join(base, e.name)]))
    .sort();
}

function fixture(name, to) {
  const lines = readFileSync(path.join(here, "native/fixtures", `${name}.uu`), "latin1").split("\n");
  const bytes = [];
  for (const line of lines.slice(lines.findIndex((l) => l.startsWith("begin ")) + 1)) {
    if (line === "end") break;
    const count = (line.charCodeAt(0) - 32) & 63;
    const chunk = [];
    for (let i = 1; i < line.length; i += 4) {
      const v = [0, 1, 2, 3].map((k) => ((line.charCodeAt(i + k) || 32) - 32) & 63);
      chunk.push((v[0] << 2) | (v[1] >> 4), ((v[1] << 4) | (v[2] >> 2)) & 255, ((v[2] << 6) | v[3]) & 255);
    }
    bytes.push(...chunk.slice(0, count));
  }
  writeFileSync(path.join(to, name), Buffer.from(bytes));
  return path.join(to, name);
}

/** Archive ZIP ou TAR fabriquée avec Python (noms arbitraires, dangereux compris). */
function archive(file, entries, password) {
  const script = `
import io, json, sys, tarfile, zipfile
file, entries = sys.argv[1], json.loads(sys.argv[2])
if file.endswith('.zip'):
    with zipfile.ZipFile(file, 'w') as z:
        for name, data in entries: z.writestr(name, data)
else:
    mode = 'w:gz' if file.endswith(('.tar.gz', '.tgz')) else 'w:bz2' if file.endswith('.tar.bz2') else 'w:xz' if file.endswith('.tar.xz') else 'w'
    with tarfile.open(file, mode) as t:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            if data.startswith('->'):
                info.type, info.linkname = tarfile.SYMTYPE, data[2:]
                t.addfile(info)
            else:
                raw = data.encode(); info.size = len(raw)
                t.addfile(info, io.BytesIO(raw))
`;
  execFileSync("python3", ["-I", "-c", script, file, JSON.stringify(entries)]);
  if (password) {
    rmSync(file);
    const dir = mkdtempSync(path.join(work, "enc-"));
    for (const [name, data] of entries) put(path.join(dir, name), data);
    execFileSync("zip", ["-q", "-r", "-P", password, file, "."], { cwd: dir });
  }
  return file;
}

test("lister : .git caché dans un dépôt, lien signalé et jamais suivi", { skip }, () => {
  const { r } = fresh();
  put(path.join(r, "src/a.txt"), "a");
  symlinkSync(work, path.join(r, "dehors"));
  const names = run("list", r).map((e) => [e.name, e.dir, e.link]);
  assert.deepEqual(names.sort(), [["dehors", false, true], ["src", true, false]]);
  assert.equal(run("list", path.join(r, "dehors")).fail, "DENIED");
});

test("rien hors du stockage et des dépôts", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "f"), "f");
  // « Dehors » est un dossier jetable, ni stockage ni dépôt : même si la règle échouait,
  // ces essais (suppression comprise) ne toucheraient que lui.
  const outside = mkdtempSync(path.join(work, "dehors-"));
  put(path.join(outside, "temoin.txt"), "témoin");
  symlinkSync(outside, path.join(r, "fuite"));
  const climb = `${s}/${path.relative(s, outside)}`;
  for (const target of [outside, path.join(outside, "temoin.txt"), climb, path.join(r, "fuite/temoin.txt"), path.basename(outside)]) {
    assert.equal(run("list", target).fail, "DENIED", target);
    assert.equal(run("copy", target, "skip", path.join(s, "f")).fail, "DENIED", target);
    assert.equal(run("delete", target).fail, "DENIED", target);
  }
  assert.equal(run("read", path.join(outside, "temoin.txt")).fail, "DENIED");
  assert.deepEqual(tree(outside), ["temoin.txt"]);
  assert.equal(text(path.join(outside, "temoin.txt")), "témoin");
});

test("copier un dossier du téléphone vers un dépôt : le .git de la source n'entre pas", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "projet/src/main.kt"), "fun main() {}");
  put(path.join(s, "projet/.git/config"), "[core]\n fsmonitor = mechant");
  put(path.join(s, "projet/.GIT2"), "autre");
  put(path.join(s, "seul.txt"), "seul");
  const report = run("copy", r, "skip", path.join(s, "projet"), path.join(s, "seul.txt"));
  assert.deepEqual([report.done, report.git, report.errors], [3, 1, []]);
  assert.deepEqual(tree(r), [".git/config", "projet/.GIT2", "projet/src/main.kt", "seul.txt"]);
  assert.equal(text(path.join(r, ".git/config")), "config d'origine");
  assert.ok(existsSync(path.join(s, "projet/.git/config")), "la source est intacte");
});

test("conflits : ignorer, remplacer, garder les deux", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "d/a.txt"), "nouveau");
  put(path.join(s, "d/b.txt"), "b");
  put(path.join(r, "d/a.txt"), "ancien");
  let report = run("copy", r, "skip", path.join(s, "d"));
  assert.deepEqual([report.done, report.skipped, text(path.join(r, "d/a.txt"))], [1, 1, "ancien"]);
  report = run("copy", r, "replace", path.join(s, "d"));
  assert.deepEqual([report.done, text(path.join(r, "d/a.txt"))], [2, "nouveau"]);
  run("copy", r, "keep", path.join(s, "d"));
  assert.equal(text(path.join(r, "d (1)/a.txt")), "nouveau");
  // Même dossier : un doublon, jamais d'écrasement.
  run("copy", s, "replace", path.join(s, "d/a.txt"));
  run("copy", path.join(s, "d"), "replace", path.join(s, "d/a.txt"));
  assert.ok(existsSync(path.join(s, "d/a (1).txt")));
  // Un fichier ne remplace pas un dossier.
  put(path.join(s, "x"), "fichier");
  mkdirSync(path.join(r, "x"));
  assert.deepEqual(run("copy", r, "replace", path.join(s, "x")).errors, ["x: TYPE"]);
  assert.ok(statSync(path.join(r, "x")).isDirectory());
  assert.equal(run("copy", path.join(s, "d"), "skip", path.join(s, "d")).fail, "INTO_ITSELF");
  assert.deepEqual(tree(r).filter((f) => f.endsWith(".part")), []);
});

test("déplacer entre volumes : copie puis suppression, ce qui n'est pas pris reste en place", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "p/a.txt"), "a");
  put(path.join(s, "p/deja.txt"), "source");
  put(path.join(s, "p/.git/HEAD"), "ref");
  put(path.join(r, "p/deja.txt"), "cible");
  const report = run("move", r, "skip", path.join(s, "p"));
  assert.deepEqual([report.done, report.skipped, report.git], [1, 1, 1]);
  assert.deepEqual(tree(path.join(s, "p")), [".git/HEAD", "deja.txt"]);
  assert.deepEqual(tree(path.join(r, "p")), ["a.txt", "deja.txt"]);
  assert.equal(text(path.join(r, "p/deja.txt")), "cible");
});

test("déplacer : tout part, la source disparaît ; d'un dépôt à l'autre un .git imbriqué ne suit pas", { skip }, () => {
  const a = fresh();
  const b = fresh();
  put(path.join(a.s, "tout/x/y.txt"), "y");
  assert.deepEqual(run("move", a.r, "skip", path.join(a.s, "tout")).errors, []);
  assert.ok(!existsSync(path.join(a.s, "tout")));
  assert.equal(text(path.join(a.r, "tout/x/y.txt")), "y");
  put(path.join(a.r, "sous/.git/config"), "piège");
  put(path.join(a.r, "sous/f"), "f");
  const report = run("move", b.r, "skip", path.join(a.r, "sous"));
  assert.equal(report.git, 1);
  assert.deepEqual(tree(path.join(b.r, "sous")), ["f"]);
  assert.ok(existsSync(path.join(a.r, "sous/.git/config")));
});

test(".git et le dépôt lui-même sont protégés", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "f"), "f");
  assert.equal(run("delete", path.join(r, ".git")).fail, "GIT");
  assert.equal(run("delete", path.join(r, ".git/config")).fail, "GIT");
  assert.equal(run("rename", path.join(r, ".git"), "x").fail, "GIT");
  assert.equal(run("copy", path.join(r, ".git"), "skip", path.join(s, "f")).fail, "GIT");
  assert.equal(run("read", path.join(r, ".git/config")).fail, "GIT");
  assert.equal(run("mkdir", r, ".git").fail, "GIT");
  assert.equal(run("touch", r, ".Git").fail, "GIT");
  put(path.join(r, "f"), "f");
  assert.equal(run("rename", path.join(r, "f"), ".git").fail, "GIT");
  assert.equal(run("delete", r).fail, "PROTECTED");
  assert.equal(run("rename", r, "autre").fail, "PROTECTED");
  assert.equal(run("delete", repos).fail, "PROTECTED");
  assert.equal(run("delete", storage).fail, "PROTECTED");
  assert.equal(run("copy", repos, "skip", path.join(s, "f")).fail, "PROTECTED");
  assert.equal(text(path.join(r, ".git/config")), "config d'origine");
});

test("renommer, créer, éditer, supprimer sans suivre les liens", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(s, "note.txt"), "é");
  put(path.join(s, "pris"), "");
  run("rename", path.join(s, "note.txt"), "Note.TXT");
  run("rename", path.join(s, "Note.TXT"), "lisez-moi.txt");
  assert.equal(run("rename", path.join(s, "lisez-moi.txt"), "pris").fail, "EXISTS");
  assert.equal(run("rename", path.join(s, "lisez-moi.txt"), "a/b").fail, "BAD_NAME");
  assert.equal(run("rename", path.join(s, "lisez-moi.txt"), "..").fail, "BAD_NAME");
  assert.equal(run("read", path.join(s, "lisez-moi.txt")).text, "é");
  run("write", path.join(s, "lisez-moi.txt"), "changé\n");
  assert.equal(text(path.join(s, "lisez-moi.txt")), "changé\n");
  writeFileSync(path.join(s, "bin"), Buffer.from([1, 0, 2]));
  assert.equal(run("read", path.join(s, "bin")).fail, "BINARY");
  run("mkdir", s, "dir");
  run("touch", path.join(s, "dir"), "vide");
  assert.equal(run("mkdir", s, "dir").fail, "EXISTS");
  put(path.join(work, "precieux/garde.txt"), "garde");
  put(path.join(r, "a/b/c"), "c");
  symlinkSync(path.join(work, "precieux"), path.join(r, "a/lien"));
  assert.equal(run("delete", path.join(r, "a")).done, 1);
  assert.ok(!existsSync(path.join(r, "a")));
  assert.equal(text(path.join(work, "precieux/garde.txt")), "garde", "la cible du lien reste");
});

test("les liens ne sont ni copiés ni compressés", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(r, "d/f"), "f");
  put(path.join(work, "cible-du-lien"), "ne pas copier");
  symlinkSync(path.join(work, "cible-du-lien"), path.join(r, "d/lien"));
  assert.deepEqual([run("copy", s, "skip", path.join(r, "d")).unsafe, tree(s)], [1, ["d/f"]]);
  assert.equal(run("zip", s, "d.zip", path.join(r, "d")).unsafe, 1);
  assert.deepEqual(run("entries", path.join(s, "d.zip"), "-").map((e) => e.path), ["d", "d/f"]);
});

test("compresser un dépôt : pas de .git ; annuler ne laisse rien", { skip }, () => {
  const { s, r } = fresh();
  put(path.join(r, "a.txt"), "contenu");
  const report = run("zip", s, "d.zip", r);
  assert.equal(report.git, 1);
  assert.deepEqual(run("entries", path.join(s, "d.zip"), "-").map((e) => e.path).sort(), [path.basename(r), `${path.basename(r)}/a.txt`]);
  run("zip", s, "d.zip", path.join(r, "a.txt"));
  assert.ok(existsSync(path.join(s, "d (1).zip")));
  mkdirSync(path.join(s, "vide"));
  assert.equal(run("cancelled-copy", path.join(s, "vide"), path.join(r, "a.txt")).cancelled, true);
  assert.deepEqual(readdirSync(path.join(s, "vide")), []);
});

for (const ext of ["zip", "tar", "tar.gz", "tar.bz2", "tar.xz"]) {
  test(`extraire ${ext} : contenu, sous-dossier, sélection`, { skip }, () => {
    const { s, r } = fresh();
    const file = archive(path.join(s, `p.${ext}`), [["projet/README.md", "lisez"], ["projet/src/é.txt", "accent"], ["projet/src/b.txt", "b"]]);
    assert.deepEqual(run("entries", file, "-").filter((e) => !e.dir).map((e) => e.path), ["projet/README.md", "projet/src/é.txt", "projet/src/b.txt"]);
    assert.equal(run("extract", file, r, "", "skip", "-").done, 3);
    assert.equal(text(path.join(r, "projet/src/é.txt")), "accent");
    // Sans le dossier racine.
    const flat = path.join(s, "plat");
    mkdirSync(flat);
    run("extract", file, flat, "projet", "skip", "-");
    assert.deepEqual(tree(flat), ["README.md", "src/b.txt", "src/é.txt"]);
    const some = path.join(s, "choix");
    mkdirSync(some);
    run("extract", file, some, "projet/src", "skip", "-", "é.txt");
    assert.deepEqual(tree(some), ["é.txt"]);
    // Conflits.
    put(path.join(some, "é.txt"), "modifié");
    assert.equal(run("extract", file, some, "projet/src", "skip", "-", "é.txt").skipped, 1);
    run("extract", file, some, "projet/src", "keep", "-", "é.txt");
    assert.equal(text(path.join(some, "é (1).txt")), "accent");
    run("extract", file, some, "projet/src", "replace", "-", "é.txt");
    assert.equal(text(path.join(some, "é.txt")), "accent");
  });
}

test("archive piégée : rien ne sort du dossier, ni n'entre dans .git", { skip }, () => {
  const { s, r } = fresh();
  const out = path.join(s, "out");
  mkdirSync(out);
  const zip = archive(path.join(s, "mechant.zip"), [["../evade.txt", "x"], ["a/../../evade2", "x"], ["/absolu/chemin", "x"], [".git/hooks/pre-commit", "x"], ["a/.GIT/config", "x"], ["ok", "ok"]]);
  const report = run("extract", zip, r, "", "replace", "-");
  assert.deepEqual([report.unsafe, report.git], [2, 2]);
  assert.deepEqual(tree(r), [".git/config", "absolu/chemin", "ok"]);
  assert.ok(!existsSync(path.join(repos, "evade.txt")) && !existsSync(path.join(repos, "evade2")));
  // Lien dans un tar, puis fichier « à travers » ce lien.
  const tar = archive(path.join(s, "lien.tar"), [["l", `->${work}`], ["l/perce.txt", "x"]]);
  const linked = run("extract", tar, out, "", "replace", "-");
  assert.equal(linked.unsafe, 1);
  assert.ok(!existsSync(path.join(work, "perce.txt")));
  assert.ok(!lstatSync(path.join(out, "l")).isSymbolicLink());
  // Lien déjà présent à la destination.
  symlinkSync(work, path.join(out, "d"));
  const through = run("extract", archive(path.join(s, "d.zip"), [["d/perce2.txt", "x"]]), out, "", "replace", "-");
  assert.equal(through.errors.length, 1);
  assert.ok(!existsSync(path.join(work, "perce2.txt")));
});

test("fichier .gz seul, archive illisible", { skip }, () => {
  const { s } = fresh();
  put(path.join(s, "journal.log"), "ligne\n");
  execFileSync("gzip", [path.join(s, "journal.log")]);
  const listed = run("entries", path.join(s, "journal.log.gz"), "-");
  assert.ok(Array.isArray(listed), JSON.stringify(listed));
  assert.deepEqual(listed.map((e) => e.path), ["journal.log"]);
  run("extract", path.join(s, "journal.log.gz"), s, "", "keep", "-");
  assert.equal(text(path.join(s, "journal.log")), "ligne\n");
  put(path.join(s, "faux.zip"), "pas une archive du tout, vraiment pas");
  assert.equal(run("entries", path.join(s, "faux.zip"), "-").fail, "FORMAT");
});

test("ZIP protégé par mot de passe", { skip: skip || (!has("zip", "-v") && "zip absent") }, () => {
  const { s, r } = fresh();
  const file = archive(path.join(s, "secret.zip"), [["x.txt", "secret"]], "ouvre-toi");
  assert.equal(run("entries", file, "-")[0].encrypted, true);
  assert.equal(run("extract", file, r, "", "skip", "-").fail, "PASSWORD");
  assert.equal(run("extract", file, r, "", "skip", "faux").fail, "PASSWORD");
  assert.equal(run("extract", file, r, "", "skip", "ouvre-toi").done, 1);
  assert.equal(text(path.join(r, "x.txt")), "secret");
  assert.deepEqual(readdirSync(r).filter((f) => f.endsWith(".part")), []);
});

test("RAR 4 et RAR 5", { skip }, () => {
  const { s } = fresh();
  for (const name of ["test_read_format_rar.rar", "test_read_format_rar5_stored.rar", "test_read_format_rar5_compressed.rar", "test_read_format_rar5_multiple_files.rar"]) {
    const file = fixture(name, s);
    const items = run("entries", file, "-");
    const files = items.filter((e) => !e.dir);
    assert.ok(files.length >= 1, name);
    const out = path.join(s, `out-${name}`);
    mkdirSync(out);
    const report = run("extract", file, out, "", "skip", "-");
    assert.deepEqual(report.errors, [], name);
    for (const item of files) assert.equal(statSync(path.join(out, item.path)).size, item.size, `${name} : ${item.path}`);
  }
});

test("RAR découpé en plusieurs volumes, ouvert par n'importe quelle partie", { skip }, () => {
  const { s } = fresh();
  const parts = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => fixture(`test_read_format_rar5_multiarchive.part0${i}.rar`, s));
  const items = run("entries", parts[2], "-");
  assert.ok(items.length >= 1);
  const out = path.join(s, "out");
  mkdirSync(out);
  const result = run("extract", parts[0], out, "", "skip", "-");
  assert.deepEqual(result.errors, [], JSON.stringify(result));
  for (const item of items) assert.equal(statSync(path.join(out, item.path)).size, item.size, item.path);
});

test("RAR chiffré : refusé clairement, rien de tronqué", { skip }, () => {
  const { s } = fresh();
  const file = fixture("test_read_format_rar_encryption_data.rar", s);
  const out = path.join(s, "out");
  mkdirSync(out);
  const result = run("extract", file, out, "", "skip", "-");
  assert.ok(["ENCRYPTED", "PASSWORD"].includes(result.fail), JSON.stringify(result));
  assert.deepEqual(readdirSync(out), []);
});
