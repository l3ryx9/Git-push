#!/usr/bin/env node
/**
 * Prépare git, Node et Python pour l'APK (lancé par GitHub Actions avant expo prebuild).
 *
 * 1. Télécharge les paquets officiels de Termux et vérifie la signature du dépôt puis
 *    l'empreinte SHA-256 de chaque fichier.
 * 2. Range les programmes et bibliothèques dans runtime-build/jniLibs : Android n'autorise
 *    à exécuter que le code livré dans l'APK.
 * 3. Range le reste (bibliothèque standard Python, npm, certificats…) dans les assets.
 * 4. Compile exec-shim.c avec le NDK.
 *
 * Le greffon plugins/withRuntimes.js ajoute ensuite runtime-build/ au projet Android.
 * Variables (pour les tests) : TERMUX_REPO_URL (URL ou dossier), TERMUX_KEYRING_DIR,
 * RUNTIME_OUT, RUNTIME_PACKAGES, RUNTIME_SYSTEM_LIBS, CC.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import * as lib from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const out = process.env.RUNTIME_OUT || join(root, "runtime-build");
const repo = process.env.TERMUX_REPO_URL || "https://packages.termux.dev/apt/termux-main";
const keys = process.env.TERMUX_KEYRING_DIR || join(here, "keys");
const roots = (process.env.RUNTIME_PACKAGES || "git,nodejs-lts,npm,python,python-pip,ca-certificates").split(",");
const systemLibs = new Set([...lib.SYSTEM_LIBS, ...(process.env.RUNTIME_SYSTEM_LIBS || "").split(",").filter(Boolean)]);
// Seuls les téléphones 64 bits ARM reçoivent les programmes : chaque architecture pèse lourd.
const ARCH = "aarch64";
const ABI = "arm64-v8a";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function get(path) {
  if (!/^https?:/.test(repo)) return fs.readFileSync(join(repo, path));
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${repo}/${path}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw new Error(`Téléchargement impossible : ${path} (${e.message})`);
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
}

/** Index des paquets, après vérification de la signature du dépôt. */
async function loadIndex(work) {
  const release = join(work, "InRelease");
  fs.writeFileSync(release, await get("dists/stable/InRelease"));
  const keyrings = fs.readdirSync(keys).filter((f) => f.endsWith(".gpg")).flatMap((f) => ["--keyring", resolve(keys, f)]);
  try {
    execFileSync("gpgv", [...keyrings, release], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    throw new Error(`Signature du dépôt Termux refusée :\n${e.stderr ?? e.message}`);
  }
  const hashes = lib.releaseHashes(lib.signedContent(fs.readFileSync(release, "utf8")));
  const base = `main/binary-${ARCH}/Packages`;
  const name = hashes.has(`${base}.gz`) ? `${base}.gz` : base;
  const data = await get(`dists/stable/${name}`);
  if (sha256(data) !== hashes.get(name)) throw new Error(`Empreinte de ${name} incorrecte (dépôt en cours de mise à jour ? relancez le build).`);
  return lib.parsePackages((name.endsWith(".gz") ? gunzipSync(data) : data).toString("utf8"));
}

async function unpack(packages, work) {
  const tree = join(work, "tree");
  fs.mkdirSync(tree);
  for (const pkg of packages) {
    const data = await get(pkg.Filename);
    if (sha256(data) !== pkg.SHA256) throw new Error(`Empreinte incorrecte : ${pkg.Filename}`);
    const deb = join(work, "package.deb");
    fs.writeFileSync(deb, data);
    execFileSync("dpkg-deb", ["-x", deb, tree]);
    console.log(`  ${pkg.Package} ${pkg.Version}`);
  }
  return join(tree, lib.PREFIX);
}

function collect(prefix) {
  const natives = [];
  const links = [];
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(join(prefix, dir)).sort()) {
      const path = dir ? `${dir}/${name}` : name;
      const full = join(prefix, path);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) walk(path);
      else if (lib.isExcluded(path)) continue;
      else if (stat.isSymbolicLink()) {
        const target = lib.relativeTarget(path, fs.readlinkSync(full));
        if (target) links.push({ path, target });
      } else {
        const data = fs.readFileSync(full);
        const elf = lib.parseElf(data);
        if (elf && elf.type !== 1) natives.push({ path, full, lib: lib.libName(path, sha256(data)), ...elf });
        else if (!data.subarray(0, 7).equals(Buffer.from("!<arch>"))) files.push({ path, exec: (stat.mode & 0o111) !== 0 });
      }
    }
  };
  walk("");
  // Des fichiers identiques (liens durs de git) partagent la même bibliothèque.
  const byContent = new Map();
  for (const n of natives) {
    const key = n.lib.slice(-11);
    if (byContent.has(key)) n.lib = byContent.get(key);
    else byContent.set(key, n.lib);
  }
  return { natives, links, files };
}

function findCompiler() {
  if (process.env.CC) return process.env.CC;
  const ndks = [process.env.ANDROID_NDK_HOME, process.env.ANDROID_NDK_ROOT, process.env.ANDROID_NDK];
  const all = process.env.ANDROID_HOME && join(process.env.ANDROID_HOME, "ndk");
  if (all && fs.existsSync(all)) ndks.push(...fs.readdirSync(all).sort(lib.compareVersions).reverse().map((v) => join(all, v)));
  for (const ndk of ndks) {
    const clang = ndk && join(ndk, "toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang");
    if (clang && fs.existsSync(clang)) return clang;
  }
  throw new Error("NDK Android introuvable (ANDROID_NDK_HOME).");
}

const work = fs.mkdtempSync(join(tmpdir(), "runtimes-"));
try {
  console.log("Lecture de l'index des paquets Termux…");
  const packages = lib.resolvePackages(await loadIndex(work), roots);
  console.log(`${packages.length} paquets :`);
  const prefix = await unpack(packages, work);
  const { natives, links, files } = collect(prefix);
  const paths = [...natives.map((n) => n.path), ...files.map((f) => f.path)];
  const kept = lib.liveLinks(links, paths);

  const { missing, warnings } = lib.checkNeeded(natives, kept, systemLibs);
  if (missing.length) throw new Error(`Bibliothèques manquantes :\n  ${missing.join("\n  ")}`);
  for (const w of warnings) console.log(`::warning::Module incomplet : ${w}`);

  fs.rmSync(out, { recursive: true, force: true });
  const jni = join(out, "jniLibs", ABI);
  const assets = join(out, "assets", "gitpush-runtime", ABI);
  const data = join(work, "data");
  for (const dir of [jni, assets, data]) fs.mkdirSync(dir, { recursive: true });
  for (const n of natives) fs.copyFileSync(n.full, join(jni, n.lib));
  for (const f of files) {
    fs.mkdirSync(dirname(join(data, f.path)), { recursive: true });
    fs.copyFileSync(join(prefix, f.path), join(data, f.path));
  }
  execFileSync("zip", ["-q", "-r", "-X", resolve(assets, "data.zip"), "."], { cwd: data });
  execFileSync(findCompiler(), ["-shared", "-fPIC", "-O2", "-Wall", "-Wl,-z,max-page-size=16384", "-o", join(jni, "libgp_exec.so"), join(here, "exec-shim.c"), "-ldl"], { stdio: "inherit" });

  const version = (name) => packages.find((p) => p.Package === name)?.Version.replace(/^\d+:/, "").replace(/-\d+$/, "");
  const versions = [["git", version("git")], ["node", version("nodejs-lts")], ["npm", version("npm")], ["python", version("python")], ["pip", version("python-pip")]].filter(([, v]) => v);
  fs.writeFileSync(
    join(assets, "manifest.txt"),
    lib.formatManifest({ versions, natives, links: kept, executables: files.filter((f) => f.exec).map((f) => f.path) })
  );
  fs.writeFileSync(join(out, "packages.txt"), packages.map((p) => `${p.Package} ${p.Version} ${p.SHA256}`).join("\n") + "\n");

  const mb = (n) => `${Math.round(n / 1e6)} Mo`;
  const size = (dir) => fs.readdirSync(dir).reduce((s, f) => s + fs.statSync(join(dir, f)).size, 0);
  const small = [...new Set(natives.filter((n) => n.is64 && n.align < 0x4000).map((n) => n.path))];
  const report = [
    "## git, Node et Python (terminal)",
    "",
    versions.map(([n, v]) => `${n} ${v}`).join(" · "),
    "",
    `Programmes et bibliothèques : ${mb(size(jni))} · autres fichiers (compressés) : ${mb(size(assets))}`,
    small.length
      ? `⚠️ ${small.length} fichiers ne sont pas alignés sur 16 Ko (exigé par Google Play pour Android 15+) : ${small.slice(0, 10).join(", ")}${small.length > 10 ? "…" : ""}`
      : "Tous les binaires sont alignés sur 16 Ko.",
  ].join("\n");
  console.log("\n" + report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
} catch (e) {
  console.error(`::error::${String(e.message).split("\n")[0]}`);
  console.error(e.message);
  console.error("Pour construire l'APK sans git, Node ni Python : décochez « runtimes » au lancement du workflow.");
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
