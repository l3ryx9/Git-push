/** AUDIT-021 : avant de supprimer une copie locale, dire ce qui n'existe nulle part ailleurs. */
import type { useRepos } from "@/context/ReposContext";
import * as engine from "@/utils/git/engine";

type T = (key: string, vars?: Record<string, string | number>) => string;

export async function unsavedWarning(read: ReturnType<typeof useRepos>["read"], id: string, t: T): Promise<string> {
  try {
    const work = await read(id, (ctx) => engine.unsavedWork(ctx.dir));
    if (!work.files && !work.commits) return "";
    return `${t("g.remove.unsaved", { files: work.files, commits: work.commits })}\n\n`;
  } catch {
    return `${t("g.remove.unknown")}\n\n`;
  }
}
