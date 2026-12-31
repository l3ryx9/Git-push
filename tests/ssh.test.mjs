// Git sur SSH contre un vrai serveur OpenSSH local : GitSsh.java (le code de l'APK), ssh.ts et
// le moteur Git. Demande javac, sshd et la bibliothèque JSch (JSCH_JAR=…) ; sinon : ignoré.
// Seul le pont Kotlin n'est pas couvert ici.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { commit, git, startGitServer } from "./helpers/git-server.mjs";
import { useProjectSources } from "./helpers/register.mjs";

useProjectSources({
  "@react-native-async-storage/async-storage": "./async-storage.mjs",
  "@/utils/secrets": "./secrets.mjs",
  "@/utils/accounts": "./accounts.mjs",
});

function findJar(dir) {
  if (!existsSync(dir)) return undefined;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const found = findJar(full);
      if (found) return found;
    } else if (/^jsch-.*\.jar$/.test(e.name) && !/sources|javadoc/.test(e.name)) return full;
  }
}

const jar = process.env.JSCH_JAR || findJar(path.join(homedir(), ".gradle/caches/modules-2/files-2.1/com.github.mwiede"));
const SSHD = "/usr/sbin/sshd";
const has = (bin) => {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const skip = !jar ? "JSch introuvable (JSCH_JAR)" : !existsSync(SSHD) ? "sshd absent" : !has("javac") ? "javac absent" : false;

const sshPure = await import("../utils/git/sshPure.ts");

test("adresses SSH : formes acceptées et refusées", () => {
  const p = sshPure.parseSshUrl;
  assert.deepEqual(p("git@GitHub.com:moi/depot.git"), { user: "git", host: "github.com", port: 22, path: "moi/depot.git" });
  assert.deepEqual(p("ssh://git@exemple.fr:2222/srv/depot.git"), { user: "git", host: "exemple.fr", port: 2222, path: "/srv/depot.git" });
  assert.deepEqual(p("ssh://exemple.fr/~moi/depot.git"), { user: "git", host: "exemple.fr", port: 22, path: "~moi/depot.git" });
  for (const bad of [
    "https://github.com/moi/depot.git",
    "github.com/moi/depot",
    "git@github.com:",
    "git@github.com:-oProxyCommand=x",
    "-x@github.com:moi/depot",
    "git@-hote:depot",
    "ssh://git@exemple.fr:99999/depot",
    "git@exemple.fr:depot\nrm -rf /",
    "ssh://git@exemple.fr/",
  ]) assert.equal(p(bad), null, bad);
  assert.equal(sshPure.sshCommand("git-upload-pack", "a'; rm -rf /; '"), "git-upload-pack 'a'\\''; rm -rf /; '\\'''");
  assert.equal(sshPure.webUrlOf("git@github.com:moi/depot.git"), "https://github.com/moi/depot.git");
});

test("liste des dépôts : « utilisateur@ » d'une adresse SSH n'est pas un identifiant à retirer", async () => {
  const store = await import("../utils/git/store.ts");
  assert.deepEqual(store.splitUrlCredentials("ssh://moi@hote/depot.git"), { url: "ssh://moi@hote/depot.git" });
  assert.equal(store.repoNameFromUrl("git@hote:depot.git"), "depot");
  assert.equal(store.repoNameFromUrl("https://github.com/moi/depot.git"), "depot");
});

test("clone, fetch, push et refus sur un vrai serveur SSH", { skip, timeout: 180_000 }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "gitpush-ssh-"));
  const classes = path.join(root, "classes");
  mkdirSync(classes);
  const env = { ...process.env, JAVA_TOOL_OPTIONS: "", _JAVA_OPTIONS: "" };
  const src = "modules/gitcrush-native/android/src/main/java/expo/modules/gitcrushnative/GitSsh.java";
  execFileSync("javac", ["-cp", jar, "-d", classes, src, "tests/native/GitSshCli.java"], { env, stdio: "pipe" });

  const java = (args, input) =>
    new Promise((ok, ko) => {
      const child = spawn("java", ["-cp", `${jar}:${classes}`, "GitSshCli", ...args], { env });
      const out = [];
      let err = "";
      child.stdout.on("data", (d) => out.push(d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (status) => {
        if (status === 0) return ok(Buffer.concat(out));
        const m = /SSHCODE=(\w+) ?(.*)/.exec(err);
        ko(Object.assign(new Error(m?.[2] || err), { code: m?.[1] ?? "SshCliFailed" }));
      });
      child.stdin.end(input ?? "");
    });

  // Le module natif de l'APK, remplacé par le même code Java lancé en ligne de commande.
  const { Native } = await import("./helpers/native.mjs");
  let keys = 0;
  Object.assign(Native, {
    async sshGenerateKey(comment) {
      const [priv, pub] = (await java(["keygen", comment])).toString().trim().split("\n");
      return { privateKey: Buffer.from(priv, "base64").toString("ascii"), publicKey: pub };
    },
    async sshHostKey(host, port) {
      const [key, type, fingerprint] = (await java(["hostkey", host, String(port)])).toString().trim().split("\n");
      return { key, type, fingerprint };
    },
    async sshExec(host, port, user, privateKey, serverKey, command, request) {
      const file = path.join(root, `cle-${++keys}`);
      writeFileSync(file, privateKey, { mode: 0o600 });
      const args = ["exec", host, String(port), user, file, serverKey, command, request === null ? "-" : "+"];
      return (await java(args, request === null ? undefined : Buffer.from(request, "base64"))).toString("base64");
    },
  });

  // Serveur OpenSSH jetable, à l'écoute de cette machine seulement.
  const keygen = (file) => execFileSync("ssh-keygen", ["-q", "-t", "ecdsa", "-b", "256", "-N", "", "-f", file]);
  const hostKey = path.join(root, "cle-serveur");
  keygen(hostKey);
  const authorized = path.join(root, "authorized_keys");
  writeFileSync(authorized, "");
  chmodSync(authorized, 0o600);
  const port = await new Promise((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
  mkdirSync("/run/sshd", { recursive: true });
  const config = path.join(root, "sshd_config");
  writeFileSync(
    config,
    [
      `Port ${port}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${hostKey}`,
      `AuthorizedKeysFile ${authorized}`,
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "PubkeyAuthentication yes",
      "PermitRootLogin prohibit-password",
      "StrictModes no",
      "UsePAM no",
      `PidFile ${path.join(root, "sshd.pid")}`,
      "",
    ].join("\n")
  );
  const sshd = spawn(SSHD, ["-D", "-f", config, "-E", path.join(root, "sshd.log")], { stdio: "ignore" });
  const server = await startGitServer();
  after(() => {
    sshd.kill();
    server.close();
  });
  await new Promise((ok) => setTimeout(ok, 800));

  const ssh = await import("../utils/git/ssh.ts");
  const engine = await import("../utils/git/engine.ts");
  const { name, bare } = server.create({ "a.txt": "un\n" });
  const user = userInfo().username;
  const url = `ssh://${user}@127.0.0.1:${port}${bare}`;
  const phone = path.join(root, "telephone");
  const ctx = { dir: phone, creds: null, author: { name: "t", email: "t@t" }, remote: "origin", ssh: ssh.runSsh };
  const clone = (dir) => engine.cloneRepo({ ...ctx, dir }, url, {});
  const code = (c) => (e) => e.code === c || assert.fail(`${c} attendu, reçu ${e.code} ${e.message}`);

  await t.test("sans clé : refus", async () => {
    await assert.rejects(clone(path.join(root, "a")), code("SshNoKey"));
  });

  const publicKey = await ssh.createKey("test");
  assert.match(publicKey, /^ecdsa-sha2-nistp256 /);
  await assert.rejects(ssh.createKey(), code("SshKeyExists"));

  await t.test("serveur inconnu et non confirmé : refus, rien d'enregistré", async () => {
    await assert.rejects(clone(path.join(root, "b")), code("SshHostRefused"));
    ssh.setHostConfirmer(async () => false);
    await assert.rejects(clone(path.join(root, "c")), code("SshHostRefused"));
    assert.deepEqual(await ssh.knownHosts(), []);
  });

  const asked = [];
  ssh.setHostConfirmer(async (info) => (asked.push(info), true));

  await t.test("clé non autorisée par le serveur : refus", async () => {
    await assert.rejects(clone(path.join(root, "d")), code("SshAuth"));
  });
  writeFileSync(authorized, `${publicKey}\n`);

  await t.test("empreinte identique à celle de ssh-keygen", () => {
    const expected = execFileSync("ssh-keygen", ["-lf", `${hostKey}.pub`], { encoding: "utf8" }).split(" ")[1];
    assert.equal(asked[0].fingerprint, expected);
    assert.equal(asked[0].type, "ecdsa-sha2-nistp256");
  });

  await t.test("clone : contenu complet et vraie adresse enregistrée", async () => {
    await clone(phone);
    assert.equal(readFileSync(path.join(phone, "a.txt"), "utf8"), "un\n");
    assert.equal(git(phone, "remote", "get-url", "origin").trim(), url);
    git(phone, "fsck", "--full");
  });

  await t.test("push : le serveur reçoit le commit", async () => {
    commit(phone, { "b.txt": "deux\n".repeat(20_000) }, "depuis le téléphone");
    await engine.pushRemote(ctx, "main");
    assert.equal(git(bare, "rev-parse", "main").trim(), git(phone, "rev-parse", "HEAD").trim());
    git(bare, "fsck", "--full");
  });

  await t.test("fetch : un commit fait ailleurs arrive", async () => {
    const other = path.join(root, "ailleurs");
    execFileSync("git", ["clone", "-q", bare, other]);
    commit(other, { "c.txt": "trois\n" }, "ailleurs");
    git(other, "push", "-q", "origin", "main");
    await engine.fetchRemote(ctx);
    assert.equal(git(phone, "rev-parse", "refs/remotes/origin/main").trim(), git(other, "rev-parse", "HEAD").trim());
    git(phone, "fsck", "--full");
  });

  await t.test("push refusé si le serveur a avancé", async () => {
    commit(phone, { "d.txt": "quatre\n" }, "en retard");
    await assert.rejects(engine.pushRemote(ctx, "main"), (e) => /PushRejected|NotFastForward/.test(e.code) || assert.fail(e.code));
  });

  await t.test("suppression d'une branche distante", async () => {
    git(bare, "branch", "essai", "main");
    await engine.fetchRemote(ctx);
    await engine.pushRemote(ctx, "essai", { remote: "origin", delete: true });
    assert.equal(git(bare, "branch", "--list", "essai").trim(), "");
  });

  await t.test("dépôt inexistant : message du serveur, sans écraser quoi que ce soit", async () => {
    await assert.rejects(engine.cloneRepo({ ...ctx, dir: path.join(root, "e") }, `${url}-absent`, {}), code("SshRemote"));
  });

  await t.test("clé du serveur changée : refus, jamais de nouvelle question", async () => {
    const other = path.join(root, "autre-cle");
    keygen(other);
    const [info] = await ssh.knownHosts();
    const vault = await import("./helpers/secrets.mjs");
    const id = `gitpush.ssh.host.${info.host}_${info.port}`;
    const fake = { ...JSON.parse(await vault.getSecret(id)), key: readFileSync(`${other}.pub`, "utf8").split(" ")[1] };
    await vault.setSecret(id, JSON.stringify(fake));
    const before = asked.length;
    await assert.rejects(engine.fetchRemote(ctx), code("SshHostKey"));
    assert.equal(asked.length, before);
    await ssh.forgetHost(info.host, info.port);
    await engine.fetchRemote(ctx);
    assert.equal(asked.length, before + 1);
  });

  await t.test("serveur éteint : erreur réseau", async () => {
    sshd.kill();
    await new Promise((ok) => setTimeout(ok, 500));
    await assert.rejects(engine.fetchRemote(ctx), (e) => e.code === "SshNetwork" && engine.isNetworkError(e));
  });
});
