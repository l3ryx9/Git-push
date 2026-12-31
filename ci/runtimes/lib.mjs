/**
 * Fonctions pures du script qui prépare git, Node et Python (voir fetch.mjs).
 * Aucun accès réseau ici, pour pouvoir les tester.
 */

export const PREFIX = "/data/data/com.termux/files/usr";

/** Bibliothèques fournies par Android lui-même. */
export const SYSTEM_LIBS = new Set(["libc.so", "libm.so", "libdl.so", "liblog.so", "libz.so", "libandroid.so", "libstdc++.so"]);

// ─── Index des paquets (format Debian) ────────────────────────────────────────

export function parsePackages(text) {
  const byName = new Map();
  for (const block of text.split(/\n\s*\n/)) {
    const fields = {};
    let key = null;
    for (const line of block.split("\n")) {
      if (/^\s/.test(line)) {
        if (key) fields[key] += "\n" + line.trim();
        continue;
      }
      const i = line.indexOf(":");
      if (i < 0) continue;
      key = line.slice(0, i);
      fields[key] = line.slice(i + 1).trim();
    }
    if (!fields.Package) continue;
    const known = byName.get(fields.Package);
    if (!known || compareVersions(fields.Version, known.Version) > 0) byName.set(fields.Package, fields);
  }
  return byName;
}

export function compareVersions(a = "", b = "") {
  const split = (v) => {
    const m = /^(\d+):(.*)$/.exec(v);
    return [m ? Number(m[1]) : 0, (m ? m[2] : v).match(/\d+|\D+/g) ?? []];
  };
  const [ea, pa] = split(a);
  const [eb, pb] = split(b);
  if (ea !== eb) return ea - eb;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    if (x === y) continue;
    if (/^\d/.test(x) && /^\d/.test(y)) return Number(x) - Number(y) || x.length - y.length;
    return x < y ? -1 : 1;
  }
  return 0;
}

const dependencyGroups = (pkg) =>
  [pkg["Pre-Depends"], pkg.Depends]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((group) => group.split("|").map((alt) => alt.replace(/\(.*?\)/g, "").replace(/:\w+$/, "").trim()).filter(Boolean))
    .filter((group) => group.length);

/** Paquets demandés et toutes leurs dépendances. Échoue si l'une est introuvable. */
export function resolvePackages(index, roots) {
  const provides = new Map();
  for (const pkg of index.values()) {
    for (const virtual of (pkg.Provides ?? "").split(",")) {
      const name = virtual.replace(/\(.*?\)/g, "").trim();
      if (name && !provides.has(name)) provides.set(name, pkg.Package);
    }
  }
  const selected = new Set();
  const queue = [];
  const select = (name, from) => {
    if (selected.has(name)) return;
    if (!index.has(name)) throw new Error(`Paquet introuvable : ${name}${from ? ` (demandé par ${from})` : ""}`);
    selected.add(name);
    queue.push(name);
  };
  roots.forEach((r) => select(r));
  while (queue.length) {
    const name = queue.shift();
    for (const group of dependencyGroups(index.get(name))) {
      if (group.some((alt) => selected.has(alt) || selected.has(provides.get(alt)))) continue;
      const real = group.find((alt) => index.has(alt));
      select(real ?? provides.get(group[0]) ?? group[0], name);
    }
  }
  return [...selected].sort().map((n) => index.get(n));
}

// ─── Fichier Release signé ────────────────────────────────────────────────────

/** Texte couvert par la signature (tout ce qui est hors de ce bloc n'est pas fiable). */
export function signedContent(clearsigned) {
  const lines = clearsigned.replace(/\r/g, "").split("\n");
  const start = lines.indexOf("-----BEGIN PGP SIGNED MESSAGE-----");
  const end = lines.indexOf("-----BEGIN PGP SIGNATURE-----");
  const body = lines.indexOf("", start);
  if (start < 0 || body < 0 || end < body) throw new Error("InRelease illisible.");
  return lines.slice(body + 1, end).map((l) => (l.startsWith("- ") ? l.slice(2) : l)).join("\n");
}

/** Empreintes SHA-256 annoncées par le fichier Release : chemin → empreinte. */
export function releaseHashes(release) {
  const hashes = new Map();
  let inside = false;
  for (const line of release.split("\n")) {
    if (/^\S/.test(line)) inside = line.trim() === "SHA256:";
    else if (inside) {
      const [hash, , path] = line.trim().split(/\s+/);
      if (path) hashes.set(path, hash);
    }
  }
  return hashes;
}

// ─── Binaires ELF ─────────────────────────────────────────────────────────────

/** Lit d'un binaire ELF ce dont on a besoin : bibliothèques requises, nom, alignement. */
export function parseElf(buf) {
  if (buf.length < 52 || buf.readUInt32BE(0) !== 0x7f454c46) return null;
  if (buf[5] !== 1) throw new Error("ELF gros-boutiste non pris en charge.");
  const is64 = buf[4] === 2;
  const word = (at) => (is64 ? Number(buf.readBigUInt64LE(at)) : buf.readUInt32LE(at));
  const type = buf.readUInt16LE(16);
  const phoff = word(is64 ? 32 : 28);
  const phentsize = buf.readUInt16LE(is64 ? 54 : 42);
  const phnum = buf.readUInt16LE(is64 ? 56 : 44);
  const loads = [];
  let dynamic = null;
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    const ptype = buf.readUInt32LE(at);
    const offset = word(at + (is64 ? 8 : 4));
    const vaddr = word(at + (is64 ? 16 : 8));
    const size = word(at + (is64 ? 32 : 16));
    const align = word(at + (is64 ? 48 : 28));
    if (ptype === 1) loads.push({ offset, vaddr, size, align });
    if (ptype === 2) dynamic = { offset, size };
  }
  const needed = [];
  let soname = null;
  if (dynamic) {
    const step = is64 ? 16 : 8;
    const entries = [];
    let strtab = null;
    for (let at = dynamic.offset; at + step <= dynamic.offset + dynamic.size; at += step) {
      const tag = word(at);
      const value = word(at + step / 2);
      if (tag === 0) break;
      if (tag === 5) strtab = value;
      if (tag === 1 || tag === 14) entries.push([tag, value]);
    }
    const load = loads.find((l) => strtab !== null && strtab >= l.vaddr && strtab < l.vaddr + l.size);
    if (load) {
      const base = strtab - load.vaddr + load.offset;
      for (const [tag, value] of entries) {
        const s = buf.toString("utf8", base + value, buf.indexOf(0, base + value));
        if (tag === 1) needed.push(s);
        else soname = s;
      }
    }
  }
  return { type, is64, needed, soname, align: loads.length ? Math.min(...loads.map((l) => l.align)) : 0 };
}

// ─── Tri des fichiers ─────────────────────────────────────────────────────────

/** Fichiers inutiles sur le téléphone (documentation, en-têtes, tests…). Les licences restent. */
export function isExcluded(path) {
  if (/^share\/(LICENSES|licenses)\//.test(path) || /^share\/doc\/[^/]+\/(copyright|LICENSE[^/]*)$/.test(path)) return false;
  return (
    /^(include|var)\//.test(path) ||
    /^share\/(doc|man|info|bash-completion|zsh|fish|vim|emacs|locale|aclocal|gtk-doc|terminfo|git-gui|gitk|gitweb|perl5|tabset)\//.test(path) ||
    /^lib\/(pkgconfig|cmake)\//.test(path) ||
    /^lib\/python[\d.]+\/(test|idlelib|tkinter|turtledemo|config-[^/]+)\//.test(path) ||
    /^lib\/node_modules\/npm\/(docs|man)\//.test(path) ||
    /^etc\/bash_completion\.d\//.test(path) ||
    /(^|\/)__pycache__\//.test(path) ||
    /\.(a|la|h|o)$/.test(path)
  );
}

export const libName = (path, hash) => `libgp_${path.split("/").pop().replace(/[^A-Za-z0-9_]/g, "_")}_${hash.slice(0, 8)}.so`;

/** Cible d'un lien, rendue relative si elle pointe dans le préfixe Termux. `null` : hors préfixe. */
export function relativeTarget(path, target) {
  if (!target.startsWith("/")) return target;
  if (!target.startsWith(PREFIX + "/")) return null;
  const from = path.split("/").slice(0, -1);
  const to = target.slice(PREFIX.length + 1).split("/");
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  return [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/");
}

const resolveLink = (path, target) => {
  const out = path.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
};

/** Garde les liens dont la cible existe parmi les fichiers conservés (directement ou non). */
export function liveLinks(links, files) {
  const kept = new Set(files);
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++) kept.add(parts.slice(0, i).join("/"));
  }
  const out = [];
  let pending = links;
  for (let again = true; again; ) {
    again = false;
    pending = pending.filter((link) => {
      const to = resolveLink(link.path, link.target);
      if (to === null || !kept.has(to)) return true;
      kept.add(link.path);
      out.push(link);
      again = true;
      return false;
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Vérifie que chaque bibliothèque requise est fournie. Les manques sont des erreurs pour
 * les programmes principaux (et ce qu'ils chargent), de simples alertes pour les modules.
 */
export function checkNeeded(natives, links, systemLibs = SYSTEM_LIBS) {
  const byPath = new Map(natives.map((n) => [n.path, n]));
  for (const link of links) {
    const to = resolveLink(link.path, link.target);
    if (byPath.has(to)) byPath.set(link.path, byPath.get(to));
  }
  const missing = new Set();
  const seen = new Set();
  const queue = [...byPath.entries()]
    .filter(([path]) => /^bin\/(git|node|python3(\.\d+)?)$/.test(path) || path === "libexec/git-core/git-remote-https")
    .map(([, n]) => n);
  while (queue.length) {
    const n = queue.shift();
    if (seen.has(n)) continue;
    seen.add(n);
    for (const lib of n.needed) {
      if (systemLibs.has(lib)) continue;
      const found = byPath.get(`lib/${lib}`);
      if (found) queue.push(found);
      else missing.add(`${lib} (requise par ${n.path})`);
    }
  }
  const warnings = new Set();
  for (const n of natives) {
    if (seen.has(n)) continue;
    for (const lib of n.needed) if (!systemLibs.has(lib) && !byPath.has(`lib/${lib}`)) warnings.add(`${lib} (requise par ${n.path})`);
  }
  return { missing: [...missing].sort(), warnings: [...warnings].sort() };
}

/** Liste lue par l'application à l'installation (RuntimeInstaller.kt). */
export function formatManifest({ versions, natives, links, executables }) {
  const lines = [
    ...versions.map(([name, version]) => ["V", name, version]),
    ...natives.map((n) => ["N", n.path, n.lib]),
    ...links.map((l) => ["S", l.path, l.target]),
    ...executables.map((p) => ["X", p]),
  ];
  for (const fields of lines) {
    if (fields.some((f) => /[\t\n\r]/.test(f))) throw new Error(`Nom de fichier inattendu : ${fields.join(" ")}`);
  }
  return lines.map((f) => f.join("\t")).join("\n") + "\n";
}
