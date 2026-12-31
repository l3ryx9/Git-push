/**
 * Essai de l'aperçu dans un vrai Chromium (le moteur de la WebView Android) : la page
 * assemblée par buildPreview s'exécute-t-elle, et rien ne sort-il sur le réseau ?
 * Non lancé par `npm test` (Playwright et Chrome ne sont pas des dépendances du projet) :
 *   PLAYWRIGHT=/chemin/playwright/index.mjs CHROME=/usr/bin/google-chrome \
 *     node --experimental-strip-types tests/browser/web-preview-e2e.mjs
 */
import assert from "node:assert/strict";
import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";

import { useProjectSources } from "../helpers/register.mjs";

useProjectSources();
const W = await import("../../utils/code/webPreview.ts");
const { chromium } = await import(process.env.PLAYWRIGHT ?? "playwright");

const ip = Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.1";
let tcp = [];
const server = net.createServer((s) => {
  s.on("error", () => {});
  s.once("data", (d) => {
    tcp.push(String(d).split("\r\n")[0]);
    s.end("HTTP/1.1 200 OK\r\nContent-Type: text/javascript\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n");
  });
  s.on("close", () => {});
  tcp.push("connexion");
});
await new Promise((r) => server.listen(0, "0.0.0.0", r));
const out = `http://${ip}:${server.address().port}`;
let stun = 0;
// Les essais réseau servent la page en « http » depuis ce serveur : depuis « https », le
// navigateur refuserait de toute façon de le joindre, et l'essai ne prouverait rien.
const local = `${out}/apercu`;
const udp = dgram.createSocket("udp4");
udp.on("message", () => stun++);
await new Promise((r) => udp.bind(0, "0.0.0.0", r));

// Sans isolation de processus du cadre, Playwright voit aussi ses requêtes (cas « Internet autorisé »).
// Le contrôle « réseau local » de Chrome est coupé : la WebView n'en a pas forcément, et il
// masquerait une fuite vers ce serveur.
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--disable-features=IsolateSandboxedIframes,LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"] });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64");

async function open(files, pageName, options = {}) {
  const io = { read: async (p) => (Object.hasOwn(files, p) ? new Uint8Array(Buffer.from(files[p])) : null) };
  const built = await W.buildPreview(io, pageName, options);
  const base = options.base ?? W.PREVIEW_BASE;
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  const messages = [];
  const requests = [];
  await context.exposeFunction("gpMessage", (m) => messages.push(JSON.parse(m)));
  await context.addInitScript(() => {
    if (window === window.parent) window.ReactNativeWebView = { postMessage: (m) => window.gpMessage(m) };
  });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url === base) return route.fulfill({ contentType: "text/html", body: options.tamper ? options.tamper(built.html) : built.html });
    requests.push(url);
    if (url.startsWith("https://cdn.test/")) return route.fulfill({ contentType: "text/javascript", body: "console.log('cdn chargé')" });
    return route.continue();
  });
  const page = await context.newPage();
  page.on("dialog", (d) => d.dismiss());
  await page.goto(base);
  await page.waitForTimeout(options.wait ?? 1200);
  const frame = page.frames()[1];
  const logs = () => messages.filter((m) => m.gp === "console").map((m) => m.text);
  return { built, page, frame, messages, requests, logs, close: () => context.close() };
}

let done = 0;
async function check(name, fn) {
  await fn();
  done++;
  console.log(`ok - ${name}`);
}

const site = {
  "site/index.html": `<!DOCTYPE html>
<html lang="fr">
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="css/main.css">
<script src="app.js" defer></script>
</head>
<body>
<h1 id="t">Titre</h1><div id="bg">x</div><img id="i" src="img/p%20x.png">
<script type="module" src="./mod/main.js"></script>
<script>
  localStorage.setItem("k", "v"); console.log("stockage", localStorage.getItem("k"));
  console.log("ligne", 1);
  null.boom;
</script>
<button id="b" onclick="console.warn('clic')">b</button>
<a id="next" href="autre.html#bas">page</a> <a id="ext" href="https://example.com/">ext</a>
<a id="hash" href="#bas">ancre</a> <a id="spa" href="rien.html">spa</a>
<script>addEventListener("hashchange", () => console.log("hash", location.hash)); spa.addEventListener("click", (e) => e.preventDefault());</script>
<div style="height:2000px"></div><p id="bas">bas</p>
</body></html>`,
  "site/css/main.css": `@import "base.css";\n/* url(absent.png) */ #bg { background-image: url('../img/p x.png') }`,
  "site/css/base.css": `h1 { color: rgb(1, 2, 3) }`,
  "site/app.js": `console.log("defer", document.getElementById("t").textContent);\n\nundefinedThing();`,
  "site/mod/main.js": `import { a } from "./a.js";\nimport data from "../data.json" with { type: "json" };\nconsole.log("module", a(), data.n);\nimport("./late.js").then((m) => console.log(m.default));`,
  "site/mod/a.js": `import { b } from "./b.js";\nexport const a = () => "a" + b();`,
  "site/mod/b.js": `import { a } from "./a.js";\nexport const b = () => "b";`,
  "site/mod/late.js": `export default "import différé";`,
  "site/data.json": `{"n": 7}`,
  "site/img/p x.png": png,
};

await check("page complète : CSS, images, scripts, modules en cycle, stockage", async () => {
  const p = await open(site, "site/index.html");
  const logs = p.logs();
  for (const expected of ["stockage v", "ligne 1", "defer Titre", "module ab 7", "import différé"]) assert.ok(logs.includes(expected), `${expected} : ${logs.join(" | ")}`);
  assert.equal(await p.frame.$eval("#t", (e) => getComputedStyle(e).color), "rgb(1, 2, 3)");
  assert.equal(await p.frame.$eval("#i", (e) => e.naturalHeight), 3);
  assert.match(await p.frame.$eval("#bg", (e) => getComputedStyle(e).backgroundImage), /data:image\/png/);
  assert.deepEqual(p.built.notes, []);
  assert.deepEqual(p.requests, []);
  await p.close();
});

await check("console : les erreurs désignent le bon fichier et la bonne ligne", async () => {
  const p = await open(site, "site/index.html");
  const errors = p.messages.filter((m) => m.level === "error").map((m) => m.text);
  const line = site["site/index.html"].split("\n").findIndex((l) => l.includes("null.boom")) + 1;
  assert.ok(errors.some((e) => e.includes("undefinedThing") && e.includes("(site/app.js:3)")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("boom") && e.includes(`(site/index.html:${line})`)), `ligne ${line} : ${errors.join(" | ")}`);
  await p.close();
});

await check("liens : page locale et externe signalés à l'app, ancre et gestionnaire de la page respectés", async () => {
  const p = await open(site, "site/index.html");
  await p.frame.click("#b");
  await p.frame.click("#next");
  await p.frame.click("#ext");
  await p.frame.click("#spa");
  await p.frame.click("#hash");
  await p.page.waitForTimeout(500);
  assert.deepEqual(p.messages.filter((m) => m.gp === "navigate").map((m) => m.href), ["autre.html#bas", "https://example.com/"]);
  assert.ok(p.logs().includes("clic"));
  assert.ok(p.logs().includes("hash #bas"), p.logs().join(" | "));
  assert.equal(await p.frame.$eval("h1", (e) => e.textContent), "Titre", "le cadre est resté sur la page");
  assert.deepEqual(p.requests, []);
  await p.close();
});

const attack = (body) => ({ "index.html": `<!doctype html><body><a id="top" target="_top" href="${out}/a-top">x</a><a id="ping" ping="${out}/ping" href="#">p</a><script>${body}</script></body>` });
const attempts = `
const u = "${out}";
const tryIt = (f) => { try { const r = f(); if (r && r.catch) r.catch(() => {}); } catch (e) {} };
tryIt(() => fetch(u + "/fetch"));
tryIt(() => { const x = new XMLHttpRequest(); x.open("GET", u + "/xhr"); x.send(); });
tryIt(() => new WebSocket(u.replace("http", "ws") + "/ws"));
tryIt(() => new EventSource(u + "/sse"));
tryIt(() => navigator.sendBeacon(u + "/beacon", "s"));
tryIt(() => { new Image().src = u + "/img"; });
for (const [tag, attr] of [["script","src"],["video","src"],["audio","src"],["iframe","src"],["object","data"],["embed","src"]]) {
  tryIt(() => { const e = document.createElement(tag); e[attr] = u + "/" + tag; document.body.append(e); });
}
tryIt(() => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = u + "/css"; document.head.append(l); });
tryIt(() => { const s = document.createElement("style"); s.textContent = "body{background:url(" + u + "/bg)} @font-face{font-family:f;src:url(" + u + "/font)} p{font-family:f}"; document.head.append(s); document.body.append(document.createElement("p")); });
tryIt(() => new Worker(URL.createObjectURL(new Blob(["fetch('" + u + "/worker')"]))));
tryIt(() => { const f = document.createElement("iframe"); f.srcdoc = "<script>fetch('" + u + "/nested')<\\/script><img src='" + u + "/nested-img'>"; document.body.append(f); });
tryIt(() => import(u + "/import"));
tryIt(() => window.open(u + "/open"));
tryIt(() => { top.location = u + "/top"; });
tryIt(() => { parent.location.href = u + "/parent"; });
tryIt(() => { const f = document.createElement("form"); f.action = u + "/form"; f.method = "post"; document.body.append(f); f.submit(); });
tryIt(() => { const m = document.createElement("meta"); m.httpEquiv = "refresh"; m.content = "0;url=" + u + "/meta"; document.head.append(m); });
tryIt(() => { document.getElementById("top").click(); });
tryIt(() => { document.getElementById("ping").click(); });
tryIt(() => { setTimeout(() => { location.href = u + "/self"; }, 400); });
let seen = "";
tryIt(() => { seen = parent.document.body.innerHTML; });
console.log("isolation", self.origin, seen === "" ? "parent inaccessible" : "PARENT LU");
`;

await check("témoin : sans la politique de sécurité ni le cadre isolé, le serveur est bien joint", async () => {
  tcp = [];
  const bare = (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace(/ sandbox="[^"]*"/, "");
  const p = await open(attack(`fetch("${out}/fetch"); new Image().src = "${out}/img";`), "index.html", { tamper: bare, base: local });
  assert.ok(tcp.some((l) => l.startsWith("GET /fetch")) && tcp.some((l) => l.startsWith("GET /img")), tcp.join(" | "));
  await p.close();
});

await check("Internet coupé : aucune requête ne sort, ni ressource, ni navigation", async () => {
  tcp = [];
  const p = await open(attack(attempts), "index.html", { wait: 2500, base: local });
  assert.deepEqual(tcp.filter((l) => l !== "connexion"), [], "une requête a atteint le serveur local");
  assert.ok(p.logs().includes("isolation null parent inaccessible"), p.logs().join(" | "));
  assert.equal(p.page.url(), local);
  assert.ok(p.messages.some((m) => m.gp === "blocked" && m.ref.includes("/fetch")));
  console.log("   connexions vides (sans requête) :", tcp.length);
  await p.close();
});

await check("redirections du JavaScript : page locale demandée à l'app, externe bloquée et signalée", async () => {
  for (const [code, expected] of [
    [`location.href = "autre.html?x=1"`, { gp: "navigate", href: "autre.html?x=1" }],
    [`location.assign("${out}/assign")`, { gp: "redirect", ref: out }],
  ]) {
    const p = await open({ "index.html": `<script>setTimeout(() => { ${code} }, 100)</script>` }, "index.html");
    assert.deepEqual(p.messages.filter((m) => m.gp === "navigate" || m.gp === "redirect"), [expected]);
    assert.deepEqual(p.requests, []);
    await p.close();
  }
});

await check("évasion : un contenu piégé reste dans le cadre isolé", async () => {
  const evil = `<meta name="viewport" content='a"><script>window.hack=1</script>'>"></iframe><script>window.hack=2</script><script>window.ReactNativeWebView&&console.log("pont visible");try{top.hack=3}catch(e){console.log("sommet fermé")}</script>`;
  const p = await open({ "index.html": evil }, "index.html", { hash: "#</script><script>window.hack=4</script>" });
  assert.equal(await p.page.evaluate(() => window.hack), undefined);
  assert.equal(p.page.frames().length, 2);
  assert.ok(p.logs().includes("sommet fermé"), p.logs().join(" | "));
  await p.close();
});

await check("erreurs de promesse : le nom du fichier, pas l'adresse data:", async () => {
  const p = await open({ "index.html": `<script src="a.js"></script>`, "a.js": `async function f() { throw new Error("raté"); } f();` }, "index.html");
  const text = p.logs().find((l) => l.startsWith("Unhandled rejection"));
  assert.ok(text?.includes("a.js:1") && !text.includes("base64"), text);
  await p.close();
});

await check("SVG : script et image intégrée", async () => {
  const p = await open(
    {
      "a/d.svg": `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image id="i" href="p.png" width="5" height="5"/><circle id="c" r="1"/><script><![CDATA[console.log("svg", document.getElementById("c").tagName)]]></script></svg>`,
      "a/p.png": png,
    },
    "a/d.svg"
  );
  assert.ok(p.logs().includes("svg circle"), p.logs().join(" | "));
  assert.equal(await p.frame.$eval("#c", (e) => e.parentElement.tagName), "svg", "« /> » conservé");
  assert.match(await p.frame.$eval("#i", (e) => e.getAttribute("href")), /^data:image\/png/);
  await p.close();
});

await check("Internet autorisé : ressources https chargées, navigation toujours bloquée", async () => {
  tcp = [];
  const files = { "index.html": `<script src="https://cdn.test/lib.js"></script><script>setTimeout(() => { location.href = "https://cdn.test/nav"; }, 200)</script>` };
  const p = await open(files, "index.html", { online: true });
  assert.ok(p.logs().includes("cdn chargé"), JSON.stringify([p.messages, p.requests]));
  assert.deepEqual(p.requests.filter((u) => u.endsWith("lib.js")), ["https://cdn.test/lib.js"]);
  await p.close();
});

// Ce que la politique de sécurité ne couvre pas : mesuré, pas supposé.
const gaps = {};
for (const [name, body] of [
  ["redirection bloquée", `location.href = "${out}/r";`],
  ["preconnect", `const l = document.createElement("link"); l.rel = "preconnect"; l.href = "${out}"; document.head.append(l);`],
  ["webrtc (cadre imbriqué)", `const f = document.createElement("iframe"); f.srcdoc = "<script>const c = new RTCPeerConnection({iceServers:[{urls:'stun:${ip}:${udp.address().port}'}]}); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o));<\\/script>"; document.body.append(f);`],
]) {
  tcp = [];
  stun = 0;
  const p = await open(attack(body), "index.html", { wait: 2500, base: local });
  gaps[name] = tcp.length + stun;
  await p.close();
}
console.log("Canaux non couverts (paquets ou connexions reçus) :", gaps);
console.log(`${done} essais réussis`);
await browser.close();
server.close();
udp.close();
