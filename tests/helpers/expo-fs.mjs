// expo-file-system/legacy sur le disque de Node, pour tester le VRAI adaptateur utils/git/fs.ts.
// Comme sur Android, les liens symboliques sont suivis.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "gitpush-fs-")));
export const documentDirectory = `file://${root}/`;
export const EncodingType = { UTF8: "utf8", Base64: "base64" };

const at = (uri) => decodeURIComponent(uri.replace(/^file:\/\//, ""));

export async function getInfoAsync(uri) {
  try {
    const s = fs.statSync(at(uri));
    return { exists: true, isDirectory: s.isDirectory(), size: s.size, modificationTime: s.mtimeMs / 1000 };
  } catch {
    return { exists: false };
  }
}
export const readAsStringAsync = async (uri, o = {}) => fs.readFileSync(at(uri)).toString(o.encoding ?? "utf8");
export const writeAsStringAsync = async (uri, text, o = {}) => fs.writeFileSync(at(uri), Buffer.from(text, o.encoding ?? "utf8"));
export const readDirectoryAsync = async (uri) => fs.readdirSync(at(uri));
export const makeDirectoryAsync = async (uri) => void fs.mkdirSync(at(uri), { recursive: true });
export const moveAsync = async ({ from, to }) => fs.renameSync(at(from), at(to));
export const deleteAsync = async (uri) => fs.rmSync(at(uri), { recursive: true, force: true });
