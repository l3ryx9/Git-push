/**
 * Essai de bout en bout sur Linux de la chaîne git / Node / Python, avec un faux dépôt de
 * paquets signé : fetch.mjs → RuntimeInstaller → TerminalRunner → exec-shim.
 * git, node et npm de la machine jouent les paquets ; python est un petit programme.
 * Il faut gcc, gpg, dpkg-deb, zip, git, npm et un compilateur Kotlin :
 *   node tests/native/runtimes-e2e.mjs <dossier de travail>
 * puis bash tests/native/run.sh (qui lance RuntimeCheck sur le résultat).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const work = resolve(process.argv[2]);
const repo = join(work, "repo");
const PREFIX = "data/data/com.termux/files/usr";
fs.rmSync(work, { recursive: true, force: true });
for (const d of ["repo/dists/stable/main/binary-aarch64", "repo/pool", "keys", "gpg", "src"]) fs.mkdirSync(join(work, d), { recursive: true, mode: 0o700 });

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...options }).toString().trim();
const which = (name) => fs.realpathSync(run("sh", ["-c", `command -v ${name}`]));
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const src = (name, text) => {
  fs.writeFileSync(join(work, "src", name), text);
  return join(work, "src", name);
};
run("gcc", ["-shared", "-fPIC", "-Wl,-soname,libfoo.so.1", "-o", join(work, "src/libfoo.so.1.0"), src("foo.c", "int foo(void){return 42;}\n")]);
const cc = (name, code, extra = []) => {
  run("gcc", ["-o", join(work, "src", name), src(`${name}.c`, code), ...extra]);
  return join(work, "src", name);
};
const probe = cc(
  "probe",
  '#include <stdio.h>\n#include <stdlib.h>\nint foo(void);\nint main(void){const char*l=getenv("LD_LIBRARY_PATH");printf("foo=%d LD=%s\\n",foo(),l?l:"-");return 0;}\n',
  [join(work, "src/libfoo.so.1.0")]
);
const python = cc("python", '#include <stdio.h>\nint main(int c,char**v){printf("python:");for(int i=1;i<c;i++)printf(" %s",v[i]);printf("\\n");return 0;}\n');

const index = [];
function pack(name, depends, fill) {
  const dir = join(work, "pkg", name);
  const usr = join(dir, PREFIX);
  fs.mkdirSync(join(dir, "DEBIAN"), { recursive: true });
  fs.mkdirSync(usr, { recursive: true });
  const put = (path, from, mode = 0o755) => {
    fs.mkdirSync(dirname(join(usr, path)), { recursive: true });
    fs.cpSync(from, join(usr, path), { recursive: true });
    if (fs.statSync(join(usr, path)).isFile()) fs.chmodSync(join(usr, path), mode);
  };
  const text = (path, content, mode = 0o644) => {
    fs.mkdirSync(dirname(join(usr, path)), { recursive: true });
    fs.writeFileSync(join(usr, path), content, { mode });
    fs.chmodSync(join(usr, path), mode);
  };
  const link = (path, target) => {
    fs.mkdirSync(dirname(join(usr, path)), { recursive: true });
    fs.symlinkSync(target, join(usr, path));
  };
  fill({ put, text, link });
  const control = `Package: ${name}\nVersion: 1.0-1\nArchitecture: aarch64\nMaintainer: test\nDescription: test\n${depends ? `Depends: ${depends}\n` : ""}`;
  fs.writeFileSync(join(dir, "DEBIAN/control"), control);
  const deb = join(repo, "pool", `${name}.deb`);
  run("dpkg-deb", ["-Znone", "--build", "--root-owner-group", dir, deb]);
  index.push(`${control}Filename: pool/${name}.deb\nSize: ${fs.statSync(deb).size}\nSHA256: ${sha(deb)}\n`);
  fs.rmSync(dir, { recursive: true });
}

pack("libfoo", "", ({ put, link }) => {
  put("lib/libfoo.so.1.0", join(work, "src/libfoo.so.1.0"));
  link("lib/libfoo.so.1", "libfoo.so.1.0");
  put("bin/gp-probe", probe);
});
pack("git", "libfoo (>= 1.0)", ({ put, link, text }) => {
  put("bin/git", which("git"));
  link("libexec/git-core/git-remote-https", "../../bin/git");
  put("share/git-core/templates", "/usr/share/git-core/templates");
  text("share/man/man1/git.1", "doc exclue\n");
});
pack("nodejs-lts", "", ({ put }) => put("bin/node", which("node")));
pack("npm", "nodejs | nodejs-lts", ({ put, link }) => {
  put("lib/node_modules/npm", resolve(dirname(which("node")), "../lib/node_modules/npm"));
  link("bin/npm", "../lib/node_modules/npm/bin/npm-cli.js");
});
pack("python", "", ({ put, link, text }) => {
  put("bin/python3.14", python);
  link("bin/python3", "python3.14");
  text("lib/python3.14/os.py", "# bibliothèque standard\n");
  text("include/python3.14/Python.h", "exclu\n");
  text("share/doc/python/copyright", "licence gardée\n");
});
pack("python-pip", "python (>= 3.11), ca-certificates", ({ text }) => text("bin/pip", `#!/${PREFIX}/bin/python3.14\nimport pip\n`, 0o755));
pack("ca-certificates", "", ({ text }) => text("etc/tls/cert.pem", "certificats\n"));

const packages = index.join("\n");
fs.writeFileSync(join(repo, "dists/stable/main/binary-aarch64/Packages"), packages);
const release = join(work, "Release");
fs.writeFileSync(release, `Suite: stable\nSHA256:\n ${createHash("sha256").update(packages).digest("hex")} ${Buffer.byteLength(packages)} main/binary-aarch64/Packages\n`);
const gpg = (...args) => run("gpg", ["--homedir", join(work, "gpg"), "--batch", "--pinentry-mode", "loopback", "--passphrase", "", ...args]);
gpg("--quick-generate-key", "test@example.invalid", "rsa2048", "sign", "never");
gpg("--output", join(work, "keys/test.gpg"), "--export", "test@example.invalid");
gpg("--output", join(repo, "dists/stable/InRelease"), "--clearsign", release);

const env = {
  ...process.env,
  TERMUX_REPO_URL: repo,
  TERMUX_KEYRING_DIR: join(work, "keys"),
  RUNTIME_OUT: join(work, "out"),
  RUNTIME_SYSTEM_LIBS: "libc.so.6,libdl.so.2,libm.so.6,libpthread.so.0,libgcc_s.so.1,libstdc++.so.6,ld-linux-x86-64.so.2,libpcre2-8.so.0,libz.so.1",
  CC: "gcc",
  GITHUB_STEP_SUMMARY: "",
};
const fetchScript = join(root, "ci/runtimes/fetch.mjs");
console.log(execFileSync("node", [fetchScript], { env }).toString());

// Refus attendus : dépôt altéré après signature, puis paquet altéré.
const expectFailure = (label, mutate, restore) => {
  mutate();
  try {
    execFileSync("node", [fetchScript], { env: { ...env, RUNTIME_OUT: join(work, "refused") }, stdio: "pipe" });
    throw new Error(`accepté à tort : ${label}`);
  } catch (e) {
    if (!e.stderr) throw e;
    console.log(`ok   - refusé : ${label}`);
  } finally {
    restore();
  }
};
const indexPath = join(repo, "dists/stable/main/binary-aarch64/Packages");
expectFailure("index modifié après signature", () => fs.appendFileSync(indexPath, "\n"), () => fs.writeFileSync(indexPath, packages));
const deb = join(repo, "pool/git.deb");
const original = fs.readFileSync(deb);
expectFailure("paquet modifié", () => fs.appendFileSync(deb, "x"), () => fs.writeFileSync(deb, original));
const inRelease = join(repo, "dists/stable/InRelease");
const signed = fs.readFileSync(inRelease, "utf8");
expectFailure("signature d'un autre contenu", () => fs.writeFileSync(inRelease, signed.replace("Suite: stable", "Suite: autre")), () => fs.writeFileSync(inRelease, signed));
