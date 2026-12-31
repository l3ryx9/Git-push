// Protections des données, recherche / remplacement, détection de secrets, tableau de bord.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import colors from "../constants/colors.ts";
import { GIT_I18N } from "../constants/i18nGit.ts";
import { findSecrets, isBlockingSecret } from "../utils/ai/pure.ts";
import * as safety from "../utils/git/safetyPure.ts";
import { dashboardOrder, dashboardTotals, repoAlerts } from "../utils/homePure.ts";
import { excerpt, findMatches, replaceEvery, replaceMatch } from "../utils/textSearch.ts";

test("bit exécutable : seul un 755 redevenu 644 est restauré", () => {
  assert.equal(safety.lostExecutableBit(safety.MODE_EXEC, safety.MODE_FILE), true);
  assert.equal(safety.lostExecutableBit(safety.MODE_FILE, safety.MODE_FILE), false);
  assert.equal(safety.lostExecutableBit(safety.MODE_EXEC, safety.MODE_EXEC), false);
});

test("fichiers d'état Git reconnus (écriture protégée)", () => {
  for (const p of ["/r/.git/index", "/r/.git/HEAD", "/r/.git/config", "/r/.git/packed-refs", "/r/.git/refs/heads/main"]) assert.ok(safety.isGitStatePath(p), p);
  for (const p of ["/r/index", "/r/.git/objects/ab/cdef", "/r/src/config", "/r/.gitignore"]) assert.ok(!safety.isGitStatePath(p), p);
  assert.equal(safety.gitDirOf("/r/.git/refs/heads/main"), "/r/.git");
  assert.equal(safety.gitDirOf("/r/a.txt"), null);
});

test("suppression massive : bloque un dossier vidé, pas une suppression ordinaire", () => {
  assert.ok(safety.isMassDeletion(3, 3));
  assert.ok(safety.isMassDeletion(100, 95));
  assert.ok(!safety.isMassDeletion(100, 40));
  assert.ok(!safety.isMassDeletion(2, 2));
  assert.ok(!safety.isMassDeletion(0, 0));
});

test("chevauchement, décompte plafonné et noms de tags", () => {
  assert.deepEqual(safety.overlapPaths(["b", "a", "c"], ["c", "a"]), ["a", "c"]);
  assert.ok(safety.isCappedCount(150, 150, 150));
  assert.ok(!safety.isCappedCount(3, 150, 150));
  assert.equal(safety.formatCount(150, true), "150+");
  assert.equal(safety.formatCount(-1), "?");
  for (const ok of ["v1.0.0", "release/2", "é-final"]) assert.ok(safety.isValidRefName(ok), ok);
  for (const bad of ["", "a b", "-x", "a..b", "x.lock", "a/", "v:1", "@"]) assert.ok(!safety.isValidRefName(bad), bad);
});

test("regex coûteuses refusées, regex courantes acceptées", () => {
  for (const bad of ["(a+)+$", "(a|aa)*b", "(\\d+\\s?)*$", "((ab)*c)+", "a".repeat(201)]) assert.ok(safety.isRiskyRegex(bad), bad);
  for (const ok of ["function\\s+\\w+", "(foo|bar)", "import .* from", "[(+*]+", "\\(a+\\)+", "(ab)+"]) assert.ok(!safety.isRiskyRegex(ok), ok);
});

test("http:// public refusé, réseau local autorisé", () => {
  assert.ok(safety.isCleartextPublic("http://git.example.com"));
  for (const u of ["https://git.example.com", "http://192.168.1.4:3000", "http://10.0.0.2", "http://localhost", "http://nas.local", "http://box.ts.net"]) {
    assert.ok(!safety.isCleartextPublic(u), u);
  }
});

test("journal des synchronisations : plafond par dépôt", () => {
  let log = [];
  for (let i = 0; i < 40; i++) log = safety.appendSyncEntry(log, { repo: "a", at: i, ok: true, reason: "manual" });
  log = safety.appendSyncEntry(log, { repo: "b", at: 99, ok: false, reason: "retry" });
  assert.equal(log.filter((e) => e.repo === "a").length, 30);
  assert.equal(log[0].repo, "b");
  assert.equal(log[1].at, 39);
});

test("recherche littérale et remplacement", () => {
  const text = "a.b axb\nA.B";
  assert.equal(findMatches(text, "a.b").length, 2);
  assert.equal(findMatches(text, "a.b", true).length, 1);
  assert.equal(findMatches(text, "").length, 0);
  assert.equal(replaceMatch(text, findMatches(text, "a.b")[1], "z"), "a.b axb\nz");
  assert.deepEqual(replaceEvery(text, "a.b", "$&", true), { text: "$& axb\nA.B", count: 1 });
  assert.ok(excerpt(`${"x".repeat(300)}cible`, 300).includes("cible"));
});

test("secrets : repérés sans jamais renvoyer leur valeur, gabarits ignorés", () => {
  const token = `ghp_${"A1b2C3d4".repeat(5)}`;
  const hits = findSecrets(`ligne 1\nconst t = "${token}";`);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "GITHUB");
  assert.equal(hits[0].line, 2);
  assert.ok(!JSON.stringify(hits).includes(token));
  assert.ok(isBlockingSecret("GITHUB"));
  assert.ok(!isBlockingSecret("ENV"));
  assert.deepEqual(findSecrets("API_KEY=your_api_key_here"), []);
});

test("chaque catégorie de secret, motif de synchro et alerte a un libellé fr et en", () => {
  const kinds = ["FILE", "PRIVATE_KEY", "GITHUB", "GITLAB", "ANTHROPIC", "OPENAI", "GOOGLE", "AWS", "SLACK", "URL_PASSWORD", "AUTH_HEADER", "ENV"];
  const reasons = ["manual", "open", "close", "schedule", "retry", "intent", "tile", "widget", "watch"];
  const keys = [
    ...kinds.map((k) => `g.secrets.kind.${k}`),
    ...reasons.map((k) => `g.history.reason.${k}`),
    ...["conflict", "failed", "offline", "behind"].map((k) => `g.dash.alert.${k}`),
    ...["undo", "tag", "delete", "sync"].map((k) => `g.op.${k}`),
  ];
  for (const lang of ["fr", "en"]) for (const k of keys) assert.ok(GIT_I18N[lang][k], `${lang} ${k}`);
});

test("tableau de bord : alertes, totaux et ordre", () => {
  const list = [
    { id: "a", name: "a", lastOpenedAt: 5 },
    { id: "b", name: "b", merge: { conflicts: ["x"], resolved: [] } },
    { id: "c", name: "c", lastSync: { at: 1, ok: false } },
  ];
  const stats = { a: { files: 2, ahead: 1, behind: 0, upstream: true }, c: { files: 0, ahead: -1, behind: 3, upstream: true } };
  assert.deepEqual(repoAlerts(list[2], stats.c), ["failed", "behind"]);
  assert.deepEqual(dashboardTotals(list, stats), { repos: 3, files: 2, ahead: 1, alerts: 2 });
  assert.deepEqual(dashboardOrder(list).map((c) => c.id), ["b", "c", "a"]);
});

// ─── Thème clair ──────────────────────────────────────────────────────────────

function luminance(hex) {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test("thème clair : mêmes jetons que le sombre et texte lisible (4,5:1)", () => {
  const L = colors.light;
  assert.deepEqual(Object.keys(L).sort(), Object.keys(colors.dark).sort());
  for (const k of ["foreground", "mutedForeground", "accent", "destructive", "success", "warning", "info", "ai", "violet", "cyan", "diffAdd", "diffDel"]) {
    for (const bg of [L.background, L.cardSolid]) assert.ok(contrast(L[k], bg) >= 4.5, `${k} sur ${bg} : ${contrast(L[k], bg).toFixed(2)}`);
  }
  assert.ok(contrast(L.primaryForeground, L.primary) >= 4.5);
  assert.ok(contrast(L.destructiveForeground, L.destructiveSolid) >= 4.5);
  assert.ok(contrast(L.aiForeground, L.ai) >= 4.5);
  assert.ok(contrast(L.diffAdd, L.diffAddBg) >= 4.5);
  assert.ok(contrast(L.diffDel, L.diffDelBg) >= 4.5);
  for (const k of ["codeComment", "codeString", "codeNumber", "codeKeyword"]) assert.ok(contrast(L[k], L.codeBg) >= 4.5, k);
});

test("les écrans suivent le thème : plus de palette sombre figée hors panneau console", () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of [...walk("app"), ...walk("components")]) {
    if (f.endsWith("MatrixPushProgress.tsx")) continue;
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /\bC\.[a-zA-Z]|colors\.dark\b/, f);
  }
});
