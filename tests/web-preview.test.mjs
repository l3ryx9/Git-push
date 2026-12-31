import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { useProjectSources } from "./helpers/register.mjs";
import { GIT_I18N } from "../constants/i18nGit.ts";

useProjectSources();
const W = await import("../utils/code/webPreview.ts");

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** La page telle qu'elle est dans le cadre, adresses « data: » de texte décodées à la suite. */
const inside = (html) => {
  const inner = unescape(/ srcdoc="([^"]*)"/.exec(html)[1]);
  const decode = (s) => [...s.matchAll(/data:(?:text|application)\/[^,\s"')]*;base64,([A-Za-z0-9+/=]*)/g)].map((m) => Buffer.from(m[1], "base64").toString("utf8"));
  const all = [inner];
  for (let i = 0; i < all.length && i < 50; i++) all.push(...decode(all[i]));
  return { inner, all: all.join("\n") };
};

async function build(files, page = "index.html", options) {
  const reads = [];
  const io = {
    read: async (p) => {
      reads.push(p);
      const v = files[p];
      return v === undefined ? null : v === "refused" || v === "tooBig" ? v : new Uint8Array(Buffer.from(v));
    },
  };
  const out = await W.buildPreview(io, page, options);
  return { ...out, ...(out ? inside(out.html) : {}), reads };
}

test("aperçu : adresses relatives, et rien hors du dépôt, dans .git ou sensible", () => {
  const path = (ref, from = "site/sub/p.html", root = "site") => {
    const r = W.resolveRef(from, ref, root);
    return r.kind === "file" ? r.path : r.kind;
  };
  assert.equal(path("a.css"), "site/sub/a.css");
  assert.equal(path("../a.css?v=2#x"), "site/a.css");
  assert.equal(path("/a.css"), "site/a.css");
  assert.equal(path("dossier/"), "site/sub/dossier/index.html");
  assert.equal(path("a%20b.png"), "site/sub/a b.png");
  assert.equal(path("..\\a.js"), "site/a.js");
  for (const ref of ["../../../x", "%2e%2e/%2e%2e/%2e%2e/x", "..%2f..%2f..%2fx", "../../.git/config", ".GIT/config", "%2egit/HEAD", "../.env", "id_rsa", "k.pem", "credentials.json", "a%00.js"]) {
    assert.equal(path(ref), "refused", ref);
  }
  for (const ref of ["https://x/a", "HTTP://x", "//x/a", "\\\\x\\a", "file:///data/a", "content://a/b", "javascript:1"]) assert.equal(path(ref), "external", ref);
  for (const ref of ["", "#a", "data:,x", "blob:x", "?q=1"]) assert.equal(path(ref), "keep", ref);
});

test("aperçu : un lien symbolique ne sort pas du dépôt", () => {
  const root = "/data/data/app/files/repos/r";
  assert.ok(W.realInsideRepo(`${root}/a/b.js`, root));
  for (const real of ["/data/data/app/databases/RKStorage", `${root}-autre/a.js`, `${root}/.git/config`, `${root}/.env`, root]) {
    assert.ok(!W.realInsideRepo(real, root), real);
  }
});

test("aperçu : index.html le plus proche", async () => {
  const has = (...list) => async (p) => list.includes(p);
  assert.equal(await W.findPreviewPage("a/b/c.css", has("index.html", "a/index.html")), "a/index.html");
  assert.equal(await W.findPreviewPage("a/b/c.js", has("index.html")), "index.html");
  assert.equal(await W.findPreviewPage("a/p.html", has("a/p.html", "index.html")), "a/p.html");
  assert.equal(await W.findPreviewPage("a/d.svg", has("a/d.svg")), "a/d.svg");
  assert.equal(await W.findPreviewPage("a/c.css", has()), null);
  assert.ok(W.isPreviewable("x.HTML") && W.isPreviewable("a/x.mjs"));
  assert.ok(!W.isPreviewable("x.ts") && !W.isPreviewable(".git/a.js"));
});

test("aperçu : cadre isolé sans origine, réseau coupé par défaut", async () => {
  const off = await build({ "index.html": "<p>x</p>" });
  assert.match(off.html, / sandbox="allow-scripts allow-forms allow-modals" /);
  assert.doesNotMatch(off.html, /allow-same-origin|allow-top-navigation|allow-popups|allow-downloads/);
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(off.html)[1];
  for (const rule of ["default-src 'none'", "frame-src 'none'", "form-action 'none'", "object-src 'none'", "base-uri 'none'"]) assert.ok(csp.includes(rule), rule);
  assert.doesNotMatch(csp, /https?:|wss?:|\*/);
  const on = await build({ "index.html": "<p>x</p>" }, "index.html", { online: true });
  assert.ok(on.html.includes("connect-src data: blob: https: wss:"));
  assert.ok(on.html.includes("frame-src 'none'"));
});

test("aperçu : le contenu du dépôt ne peut pas sortir du cadre isolé", async () => {
  const evil = `"></iframe><script>parent.hack=1</script><meta name="viewport" content='a"><script>hack()</script>'>`;
  const out = await build({ "index.html": evil }, "index.html", { hash: "#</script><script>hack2()" });
  const outside = out.html.replace(/ srcdoc="[^"]*"/, "");
  assert.doesNotMatch(outside.replace(/="[^"]*"/g, ""), /hack\(|parent\.hack/);
  assert.equal(outside.match(/<iframe/g).length, 1);
  assert.ok(outside.includes('content="a&quot;><script>hack()</script>"'), "le viewport reste dans son attribut");
  assert.doesNotMatch(out.inner, /<script>hack2/);
});

test("aperçu : styles, scripts et images intégrés ; saisies servies par la lecture", async () => {
  const out = await build({
    "index.html": `<!doctype html><link rel=stylesheet href="s.css" media="screen"><img src="i.png" srcset="i.png 2x"><div style="background:url(i.png)"></div><script src="a.js" defer></script>`,
    "s.css": `@import "t.css" print; /* url(.env) */ a::after{content:"url(.env)"}`,
    "t.css": `b{color:red}`,
    "a.js": `console.log("texte enregistré ou saisi")`,
    "i.png": "PNG",
    ".env": "SECRET=1",
  });
  assert.match(out.inner, /<style media="screen">@media print\{b\{color:red\}\} \/\* url\(\.env\) \*\/ a::after\{content:"url\(\.env\)"\}<\/style>/);
  assert.equal(out.inner.match(/data:image\/png;base64/g).length, 3);
  assert.match(out.inner, /<script defer src="data:text\/javascript;charset=utf-8;name=a\.js;base64,/);
  assert.ok(out.all.includes("texte enregistré ou saisi"));
  assert.ok(out.inner.startsWith("<!doctype html><script>"), "le guet des erreurs passe avant la page");
  assert.deepEqual(out.notes, []);
  assert.deepEqual(out.used.sort(), ["a.js", "i.png", "index.html", "s.css", "t.css"]);
});

test("aperçu : .git, fichiers sensibles et sorties du dépôt ne sont jamais lus", async () => {
  const out = await build({
    "index.html": `<script src=".git/config"></script><img src=".env"><link rel="stylesheet" href="../x.css"><style>a{background:url(%2egit/HEAD)}</style><script type="module">import "./.git/hooks/x.js"; import k from "./secrets.json" with {type:"json"};</script><img src="lien.png">`,
    ".env": "SECRET=1",
    ".git/config": "SECRET=2",
    "secrets.json": "SECRET=3",
    "lien.png": "refused",
  });
  assert.doesNotMatch(out.all, /SECRET=/);
  assert.deepEqual(out.reads, ["index.html", "lien.png"]);
  assert.equal(out.notes.filter((n) => n.kind === "refused").length, 7);
});

test("aperçu : externe retiré hors ligne, gardé si Internet est autorisé ; balises à effet réseau retirées", async () => {
  const files = {
    "index.html": `<head><link rel="preconnect" href="https://a.test"><link rel="dns-prefetch" href="//b.test"><meta http-equiv="refresh" content="0;url=https://c.test"><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://d.test/"></head><script src="https://cdn.test/l.js"></script><link rel="stylesheet" href="https://f.test/s.css"><img src="http://e.test/i.png">`,
  };
  const off = await build(files);
  assert.doesNotMatch(off.inner.replace(/<script>[\s\S]*?<\/script>/, ""), /https?:\/\/|\.test/);
  assert.equal(off.notes.filter((n) => n.kind === "external").length, 3);
  const on = await build(files, "index.html", { online: true });
  assert.match(on.inner, /src="https:\/\/cdn\.test\/l\.js"/);
  assert.match(on.inner, /href="https:\/\/f\.test\/s\.css"/);
  assert.doesNotMatch(on.inner, /a\.test|b\.test|c\.test|d\.test|e\.test|default-src \*/);
});

test("aperçu : fichier manquant ou trop gros signalé, taille totale bornée", async () => {
  const big = "x".repeat(W.MAX_ASSET + 1);
  const many = Object.fromEntries([..."abcdef"].map((n) => [`${n}.png`, "x".repeat(W.MAX_ASSET)]));
  const out = await build({ "index.html": `<img src="absent.png"><img src="gros.png"><img src="enorme.png">${Object.keys(many).map((f) => `<img src="${f}">`).join("")}`, "gros.png": big, "enorme.png": "tooBig", ...many });
  assert.deepEqual(out.notes.slice(0, 3), [{ kind: "missing", ref: "absent.png" }, { kind: "tooBig", ref: "gros.png" }, { kind: "tooBig", ref: "enorme.png" }]);
  assert.ok(out.used.filter((f) => f.endsWith(".png")).length < 6);
  assert.ok(out.inner.length < W.MAX_TOTAL * 1.5);
  assert.equal((await build({}, "index.html")).html, undefined);
});

test("aperçu : modules en cycle, chemins « / » depuis la racine du site ou du dépôt", async () => {
  const out = await build(
    {
      "web/index.html": `<script type="module" src="/m.js"></script><img src="/partage.png">`,
      "web/m.js": `export * from "./n.js"; import("./absent.js")`,
      "web/n.js": `import "./m.js"; export const n = 1;`,
      "partage.png": "PNG",
    },
    "web/index.html"
  );
  const map = JSON.parse(/<script type="importmap">([^<]*)</.exec(out.inner)[1]).imports;
  assert.deepEqual(Object.keys(map).sort(), ["@gp/web/m.js", "@gp/web/n.js"]);
  assert.ok(out.all.includes('export * from "@gp/web/n.js"'));
  assert.ok(out.used.includes("partage.png"));
  assert.deepEqual(out.notes, [{ kind: "missing", ref: "./absent.js" }]);
});

test("aperçu : messages de la page filtrés", () => {
  assert.deepEqual(W.parseMessage('{"gp":"console","level":"x","text":"a","autre":1}'), { gp: "console", level: "log", text: "a" });
  assert.equal(W.parseMessage(JSON.stringify({ gp: "console", level: "error", text: "a".repeat(5000) })).text.length, 2000);
  assert.deepEqual(W.parseMessage('{"gp":"navigate","href":"a.html"}'), { gp: "navigate", href: "a.html" });
  for (const raw of ["", "{", '"a"', "null", '{"gp":"push"}', '{"gp":"navigate","href":3}', "x".repeat(30000), 4]) assert.equal(W.parseMessage(raw), null);
});

test("aperçu : textes présents en français et en anglais, écran sans accès aux fichiers", () => {
  const screen = readFileSync(new URL("../app/repo/[id]/web-preview.tsx", import.meta.url), "utf8");
  const keys = [...screen.matchAll(/"(g\.web\.[\w.]+)"/g)].map((m) => m[1]);
  keys.push(...["missing", "external", "refused", "tooBig", "unsupported"].map((k) => `g.web.note.${k}`));
  for (const lang of ["fr", "en"]) for (const k of keys) assert.ok(GIT_I18N[lang][k], `${lang} ${k}`);
  for (const prop of ["allowFileAccess={false}", "allowFileAccessFromFileURLs={false}", "allowUniversalAccessFromFileURLs={false}", 'mixedContentMode="never"']) assert.ok(screen.includes(prop), prop);
});
