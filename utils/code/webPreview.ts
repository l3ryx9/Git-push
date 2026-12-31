/**
 * Aperçu HTML/CSS/JS : assemble une page du dépôt en un seul document autonome.
 *
 * La WebView ne reçoit qu'une chaîne : elle n'a accès à aucun fichier. Les ressources
 * locales sont lues ici (jamais .git, un fichier sensible ou hors du dépôt) puis intégrées
 * en « data: ». La page tourne dans un cadre isolé (origine opaque), sous une politique de
 * sécurité (CSP) qui coupe le réseau et interdit toute navigation du cadre.
 *
 * Module pur (sans React Native) : testé par `npm test`, et dans Chromium par
 * tests/browser/web-preview-e2e.mjs.
 */
import { Buffer } from "buffer";
import { isSensitiveFile } from "../git/securityPure";

/** Adresse factice du document : « .invalid » ne désigne jamais un serveur réel. */
export const PREVIEW_BASE = "https://preview.invalid/";
export const MAX_ASSET = 2 * 1024 * 1024;
export const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_LOGS = 500;

export type NoteKind = "missing" | "external" | "refused" | "tooBig" | "unsupported";
export type Note = { kind: NoteKind; ref: string };

const inGit = (path: string) => path.split("/").some((s) => s.toLowerCase() === ".git");
export const isAllowedPath = (path: string) => !!path && !path.includes("\0") && !inGit(path) && !isSensitiveFile(path);
export const isPage = (path: string) => /\.(html?|svg)$/i.test(path);
export const isPreviewable = (path: string) => /\.(html?|svg|css|m?js|cjs)$/i.test(path) && isAllowedPath(path);
export const dirOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** Chemin réel (liens symboliques résolus) : toujours dans le dépôt, hors .git et fichiers sensibles. */
export function realInsideRepo(realFile: string, realRoot: string): boolean {
  const root = `${realRoot.replace(/\/+$/, "")}/`;
  return realFile.startsWith(root) && isAllowedPath(realFile.slice(root.length));
}

/** La page elle-même, ou le index.html du dossier du fichier ou du plus proche au-dessus. */
export async function findPreviewPage(path: string, exists: (p: string) => Promise<boolean>): Promise<string | null> {
  if (isPage(path)) return (await exists(path)) ? path : null;
  const parts = path.split("/").slice(0, -1);
  for (;;) {
    for (const name of ["index.html", "index.htm"]) {
      const candidate = [...parts, name].join("/");
      if (await exists(candidate)) return candidate;
    }
    if (!parts.length) return null;
    parts.pop();
  }
}

export type Ref =
  | { kind: "file"; path: string; hash: string; rooted: boolean }
  | { kind: "keep" }
  | { kind: "external"; url: string }
  | { kind: "refused" };

/** Interprète une adresse écrite dans le fichier `from`. `webRoot` : dossier désigné par « / ». */
export function resolveRef(from: string, ref: string, webRoot = dirOf(from)): Ref {
  const url = ref.trim();
  if (!url || url.startsWith("#") || /^(data|blob):/i.test(url)) return { kind: "keep" };
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || /^[/\\]{2}/.test(url)) return { kind: "external", url };
  const hashAt = url.indexOf("#");
  let path = url.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* « % » isolé : le nom est pris tel quel */
  }
  path = path.replace(/\\/g, "/");
  if (!path) return { kind: "keep" };
  const rooted = path.startsWith("/");
  const base = rooted ? webRoot : dirOf(from);
  const out = base ? base.split("/") : [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment !== "..") out.push(segment);
    else if (!out.length) return { kind: "refused" };
    else out.pop();
  }
  if (path.endsWith("/") || !out.length) out.push("index.html");
  const joined = out.join("/");
  return isAllowedPath(joined) ? { kind: "file", path: joined, hash: hashAt < 0 ? "" : url.slice(hashAt), rooted } : { kind: "refused" };
}

export type PreviewIo = {
  /** Contenu d'un fichier (chemin relatif au dépôt). null : absent. */
  read(path: string): Promise<Uint8Array | "refused" | "tooBig" | null>;
};

type Ctx = {
  io: PreviewIo;
  page: string;
  webRoot: string;
  online: boolean;
  notes: Note[];
  used: Set<string>;
  total: number;
  cache: Map<string, Uint8Array | null>;
  /** Modules JavaScript : « @gp/chemin » → adresse data: (carte d'importation). */
  modules: Record<string, string>;
};

function note(ctx: Ctx, kind: NoteKind, ref: string) {
  const short = ref.slice(0, 200);
  if (!ctx.notes.some((n) => n.kind === kind && n.ref === short)) ctx.notes.push({ kind, ref: short });
}

async function readAsset(ctx: Ctx, path: string, ref: string): Promise<Uint8Array | null> {
  const known = ctx.cache.get(path);
  if (known !== undefined) {
    if (known) ctx.total += known.length;
    if (ctx.total > MAX_TOTAL) {
      note(ctx, "tooBig", ref);
      return null;
    }
    return known;
  }
  const got = await ctx.io.read(path).catch(() => null);
  let bytes: Uint8Array | null = null;
  if (got === "refused" || got === "tooBig") note(ctx, got, ref);
  else if (!got) return null; // absent : l'appelant peut essayer un autre dossier
  else if (got.length > MAX_ASSET || ctx.total + got.length > MAX_TOTAL) note(ctx, "tooBig", ref);
  else {
    bytes = got;
    ctx.total += got.length;
    ctx.used.add(path);
  }
  ctx.cache.set(path, bytes);
  return bytes;
}

type Loaded = { path: string; bytes: Uint8Array } | "keep" | "drop";

/** Ressource citée par `from` : à intégrer, à laisser telle quelle, ou à retirer. */
async function load(ctx: Ctx, from: string, ref: string): Promise<Loaded> {
  const target = resolveRef(from, ref, ctx.webRoot);
  if (target.kind === "keep") return "keep";
  if (target.kind === "external") {
    if (ctx.online && /^(https:)?\/\//i.test(target.url)) return "keep";
    note(ctx, "external", ref);
    return "drop";
  }
  if (target.kind === "refused") {
    note(ctx, "refused", ref);
    return "drop";
  }
  const candidates = [target.path];
  // « /chemin » : la racine du site peut aussi être la racine du dépôt.
  if (target.rooted && ctx.webRoot) {
    const atRepo = resolveRef(from, ref, "");
    if (atRepo.kind === "file") candidates.push(atRepo.path);
  }
  for (const path of candidates) {
    const bytes = await readAsset(ctx, path, ref);
    if (bytes) return { path, bytes };
    if (ctx.cache.has(path)) return "drop"; // refusé ou trop gros : déjà signalé
  }
  note(ctx, "missing", ref);
  return "drop";
}

const MIME: Record<string, string> = {
  js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript", json: "application/json", css: "text/css",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf",
  otf: "font/otf", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4", mp4: "video/mp4",
  webm: "video/webm", vtt: "text/vtt",
};
const mimeOf = (path: string) => MIME[(path.split(".").pop() ?? "").toLowerCase()] ?? "application/octet-stream";
const base64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
const utf8 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8").replace(/^\uFEFF/, "");

/** `name` sert à afficher « fichier:ligne » dans la console. */
function dataUrl(mime: string, content: Uint8Array | string, name?: string): string {
  const bytes = typeof content === "string" ? new Uint8Array(Buffer.from(content, "utf8")) : content;
  const params = (typeof content === "string" ? ";charset=utf-8" : "") + (name ? `;name=${encodeURIComponent(name)}` : "");
  return `data:${mime}${params};base64,${base64(bytes)}`;
}

async function replaceAsync(source: string, pattern: RegExp, fn: (m: RegExpExecArray) => Promise<string>): Promise<string> {
  const found: RegExpExecArray[] = [];
  const scan = new RegExp(pattern.source, pattern.flags);
  let m: RegExpExecArray | null;
  while ((m = scan.exec(source))) found.push(m);
  let out = "";
  let last = 0;
  for (const match of found) {
    out += source.slice(last, match.index) + (await fn(match));
    last = match.index + match[0].length;
  }
  return out + source.slice(last);
}

// Commentaires et chaînes sont reconnus pour ne rien réécrire à l'intérieur.
const CSS_TOKEN =
  /\/\*[\s\S]*?(?:\*\/|$)|@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?([^;]*);|url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/gi;

async function css(ctx: Ctx, from: string, source: string, seen: string[] = []): Promise<string> {
  return replaceAsync(source, CSS_TOKEN, async (m) => {
    const [all, , imported, media = "", quoted, single, bare] = m;
    if (imported !== undefined) {
      const got = await load(ctx, from, imported);
      if (got === "keep") return all;
      if (got === "drop" || seen.includes(got.path)) return "";
      const inner = await css(ctx, got.path, utf8(got.bytes), [...seen, got.path]);
      return media.trim() ? `@media ${media.trim()}{${inner}}` : inner;
    }
    const ref = quoted ?? single ?? bare;
    if (ref === undefined) return all;
    const got = await load(ctx, from, ref);
    if (got === "keep") return all;
    return got === "drop" ? 'url("data:,")' : `url("${dataUrl(mimeOf(got.path), got.bytes)}")`;
  });
}

const STATIC_IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])((?:\.{1,2})?\/[^"'\n]*)\2/g;
const DYNAMIC_IMPORT = /(\bimport\s*\(\s*)(["'])((?:\.{1,2})?\/[^"'\n]*)\2/g;

/** Réécrit les importations relatives : un module « data: » n'a pas de dossier. */
async function script(ctx: Ctx, from: string, code: string, isModule: boolean): Promise<string> {
  return replaceAsync(code, isModule ? STATIC_IMPORT : DYNAMIC_IMPORT, async (m) => {
    const [all, lead, quote, ref] = m;
    const key = await addModule(ctx, from, ref);
    return key ? `${lead}${quote}${key}${quote}` : all;
  });
}

async function addModule(ctx: Ctx, from: string, ref: string): Promise<string | null> {
  const got = await load(ctx, from, ref);
  if (got === "keep" || got === "drop") return null;
  const key = `@gp/${got.path}`;
  if (!(key in ctx.modules)) {
    ctx.modules[key] = ""; // posé d'avance : deux modules peuvent s'importer l'un l'autre
    const mime = mimeOf(got.path);
    ctx.modules[key] =
      mime === "text/javascript" || mime === "application/octet-stream"
        ? dataUrl("text/javascript", await script(ctx, got.path, utf8(got.bytes), true), got.path)
        : dataUrl(mime, got.bytes, got.path);
  }
  return key;
}

// ─── HTML ────────────────────────────────────────────────────────────────────

const ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*)`;
const HTML_TOKEN = new RegExp(
  `<!--[\\s\\S]*?(?:-->|$)|<(script|style|textarea|title)(?![\\w-])${ATTRS}>([\\s\\S]*?)(</\\1\\s*>|$)|<([a-zA-Z][^\\s/>]*)${ATTRS}>|</svg\\s*>`,
  "gi"
);

type Attr = { name: string; value: string | null };

const unescapeAttr = (v: string) =>
  v.replace(/&(amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, (all, e: string) => {
    const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
    if (e[0] !== "#") return named[e.toLowerCase()];
    const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

function parseAttrs(raw: string): Attr[] {
  const out: Attr[] = [];
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const value = m[2] ?? m[3] ?? m[4];
    out.push({ name: m[1].toLowerCase(), value: value === undefined ? null : unescapeAttr(value) });
  }
  return out;
}

// En SVG, « /> » compte : sans lui, la suite du dessin serait rangée dans l'élément.
const writeTag = (name: string, attrs: Attr[], selfClosing = false) =>
  `<${name}${attrs.map((a) => (a.value === null ? ` ${a.name}` : ` ${a.name}="${escapeAttr(a.value)}"`)).join("")}${selfClosing ? " /" : ""}>`;
const valueOf = (attrs: Attr[], name: string) => attrs.find((a) => a.name === name)?.value ?? null;
const without = (attrs: Attr[], ...names: string[]) => attrs.filter((a) => !names.includes(a.name));

const RESOURCES: Record<string, string[]> = {
  img: ["src"], source: ["src"], video: ["src", "poster"], audio: ["src"], track: ["src"],
  input: ["src"], image: ["href", "xlink:href"],
};
const JS_TYPES = ["", "text/javascript", "application/javascript", "module", "text/ecmascript", "application/ecmascript"];

/** Adresse intégrée, inchangée (null) ou à retirer (""). */
async function inline(ctx: Ctx, from: string, ref: string): Promise<string | null> {
  const got = await load(ctx, from, ref);
  if (got === "keep") return null;
  return got === "drop" ? "" : dataUrl(mimeOf(got.path), got.bytes);
}

async function srcset(ctx: Ctx, from: string, value: string): Promise<string> {
  if (/data:/i.test(value)) return value;
  const out: string[] = [];
  for (const entry of value.split(",")) {
    const [url, ...descriptor] = entry.trim().split(/\s+/);
    if (!url) continue;
    const next = await inline(ctx, from, url);
    if (next !== "") out.push([next ?? url, ...descriptor].join(" "));
  }
  return out.join(", ");
}

/** Attributs d'une balise ordinaire ; null : rien à changer. */
async function rewriteAttrs(ctx: Ctx, tag: string, attrs: Attr[]): Promise<Attr[] | null> {
  let changed = false;
  const out: Attr[] = [];
  for (const attr of attrs) {
    let value = attr.value;
    if (value !== null) {
      if (RESOURCES[tag]?.includes(attr.name)) value = (await inline(ctx, ctx.page, value)) ?? value;
      else if (attr.name === "srcset" && (tag === "img" || tag === "source")) value = await srcset(ctx, ctx.page, value);
      else if (attr.name === "style" && /url\(/i.test(value)) value = await css(ctx, ctx.page, value);
    }
    if (value !== attr.value) changed = true;
    if (value !== "" || attr.value === "") out.push({ name: attr.name, value });
  }
  return changed ? out : null;
}

async function link(ctx: Ctx, attrs: Attr[], original: string): Promise<string> {
  const rel = (valueOf(attrs, "rel") ?? "").toLowerCase().split(/\s+/);
  const href = valueOf(attrs, "href");
  if (rel.includes("stylesheet") && href) {
    const got = await load(ctx, ctx.page, href);
    if (got === "keep") return original;
    if (got === "drop" || rel.includes("alternate")) return "";
    const media = valueOf(attrs, "media");
    const content = (await css(ctx, got.path, utf8(got.bytes), [got.path])).replace(/<\/style/gi, "<\\/style");
    return `<style${media ? ` media="${escapeAttr(media)}"` : ""}>${content}</style>`;
  }
  // Icônes, manifeste, préchargement, préconnexion : sans effet dans l'aperçu, ou réseau.
  return "";
}

async function processHtml(ctx: Ctx, html: string): Promise<{ body: string; viewport: string | null }> {
  let viewport: string | null = null;
  let svgDepth = 0;
  const userMap: Record<string, string> = {};
  const body = await replaceAsync(html, HTML_TOKEN, async (m) => {
    const [all, rawName, rawAttrs = "", content = "", close = "", tagName, tagAttrs = ""] = m;
    if (rawName) {
      const name = rawName.toLowerCase();
      const attrs = parseAttrs(rawAttrs);
      if (name === "style") return `<style${rawAttrs}>${await css(ctx, ctx.page, content)}${close}`;
      // Dans un <svg>, les scripts restent tels quels (pas d'attribut « src » en SVG).
      if (name !== "script" || svgDepth) return all;
      const type = (valueOf(attrs, "type") ?? "").trim().toLowerCase();
      if (type === "importmap") {
        try {
          Object.assign(userMap, JSON.parse(content).imports);
        } catch {
          note(ctx, "unsupported", "importmap");
        }
        return "";
      }
      if (!JS_TYPES.includes(type)) return all;
      const isModule = type === "module";
      const src = valueOf(attrs, "src");
      let kept = without(attrs, "src", "integrity", "crossorigin");
      let url: string;
      if (src !== null) {
        const got = await load(ctx, ctx.page, src);
        if (got === "keep") return all;
        if (got === "drop") return "";
        const code = await script(ctx, got.path, utf8(got.bytes), isModule);
        url = dataUrl("text/javascript", code, got.path);
      } else {
        if (!content.trim()) return all;
        // Des lignes vides devant le code : les erreurs désignent la bonne ligne du HTML.
        const opening = m.index + rawName.length + rawAttrs.length + 2;
        const line = html.slice(0, opening).split("\n").length - 1;
        const code = await script(ctx, ctx.page, content, isModule);
        url = dataUrl("text/javascript", "\n".repeat(line) + code, ctx.page);
        // « defer » et « async » sont sans effet sur un script écrit dans la page.
        kept = without(kept, "defer", "async");
      }
      return `${writeTag("script", [...kept, { name: "src", value: url }])}</script>`;
    }
    if (!tagName) {
      if (/^<\/svg/i.test(all) && svgDepth) svgDepth--;
      return all;
    }
    const tag = tagName.toLowerCase();
    const attrs = parseAttrs(tagAttrs);
    const selfClosing = /\/\s*$/.test(tagAttrs);
    if (tag === "svg" && !selfClosing) svgDepth++;
    if (tag === "meta") {
      const equiv = (valueOf(attrs, "http-equiv") ?? "").toLowerCase();
      if ((valueOf(attrs, "name") ?? "").toLowerCase() === "viewport") viewport = valueOf(attrs, "content");
      if (equiv === "refresh" || equiv === "content-security-policy") {
        note(ctx, "unsupported", `<meta http-equiv="${equiv}">`);
        return "";
      }
      return all;
    }
    if (tag === "link") return link(ctx, attrs, all);
    if (tag === "base" || tag === "iframe" || tag === "object" || tag === "embed") {
      const ref = valueOf(attrs, "src") ?? valueOf(attrs, "data") ?? valueOf(attrs, "href");
      if (ref === null) return all;
      note(ctx, "unsupported", `<${tag}> ${ref}`);
      return writeTag(tag, without(attrs, "src", "data", "href"), selfClosing);
    }
    const next = await rewriteAttrs(ctx, tag, attrs);
    return next ? writeTag(tag, next, selfClosing) : all;
  });

  // Carte d'importation de la page : fusionnée avec la nôtre (les fichiers deviennent des modules).
  const imports: Record<string, string> = {};
  for (const [name, target] of Object.entries(userMap)) {
    if (typeof target !== "string") continue;
    if (/^(https?|data|blob):/i.test(target)) imports[name] = target;
    else {
      const key = await addModule(ctx, ctx.page, /^\.{0,2}\//.test(target) ? target : `./${target}`);
      if (key) imports[name] = ctx.modules[key];
    }
  }
  Object.assign(imports, ctx.modules);
  const map = Object.keys(imports).length
    ? `<script type="importmap">${JSON.stringify({ imports }).replace(/</g, "\\u003c")}</script>`
    : "";
  const doctype = /^\s*<!doctype[^>]*>/i.exec(body)?.[0] ?? "";
  return { body: `${doctype}__GP_PRELUDE__${map}${body.slice(doctype.length)}`, viewport };
}

/**
 * Exécuté dans le cadre avant la page : console, erreurs, stockage en mémoire, liens.
 * Écrit en texte : Hermes ne sait pas retrouver la source d'une fonction.
 */
const PRELUDE = `(function(){
var send=function(m){try{parent.postMessage(m,'*')}catch(e){}};
var count=0;
var log=function(m){if(count>${MAX_LOGS})return;if(++count>${MAX_LOGS}){send({gp:'full'});return}send(m)};
/* Les piles d'erreurs citent les adresses data: entières : remplacées par le nom du fichier. */
var clean=function(s){return String(s).replace(/data:[^,\\s]*?;name=([^;,]+)[^,\\s]*,[A-Za-z0-9+\\/=]*/g,function(_,n){return decodeURIComponent(n)})};
var text=function(v){try{if(v instanceof Error)return clean(v.stack||v);if(typeof v==='string')return v;var s=JSON.stringify(v);return s===undefined?String(v):s}catch(e){return String(v)}};
['log','info','warn','error','debug'].forEach(function(k){var o=console[k];console[k]=function(){log({gp:'console',level:k,text:Array.prototype.map.call(arguments,text).join(' ').slice(0,2000)});if(o)o.apply(console,arguments)}});
var where=function(f,l){var m=/;name=([^;,]+)/.exec(f||'');return m?' ('+decodeURIComponent(m[1])+':'+l+')':''};
addEventListener('error',function(e){
if(e.message){log({gp:'console',level:'error',text:String(e.message).slice(0,2000)+where(e.filename,e.lineno)});return}
var t=e.target,r=t&&(t.src||t.href);if(typeof r==='string'&&r.indexOf('data:')!==0)log({gp:'failed',ref:r.slice(0,500)});
},true);
addEventListener('unhandledrejection',function(e){log({gp:'console',level:'error',text:clean('Unhandled rejection: '+text(e.reason)).slice(0,2000)})});
document.addEventListener('securitypolicyviolation',function(e){log({gp:'blocked',ref:String(e.blockedURI||e.violatedDirective).slice(0,500)})});
var memory=function(){var d=new Map();return{getItem:function(k){k=String(k);return d.has(k)?d.get(k):null},setItem:function(k,v){d.set(String(k),String(v))},removeItem:function(k){d.delete(String(k))},clear:function(){d.clear()},key:function(i){var a=Array.from(d.keys());return i<a.length?a[i]:null},get length(){return d.size}}};
['localStorage','sessionStorage'].forEach(function(n){try{Object.defineProperty(window,n,{value:memory(),configurable:true})}catch(e){}});
try{delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection}catch(e){}
addEventListener('click',function(e){
if(e.defaultPrevented)return;
var a=e.target&&e.target.closest&&e.target.closest('a,area');
if(!a)return;
var h=a.getAttribute('href');if(h===null)h=a.getAttribute('xlink:href');
if(h===null||/^\\s*javascript:/i.test(h))return;
e.preventDefault();
if(h.charAt(0)==='#')location.hash=h;else send({gp:'navigate',href:h.slice(0,2000)});
});
var start=__GP_HASH__;
if(start)addEventListener('DOMContentLoaded',function(){location.hash=start});
})();`;

export function previewCsp(online: boolean): string {
  const net = online ? " https:" : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' data: blob:${net}`,
    `style-src 'unsafe-inline' data:${net}`,
    `img-src data: blob:${net}`,
    `font-src data:${net}`,
    `media-src data: blob:${net}`,
    `connect-src data: blob:${online ? " https: wss:" : ""}`,
    "worker-src data: blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Document complet donné à la WebView : la page est enfermée dans un cadre sans origine. */
function wrap(inner: string, viewport: string | null, online: boolean): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${previewCsp(online)}">` +
    `<meta http-equiv="x-dns-prefetch-control" content="off">` +
    (viewport === null ? "" : `<meta name="viewport" content="${escapeAttr(viewport)}">`) +
    `<style>html,body{margin:0;padding:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>` +
    `<script>var send=function(m){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(m))};` +
    `addEventListener('message',function(e){var f=document.querySelector('iframe');` +
    `if(f&&e.source===f.contentWindow&&e.data&&e.data.gp)send(e.data)});` +
    // La page a tenté de changer d'adresse (location, formulaire) : seul ce document le voit.
    `document.addEventListener('securitypolicyviolation',function(e){if(e.violatedDirective!=='frame-src')return;` +
    `var u=String(e.blockedURI);send(u.indexOf('${PREVIEW_BASE}')===0?{gp:'navigate',href:u.slice(${PREVIEW_BASE.length})}:{gp:'redirect',ref:u})});</script></head>` +
    `<body><iframe sandbox="allow-scripts allow-forms allow-modals" srcdoc="${escapeAttr(inner)}"></iframe></body></html>`
  );
}

export type Preview = { html: string; notes: Note[]; used: string[] };

export async function buildPreview(
  io: PreviewIo,
  page: string,
  { online = false, hash = "", webRoot = dirOf(page) }: { online?: boolean; hash?: string; webRoot?: string } = {}
): Promise<Preview | null> {
  const ctx: Ctx = { io, page, webRoot, online, notes: [], used: new Set(), total: 0, cache: new Map(), modules: {} };
  if (!isAllowedPath(page)) return null;
  const bytes = await readAsset(ctx, page, page);
  if (!bytes) return null;
  let source = utf8(bytes);
  if (/\.svg$/i.test(page)) {
    source =
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center}body>svg{max-width:100%;max-height:100vh}</style>` +
      source.replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, "");
  }
  const { body, viewport } = await processHtml(ctx, source);
  const prelude = `<script>${PRELUDE.replace("__GP_HASH__", () => JSON.stringify(hash).replace(/</g, "\\u003c"))}</script>`;
  return { html: wrap(body.replace("__GP_PRELUDE__", () => prelude), viewport, online), notes: ctx.notes, used: [...ctx.used] };
}

// ─── Messages de la page (jamais dignes de confiance) ────────────────────────

export type Level = "log" | "info" | "warn" | "error" | "debug";
export type PreviewMessage =
  | { gp: "console"; level: Level; text: string }
  | { gp: "navigate"; href: string }
  | { gp: "blocked"; ref: string }
  | { gp: "redirect"; ref: string }
  | { gp: "failed"; ref: string }
  | { gp: "full" };

export function parseMessage(raw: unknown): PreviewMessage | null {
  if (typeof raw !== "string" || raw.length > 20000) return null;
  let m: any;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (m?.gp === "full") return { gp: "full" };
  if (m?.gp === "navigate" && typeof m.href === "string") return { gp: "navigate", href: m.href.slice(0, 2000) };
  if ((m?.gp === "blocked" || m?.gp === "redirect" || m?.gp === "failed") && typeof m.ref === "string") return { gp: m.gp, ref: m.ref.slice(0, 500) };
  if (m?.gp === "console" && typeof m.text === "string") {
    const level = (["log", "info", "warn", "error", "debug"] as const).find((l) => l === m.level) ?? "log";
    return { gp: "console", level, text: m.text.slice(0, 2000) };
  }
  return null;
}
