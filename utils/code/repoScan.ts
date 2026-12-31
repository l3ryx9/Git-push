/**
 * Parcours des fichiers texte d'un dépôt, et remplacement dans plusieurs fichiers avec
 * aperçu. L'accès aux fichiers est injecté, pour être testé sur Node.
 */
import { Buffer } from "buffer";
import { replaceEvery } from "../textSearch";

export const SKIP_DIRS = new Set([".git", "node_modules", "build", "dist", ".gradle", ".expo", "__pycache__", ".venv"]);
export const MAX_FILE = 512 * 1024;
export const MAX_FILES = 4000;

/** Texte d'un fichier en UTF-8 valide, ou null : le réécrire changerait d'autres octets. */
export function strictUtf8(bytes: Uint8Array): string | null {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = data.toString("utf8");
  return Buffer.from(text, "utf8").equals(data) ? text : null;
}

export type ScanIo = {
  list(dir: string): Promise<{ name: string; isDir: boolean; size: number }[]>;
  read(path: string): Promise<Uint8Array | null>;
};

/**
 * Appelle `visit` pour chaque fichier texte ; les binaires sont ignorés. Avec `strict`,
 * les fichiers d'un autre encodage aussi. `visit` rend false pour arrêter.
 */
export async function scanText(
  io: ScanIo,
  root: string,
  visit: (path: string, content: string) => boolean | void,
  { strict = false, cancelled = () => false }: { strict?: boolean; cancelled?: () => boolean } = {}
): Promise<{ files: number; truncated: boolean }> {
  const queue = [""];
  let files = 0;
  while (queue.length && !cancelled()) {
    const dir = queue.shift()!;
    for (const entry of await io.list(dir ? `${root}/${dir}` : root).catch(() => [])) {
      if (cancelled()) break;
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDir) {
        if (!SKIP_DIRS.has(entry.name)) queue.push(path);
        continue;
      }
      if (entry.size > MAX_FILE) continue;
      if (files >= MAX_FILES) return { files, truncated: true };
      const bytes = await io.read(`${root}/${path}`).catch(() => null);
      if (!bytes || bytes.subarray(0, 8000).includes(0)) continue;
      const content = strict ? strictUtf8(bytes) : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
      if (content === null) continue;
      files++;
      if (visit(path, content) === false) return { files, truncated: false };
    }
  }
  return { files, truncated: false };
}

export type FileChange = { path: string; before: string; after: string; count: number };

/** Ce que changerait le remplacement, sans rien écrire. */
export async function planReplace(
  io: ScanIo,
  root: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
  cancelled: () => boolean = () => false
): Promise<{ changes: FileChange[]; truncated: boolean }> {
  const changes: FileChange[] = [];
  if (!query) return { changes, truncated: false };
  const { truncated } = await scanText(
    io,
    root,
    (path, before) => {
      const { text: after, count } = replaceEvery(before, query, replacement, caseSensitive);
      if (count && after !== before) changes.push({ path, before, after, count });
    },
    { strict: true, cancelled }
  );
  return { changes, truncated };
}

/** Écrit les fichiers restés tels qu'à l'aperçu ; les autres sont laissés et signalés. */
export async function applyReplace(
  changes: FileChange[],
  io: { read(path: string): Promise<string | null>; write(path: string, text: string): Promise<void> }
): Promise<{ written: string[]; skipped: string[] }> {
  const written: string[] = [];
  const skipped: string[] = [];
  for (const change of changes) {
    try {
      if ((await io.read(change.path)) !== change.before) {
        skipped.push(change.path);
        continue;
      }
      await io.write(change.path, change.after);
      written.push(change.path);
    } catch {
      skipped.push(change.path);
    }
  }
  return { written, skipped };
}
