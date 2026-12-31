import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import * as lib from "../ci/runtimes/lib.mjs";

const index = lib.parsePackages(`Package: git
Version: 2.0
Depends: zlib (>= 1.0), libcurl

Package: zlib
Version: 1.3

Package: libcurl
Version: 8.0
Depends: zlib

Package: nodejs
Version: 25

Package: nodejs-lts
Version: 24

Package: npm
Version: 12
Depends: nodejs | nodejs-lts

Package: tool
Version: 1
Depends: virtuel

Package: fourni
Version: 1
Provides: virtuel (= 1)

Package: cassé
Version: 1
Depends: absent
`);

const names = (roots) => lib.resolvePackages(index, roots).map((p) => p.Package);

test("paquets : dépendances, alternatives et paquets virtuels", () => {
  assert.deepEqual(names(["git"]), ["git", "libcurl", "zlib"]);
  assert.deepEqual(names(["npm", "nodejs-lts"]), ["nodejs-lts", "npm"], "l'alternative déjà demandée suffit");
  assert.deepEqual(names(["tool"]), ["fourni", "tool"]);
  assert.throws(() => names(["cassé"]), /absent.*cassé/);
});

test("paquets : la version la plus récente l'emporte", () => {
  const two = lib.parsePackages("Package: a\nVersion: 1:2.10-1\n\nPackage: a\nVersion: 1:2.9-3\n");
  assert.equal(two.get("a").Version, "1:2.10-1");
});

test("Release : seules les empreintes couvertes par la signature sont lues", () => {
  const signed = lib.signedContent(
    "SHA256:\n faux 1 main/x\n-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\nSHA256:\n vrai 2 main/x\n-----BEGIN PGP SIGNATURE-----\nabc\n-----END PGP SIGNATURE-----\n"
  );
  assert.equal(lib.releaseHashes(signed).get("main/x"), "vrai");
  assert.throws(() => lib.signedContent("SHA256:\n x 1 y\n"), /illisible/);
});

test("ELF : bibliothèques requises lues dans un vrai binaire", { skip: process.platform !== "linux" }, () => {
  const elf = lib.parseElf(readFileSync(process.execPath));
  assert.ok(elf.needed.some((n) => n.startsWith("libc.so")), elf.needed.join());
  assert.ok(elf.align >= 0x1000);
  assert.equal(lib.parseElf(Buffer.from("#!/bin/sh\n")), null);
});

test("fichiers : la documentation part, les licences et les données restent", () => {
  for (const path of ["include/node/v8.h", "share/man/man1/git.1", "lib/libz.a", "lib/python3.14/test/a.py", "lib/python3.14/x/__pycache__/a.pyc"]) {
    assert.ok(lib.isExcluded(path), path);
  }
  for (const path of ["share/doc/git/copyright", "share/LICENSES/GPL-2.0.txt", "lib/python3.14/os.py", "lib/node_modules/npm/bin/npm-cli.js", "etc/tls/cert.pem"]) {
    assert.ok(!lib.isExcluded(path), path);
  }
});

test("liens : cibles Termux rendues relatives, liens morts retirés", () => {
  assert.equal(lib.relativeTarget("lib/python3.14/site-packages/c.pem", `${lib.PREFIX}/etc/tls/cert.pem`), "../../../etc/tls/cert.pem");
  assert.equal(lib.relativeTarget("bin/a", `${lib.PREFIX}/bin/git`), "git");
  assert.equal(lib.relativeTarget("bin/a", "/etc/passwd"), null);
  const kept = lib.liveLinks(
    [
      { path: "bin/b", target: "a" },
      { path: "bin/a", target: "../lib/x.js" },
      { path: "bin/mort", target: "../share/man/x" },
      { path: "bin/dehors", target: "../../etc" },
    ],
    ["lib/x.js"]
  );
  assert.deepEqual(kept.map((l) => l.path), ["bin/a", "bin/b"]);
});

test("bibliothèques manquantes : erreur pour un programme, alerte pour un module", () => {
  const natives = [
    { path: "bin/git", needed: ["libc.so", "libz.so.1"] },
    { path: "lib/libz.so.1.3", needed: ["libm.so"] },
    { path: "lib/python3.14/lib-dynload/_x.so", needed: ["libabsent.so"] },
  ];
  const ok = lib.checkNeeded(natives, [{ path: "lib/libz.so.1", target: "libz.so.1.3" }]);
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.warnings.length, 1);
  assert.match(lib.checkNeeded(natives, []).missing[0], /libz\.so\.1 \(requise par bin\/git\)/);
});

test("manifeste : une ligne par élément, noms douteux refusés", () => {
  const text = lib.formatManifest({
    versions: [["git", "2.0"]],
    natives: [{ path: "bin/git", lib: "libgp_git_1.so" }],
    links: [{ path: "bin/g", target: "git" }],
    executables: ["bin/x"],
  });
  assert.equal(text, "V\tgit\t2.0\nN\tbin/git\tlibgp_git_1.so\nS\tbin/g\tgit\nX\tbin/x\n");
  assert.throws(() => lib.formatManifest({ versions: [], natives: [], links: [], executables: ["a\tb"] }), /inattendu/);
});
