// Vrai serveur Git local (git http-backend) pour les tests de synchronisation.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

export const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "push.negotiate=false", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });

export async function startGitServer() {
  const root = mkdtempSync(path.join(tmpdir(), "gitpush-test-"));
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const child = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: u.pathname,
        QUERY_STRING: u.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        REMOTE_USER: "t",
      },
    });
    req.pipe(child.stdin);
    const out = [];
    child.stdout.on("data", (d) => out.push(d));
    child.on("close", () => {
      const body = Buffer.concat(out);
      const split = body.indexOf("\r\n\r\n");
      const headers = {};
      let status = 200;
      for (const line of body.subarray(0, split).toString().split("\r\n")) {
        const at = line.indexOf(":");
        const name = line.slice(0, at);
        const value = line.slice(at + 1).trim();
        if (name.toLowerCase() === "status") status = parseInt(value, 10);
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      res.end(body.subarray(split + 4));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  let n = 0;

  return {
    root,
    close: () => server.close(),
    /** Un dépôt « serveur » et sa copie « téléphone », avec un premier commit commun. */
    create(files) {
      const name = `depot${++n}`;
      const bare = path.join(root, `${name}.git`);
      const dir = path.join(root, `${name}-telephone`);
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
      git(bare, "config", "http.receivepack", "true");
      execFileSync("git", ["init", "-q", "-b", "main", dir]);
      git(dir, "config", "core.autocrlf", "false");
      git(dir, "remote", "add", "origin", `http://127.0.0.1:${server.address().port}/${name}.git`);
      commit(dir, files, "base");
      git(dir, "push", "-q", bare, "main");
      git(dir, "update-ref", "refs/remotes/origin/main", "main");
      return { name, bare, dir };
    },
    /** Commit fait par « quelqu'un d'autre » et poussé sur le serveur. */
    pushFromElsewhere(bare, files) {
      const other = mkdtempSync(path.join(root, "autre-"));
      execFileSync("git", ["clone", "-q", bare, other]);
      commit(other, files, "serveur");
      git(other, "push", "-q", "origin", "main");
    },
  };
}

export function commit(dir, files, message) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
}
export function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
}
export const read = (dir, name) => readFileSync(path.join(dir, name), "utf8");
/** Contenu d'un fichier dans le dernier commit du serveur. */
export const onServer = (bare, name) => git(bare, "show", `main:${name}`);
export const context = (dir) => ({ dir, creds: null, author: { name: "t", email: "t@t" }, remote: "origin", credHosts: [] });
