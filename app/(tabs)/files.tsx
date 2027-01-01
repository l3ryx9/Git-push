/**
 * Gestionnaire de fichiers à deux volets : fichiers du téléphone et des dépôts.
 * Copier, déplacer, renommer, supprimer, compresser, parcourir et extraire les archives.
 */
import { Feather } from "@expo/vector-icons";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  BackHandler,
  Modal,
  PermissionsAndroid,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Pane, type PaneRow } from "@/components/fm/Pane";
import { Btn, describeError, Empty, IconBtn, MONO, PromptModal, ScreenHeader, type PromptField } from "@/components/GitUi";
import { TAB_BAR_SPACE } from "@/constants/layout";
import { radius, space, touch, typography } from "@/constants/theme";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showActionSheet, type SheetAction } from "@/utils/actionSheet";
import { showAlert, showConfirm } from "@/utils/dialogs";
import {
  archiveStem,
  breadcrumb,
  conflictsWith,
  folderOf,
  formatSize,
  freeName,
  isArchiveName,
  isImageName,
  joinPath,
  listArchive,
  nameOf,
  parentOf,
  singleFolder,
  sortEntries,
  upFrom,
  type ArchiveItem,
  type FmLocation,
  type Places,
  type SortKey,
} from "@/utils/fm/model";
import { forgetTabs, inRepo, renameTabs, writing } from "@/utils/fm/ops";
import { REPOS_PATH, toUri } from "@/utils/git/fs";
import { repoDir } from "@/utils/git/store";
import { Native, type FmPolicy, type FmReport } from "@/utils/native";
import { showToast } from "@/utils/toast";

type Index = 0 | 1;
interface PaneState {
  rows: PaneRow[] | null;
  error: string | null;
}
type Clipboard =
  | { kind: "files"; sources: string[]; move: boolean }
  | { kind: "archive"; file: string; base: string; names: string[] };
interface Prompt {
  title: string;
  fields: PromptField[];
  submit: (values: Record<string, string>) => void;
}

const ZIP_LIKE = /\.(zip|apk|apks|xapk|jar|aar)$/i;
const VIEW_LIMIT = 512 * 1024;
const EMPTY: PaneState = { rows: null, error: null };

export default function FilesScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const available = !!Native?.fmList;

  const [access, setAccess] = useState<"granted" | "settings" | "runtime">(() => Native?.fmAccess?.() ?? "runtime");
  const [tick, setTick] = useState(0);
  const places = useMemo<Places>(
    () => ({
      reposPath: REPOS_PATH,
      storage: Native?.fmRoots?.() ?? [],
      repos: repos.containers.map((c) => ({ id: c.id, folder: c.folder, name: c.name })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repos.containers, tick]
  );
  const storageHome: FmLocation =
    access === "granted" && places.storage[0] ? { kind: "dir", path: places.storage[0].path } : { kind: "repos" };

  const [locations, setLocations] = useState<[FmLocation, FmLocation]>(() => [storageHome, { kind: "repos" }]);
  const [panes, setPanes] = useState<[PaneState, PaneState]>([EMPTY, EMPTY]);
  const [active, setActive] = useState<Index>(0);
  const [selection, setSelection] = useState<{ pane: Index; names: Set<string> }>({ pane: 0, names: new Set() });
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [sort, setSort] = useState<SortKey>("name");
  const [hidden, setHidden] = useState(false);
  const [single, setSingle] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ files: number; bytes: number; current: string } | null>(null);
  const [viewer, setViewer] = useState<{ path: string; text: string | null } | null>(null);
  const [draft, setDraft] = useState("");
  const archives = useRef(new Map<string, ArchiveItem[]>());
  const passwords = useRef(new Map<string, string>());
  const requests = useRef([0, 0]);

  const units = t("g.fm.units").split(",");
  const labels = { repos: t("g.fm.repos"), internal: t("g.fm.internal"), sd: t("g.fm.sd") };
  const where = (location: FmLocation) => breadcrumb(location, places, labels);
  const other = (i: Index): Index => (single ? i : i === 0 ? 1 : 0);
  const clearSelection = () => setSelection({ pane: active, names: new Set() });

  function message(e: any): string {
    const key = `g.fm.err.${e?.code}`;
    return e?.code && t(key) !== key ? t(key) : describeError(e, t);
  }

  function goTo(i: Index, location: FmLocation) {
    setLocations((cur) => (i === 0 ? [location, cur[1]] : [cur[0], location]));
    setPanes((cur) => (i === 0 ? [EMPTY, cur[1]] : [cur[0], EMPTY]));
    setSelection({ pane: i, names: new Set() });
  }

  const reload = useCallback(() => {
    archives.current.clear();
    setAccess(Native?.fmAccess?.() ?? "runtime");
    setTick((n) => n + 1);
  }, []);

  // Retour des réglages système, d'un dépôt, d'une synchro… : on relit.
  useFocusEffect(
    useCallback(() => {
      reload();
      const sub = AppState.addEventListener("change", (state) => state === "active" && reload());
      return () => sub.remove();
    }, [reload])
  );

  // L'autorisation vient d'être donnée : le volet de gauche passe au stockage.
  const granted = useRef(access === "granted");
  useEffect(() => {
    if (access === "granted" && !granted.current && places.storage[0]) goTo(0, { kind: "dir", path: places.storage[0].path });
    granted.current = access === "granted";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [access]);

  async function read(location: FmLocation): Promise<PaneRow[]> {
    if (location.kind === "repos") {
      return places.repos.map((r) => ({
        name: places.repos.filter((x) => x.name === r.name).length > 1 ? `${r.name} (${r.folder})` : r.name,
        dir: true,
        link: false,
        size: 0,
        mtime: 0,
        icon: "git-branch" as const,
      }));
    }
    if (location.kind === "archive") {
      let items = archives.current.get(location.file);
      if (!items) {
        items = await Native!.fmEntries!(location.file, passwords.current.get(location.file) ?? null);
        archives.current.set(location.file, items);
      }
      return sortEntries(listArchive(items, location.inner), sort, true);
    }
    const outside = !location.path.startsWith(`${REPOS_PATH}/`);
    if (outside && access !== "granted") throw Object.assign(new Error("denied"), { code: "DENIED" });
    return sortEntries(await Native!.fmList!(location.path), sort, hidden);
  }

  async function load(i: Index) {
    const request = ++requests.current[i];
    let next: PaneState;
    try {
      next = { rows: await read(locations[i]), error: null };
    } catch (e) {
      next = { rows: [], error: message(e) };
    }
    if (requests.current[i] === request) setPanes((cur) => (i === 0 ? [next, cur[1]] : [cur[0], next]));
  }

  const key0 = JSON.stringify(locations[0]);
  const key1 = JSON.stringify(locations[1]);
  useEffect(() => {
    if (available) void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key0, tick, sort, hidden, access, places]);
  useEffect(() => {
    if (available) void load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key1, tick, sort, hidden, access, places]);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (selection.names.size) {
          setSelection({ pane: active, names: new Set() });
          return true;
        }
        const up = upFrom(locations[active], places);
        if (!up) return false;
        goTo(active, up);
        return true;
      });
      return () => sub.remove();
    }, [selection, active, locations, places])
  );

  // ─── Opérations ────────────────────────────────────────────────────────────

  async function run<T>(title: string, job: () => Promise<T>, done?: (result: T) => void) {
    setBusy(title);
    const timer = setInterval(() => setProgress(Native?.fmProgress?.() ?? null), 300);
    try {
      const result = await job();
      done?.(result);
    } catch (e) {
      showAlert(title, message(e));
    } finally {
      clearInterval(timer);
      setBusy(null);
      setProgress(null);
      clearSelection();
      reload();
    }
  }

  function summary(title: string, report: FmReport, destination?: string) {
    const lines = [t("g.fm.done", { n: report.done })];
    if (report.skipped) lines.push(t("g.fm.skipped", { n: report.skipped }));
    if (report.git) lines.push(t("g.fm.gitSkipped", { n: report.git }));
    if (report.unsafe) lines.push(t("g.fm.unsafe", { n: report.unsafe }));
    if (report.cancelled) lines.push(t("g.fm.cancelled"));
    for (const line of report.errors.slice(0, 5)) {
      lines.push(line.replace(/: (TYPE|WRITE|UNREADABLE|DELETE)$/, (_, code) => `: ${t(`g.fm.item.${code}`)}`));
    }
    if (report.errors.length > 5) lines.push(t("g.fm.moreErrors", { n: report.errors.length - 5 }));
    const repo = destination ? inRepo(`${destination}/x`, places) : null;
    if (repo) {
      showAlert(title, `${lines.join("\n")}\n\n${t("g.fm.inRepo")}`, [
        { text: t("g.common.ok") },
        { text: t("g.fm.openRepo"), onPress: () => router.push({ pathname: "/repo/[id]", params: { id: repo.id } } as any) },
      ]);
    } else if (report.errors.length || report.git || report.unsafe || report.cancelled) {
      showAlert(title, lines.join("\n"));
    } else {
      showToast(lines.join(" · "));
    }
  }

  function askPolicy(names: string[], then: (policy: FmPolicy) => void) {
    if (!names.length) return then("skip");
    showActionSheet({
      title: t("g.fm.conflict", { n: names.length }),
      message: names.slice(0, 4).join(", ") + (names.length > 4 ? "…" : ""),
      actions: [
        { label: t("g.fm.replace"), icon: "refresh-cw", destructive: true, onPress: () => then("replace") },
        { label: t("g.fm.keepBoth"), icon: "copy", onPress: () => then("keep") },
        { label: t("g.fm.skip"), icon: "skip-forward", onPress: () => then("skip") },
      ],
    });
  }

  async function transfer(sources: string[], destination: string, move: boolean) {
    const title = t(move ? "g.fm.moving" : "g.fm.copying");
    if (move && sources.every((s) => parentOf(s) === destination)) return showToast(t("g.fm.sameFolder"), "info");
    let existing;
    try {
      existing = await Native!.fmList!(destination);
    } catch (e) {
      return showAlert(title, message(e));
    }
    askPolicy(conflictsWith(sources.map(nameOf), existing), (policy) => {
      void run(
        title,
        () =>
          writing(move ? [...sources, destination] : [destination], places, () =>
            Native!.fmTransfer!(sources, destination, policy, move)
          ),
        (report) => {
          if (move) {
            for (const source of sources) {
              const target = joinPath(destination, nameOf(source));
              if (inRepo(target, places)) renameTabs(source, target, places);
              else forgetTabs(source, places);
            }
            setClipboard(null);
          }
          summary(title, report, destination);
        }
      );
    });
  }

  function askPassword(file: string, then: () => void) {
    setPrompt({
      title: t("g.fm.password"),
      fields: [{ key: "password", label: t("g.fm.passwordLabel"), secure: true }],
      submit: (values) => {
        passwords.current.set(file, values.password ?? "");
        archives.current.delete(file);
        then();
      },
    });
  }

  /** `include` vide : tout ce que contient `base`. `stem` : dans un nouveau dossier. */
  async function extract(file: string, destination: string, base: string, include: string[], stem?: string) {
    const title = t("g.fm.extracting");
    const retry = () => void extract(file, destination, base, include, stem);
    const password = passwords.current.get(file) ?? null;
    let items: ArchiveItem[];
    try {
      setBusy(t("g.fm.reading"));
      items = await Native!.fmEntries!(file, password);
    } catch (e: any) {
      if (e?.code === "PASSWORD" && ZIP_LIKE.test(file)) return askPassword(file, retry);
      return showAlert(title, message(e));
    } finally {
      setBusy(null);
    }
    if (!password && ZIP_LIKE.test(file) && items.some((i) => i.encrypted)) return askPassword(file, retry);

    const go = async (from: string) => {
      const names = include.length ? include : listArchive(items, from).map((e) => e.name);
      let existing: { name: string; dir: boolean; link: boolean; size: number; mtime: number }[];
      try {
        existing = await Native!.fmList!(destination);
      } catch (e) {
        return showAlert(title, message(e));
      }
      const start = (policy: FmPolicy) =>
        void run(
          title,
          () =>
            writing([destination], places, async () => {
              let target = destination;
              if (stem) {
                const folder = freeName(stem, existing.map((e) => e.name));
                await Native!.fmCreateFolder!(destination, folder);
                target = joinPath(destination, folder);
              }
              return Native!.fmExtract!(file, target, from, include, policy, password).catch((e) => {
                // Mot de passe refusé : le redemander au prochain essai.
                if (e?.code === "PASSWORD") passwords.current.delete(file);
                throw e;
              });
            }),
          (report) => summary(title, report, destination)
        );
      if (stem) start("skip");
      else askPolicy(conflictsWith(names, existing), start);
    };

    // Une archive « projet-main/… » : proposer son contenu sans le dossier qui l'enveloppe.
    const root = include.length ? null : singleFolder(items, base);
    if (!root) return void go(base);
    const inside = base ? `${base}/${root}` : root;
    // Dans un nouveau dossier, on n'empile pas « projet/projet-main ».
    if (stem) return void go(inside);
    showActionSheet({
      title: t("g.fm.rootTitle", { name: root }),
      actions: [
        { label: t("g.fm.rootKeep", { name: root }), icon: "folder", onPress: () => void go(base) },
        { label: t("g.fm.rootContent"), icon: "file-text", onPress: () => void go(inside) },
      ],
    });
  }

  function extractMenu(file: string) {
    const here = parentOf(file);
    const there = folderOf(locations[other(active)]);
    const stem = archiveStem(nameOf(file));
    const actions: SheetAction[] = [];
    if (there && there !== here) {
      actions.push({ label: t("g.fm.extractOther", { where: nameOf(there) }), icon: "arrow-right-circle", onPress: () => void extract(file, there, "", []) });
    }
    actions.push(
      { label: t("g.fm.extractStem", { name: stem }), icon: "folder-plus", onPress: () => void extract(file, here, "", [], stem) },
      { label: t("g.fm.extractHere"), icon: "download", onPress: () => void extract(file, here, "", []) }
    );
    showActionSheet({ title: nameOf(file), actions });
  }

  function remove(paths: string[]) {
    showConfirm({
      title: t("g.common.delete"),
      message: t("g.fm.deleteBody", { n: paths.length, names: paths.slice(0, 4).map(nameOf).join(", ") + (paths.length > 4 ? "…" : "") }),
      confirmText: t("g.common.delete"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: () =>
        void run(
          t("g.fm.deleting"),
          () => writing(paths, places, () => Native!.fmDelete!(paths)),
          (report) => {
            for (const path of paths) forgetTabs(path, places);
            summary(t("g.common.delete"), report);
          }
        ),
    });
  }

  function rename(path: string) {
    setPrompt({
      title: t("g.files.rename"),
      fields: [{ key: "name", label: t("g.fm.name"), initial: nameOf(path) }],
      submit: (values) => {
        const name = (values.name ?? "").trim();
        if (!name) return;
        const target = joinPath(parentOf(path), name);
        void run(
          t("g.files.rename"),
          () => writing([path, target], places, () => Native!.fmRename!(path, name)),
          () => renameTabs(path, target, places)
        );
      },
    });
  }

  function compress(paths: string[]) {
    const here = parentOf(paths[0]);
    const base = paths.length === 1 ? nameOf(paths[0]).replace(/(.)\.[^.]+$/, "$1") : nameOf(here);
    setPrompt({
      title: t("g.fm.compress"),
      fields: [{ key: "name", label: t("g.fm.name"), initial: `${base}.zip` }],
      submit: (values) => {
        const typed = (values.name ?? "").trim();
        if (!typed) return;
        const name = /\.zip$/i.test(typed) ? typed : `${typed}.zip`;
        void run(
          t("g.fm.compressing"),
          () => writing([here], places, () => Native!.fmZip!(paths, here, name)),
          (report) => summary(t("g.fm.compress"), report)
        );
      },
    });
  }

  function create(kind: "file" | "folder") {
    const folder = folderOf(locations[active]);
    if (!folder) return showToast(t("g.fm.openFolder"), "info");
    const title = t(kind === "file" ? "g.files.newFile" : "g.files.newFolder");
    setPrompt({
      title,
      fields: [{ key: "name", label: t("g.fm.name") }],
      submit: (values) => {
        const name = (values.name ?? "").trim();
        if (!name) return;
        void run(title, () =>
          writing([folder], places, () =>
            kind === "file" ? Native!.fmCreateFile!(folder, name) : Native!.fmCreateFolder!(folder, name)
          )
        );
      },
    });
  }

  function paste() {
    const folder = folderOf(locations[active]);
    if (!clipboard) return;
    if (!folder) return showToast(t("g.fm.openFolder"), "info");
    if (clipboard.kind === "files") void transfer(clipboard.sources, folder, clipboard.move);
    else void extract(clipboard.file, folder, clipboard.base, clipboard.names);
  }

  // ─── Toucher, menus ────────────────────────────────────────────────────────

  function properties(i: Index, row: PaneRow) {
    const location = locations[i];
    const lines = [where(location)];
    if (!row.dir) lines.push(`${t("g.fm.size")} : ${formatSize(row.size, units)}`);
    if (row.mtime) lines.push(`${t("g.fm.date")} : ${new Date(row.mtime).toLocaleString()}`);
    if (row.link) lines.push(t("g.fm.link"));
    showAlert(row.name, lines.join("\n"));
  }

  async function openFile(i: Index, row: PaneRow, path: string) {
    if (isArchiveName(row.name)) return goTo(i, { kind: "archive", file: path, inner: "" });
    if (isImageName(row.name)) return setViewer({ path, text: null });
    const repo = inRepo(path, places);
    if (repo) return router.push({ pathname: "/repo/[id]/editor", params: { id: repo.id, path: repo.rel } } as any);
    try {
      const text = await Native!.fmReadText!(path, VIEW_LIMIT);
      setDraft(text);
      setViewer({ path, text });
    } catch (e: any) {
      if (e?.code === "BINARY" || e?.code === "TOO_BIG") properties(i, row);
      else showAlert(row.name, message(e));
    }
  }

  function toggle(i: Index, row: PaneRow) {
    if (locations[i].kind === "repos") return;
    setActive(i);
    setSelection((cur) => {
      const names = new Set(cur.pane === i ? cur.names : []);
      if (!names.delete(row.name)) names.add(row.name);
      return { pane: i, names };
    });
  }

  function repoOfRow(row: PaneRow) {
    return repos.containers.find((c) => c.name === row.name || `${c.name} (${c.folder})` === row.name);
  }

  function open(i: Index, row: PaneRow) {
    setActive(i);
    const location = locations[i];
    if (location.kind === "repos") {
      const c = repoOfRow(row);
      if (c) goTo(i, { kind: "dir", path: repoDir(c) });
      return;
    }
    if (selection.pane === i && selection.names.size) return toggle(i, row);
    if (location.kind === "archive") {
      if (row.dir) goTo(i, { ...location, inner: location.inner ? `${location.inner}/${row.name}` : row.name });
      else menu(i, row);
      return;
    }
    if (row.link) return showToast(t("g.fm.link"), "info");
    const path = joinPath(location.path, row.name);
    if (row.dir) goTo(i, { kind: "dir", path });
    else void openFile(i, row, path);
  }

  /** Menu de l'élément touché, ou de toute la sélection s'il en fait partie. */
  function menu(i: Index, row: PaneRow) {
    setActive(i);
    const location = locations[i];
    if (location.kind === "repos") {
      const c = repoOfRow(row);
      if (!c) return;
      showActionSheet({
        title: row.name,
        actions: [
          { label: t("g.fm.browse"), icon: "folder", onPress: () => goTo(i, { kind: "dir", path: repoDir(c) }) },
          { label: t("g.fm.openRepo"), icon: "git-branch", onPress: () => router.push({ pathname: "/repo/[id]", params: { id: c.id } } as any) },
        ],
      });
      return;
    }
    const chosenAlready = selection.pane === i && selection.names.has(row.name);
    const names = chosenAlready ? [...selection.names] : [row.name];
    const one = names.length === 1 ? row : null;
    const title = one ? row.name : t("g.fm.selected", { n: names.length });
    // « Sélectionner » n'a pas de sens sur un élément déjà sélectionné.
    const select: SheetAction[] = chosenAlready ? [] : [{ label: t("g.fm.select"), icon: "check-square", onPress: () => toggle(i, row) }];
    const there = folderOf(locations[other(i)]);

    if (location.kind === "archive") {
      const actions: SheetAction[] = [];
      if (there && !single) actions.push({ label: t("g.fm.extractOther", { where: nameOf(there) }), icon: "arrow-right-circle", onPress: () => void extract(location.file, there, location.inner, names) });
      actions.push(
        { label: t("g.fm.copy"), icon: "copy", onPress: () => { setClipboard({ kind: "archive", file: location.file, base: location.inner, names }); clearSelection(); showToast(t("g.fm.copied"), "info"); } },
        ...select
      );
      showActionSheet({ title, actions });
      return;
    }

    const paths = names.map((n) => joinPath(location.path, n));
    const clip = (move: boolean) => {
      setClipboard({ kind: "files", sources: paths, move });
      setSelection({ pane: i, names: new Set() });
      showToast(t("g.fm.copied"), "info");
    };
    const actions: SheetAction[] = [];
    if (one && !one.dir && isArchiveName(one.name)) {
      actions.push(
        { label: t("g.fm.extract"), icon: "download", onPress: () => extractMenu(paths[0]) },
        { label: t("g.fm.browse"), icon: "archive", onPress: () => goTo(i, { kind: "archive", file: paths[0], inner: "" }) }
      );
    }
    if (there && !single && there !== location.path) {
      actions.push(
        { label: t("g.fm.copyOther", { where: nameOf(there) }), icon: "arrow-right-circle", onPress: () => void transfer(paths, there, false) },
        { label: t("g.fm.moveOther", { where: nameOf(there) }), icon: "corner-up-right", onPress: () => void transfer(paths, there, true) }
      );
    }
    actions.push({ label: t("g.fm.copy"), icon: "copy", onPress: () => clip(false) }, { label: t("g.fm.cut"), icon: "scissors", onPress: () => clip(true) });
    if (one) actions.push({ label: t("g.files.rename"), icon: "edit-2", onPress: () => rename(paths[0]) });
    actions.push({ label: t("g.fm.compress"), icon: "package", onPress: () => compress(paths) }, ...select);
    if (one) actions.push({ label: t("g.fm.properties"), icon: "info", onPress: () => properties(i, one) });
    actions.push({ label: t("g.common.delete"), icon: "trash-2", destructive: true, onPress: () => remove(paths) });
    showActionSheet({ title, actions });
  }

  function placesMenu(i: Index) {
    setActive(i);
    const first = places.storage[0]?.path;
    const actions: SheetAction[] = [{ label: t("g.fm.repos"), icon: "git-branch", onPress: () => goTo(i, { kind: "repos" }) }];
    for (const root of places.storage) {
      actions.push({ label: t(root.kind === "sd" ? "g.fm.sd" : "g.fm.internal"), icon: root.kind === "sd" ? "hard-drive" : "smartphone", onPress: () => goTo(i, { kind: "dir", path: root.path }) });
    }
    if (first) {
      actions.push(
        { label: t("g.fm.downloads"), icon: "download", onPress: () => goTo(i, { kind: "dir", path: `${first}/Download` }) },
        { label: t("g.fm.documents"), icon: "file-text", onPress: () => goTo(i, { kind: "dir", path: `${first}/Documents` }) }
      );
    }
    showActionSheet({ title: t("g.fm.places"), actions });
  }

  function options() {
    const sorting = (key: SortKey, label: string): SheetAction => ({
      label: t(label),
      icon: sort === key ? "check" : "bar-chart-2",
      onPress: () => setSort(key),
    });
    showActionSheet({
      title: t("g.fm.options"),
      actions: [
        { label: t(single ? "g.fm.twoPanes" : "g.fm.onePane"), icon: single ? "columns" : "square", onPress: () => setSingle((v) => !v) },
        { label: t(hidden ? "g.fm.hideHidden" : "g.fm.showHidden"), icon: hidden ? "eye-off" : "eye", onPress: () => setHidden((v) => !v) },
        sorting("name", "g.fm.sortName"),
        sorting("date", "g.fm.sortDate"),
        sorting("size", "g.fm.sortSize"),
        { label: t("g.fm.refresh"), icon: "refresh-cw", onPress: reload },
      ],
    });
  }

  async function grant() {
    if (access === "runtime") {
      const { READ_EXTERNAL_STORAGE: readKey, WRITE_EXTERNAL_STORAGE: writeKey } = PermissionsAndroid.PERMISSIONS;
      const result = await PermissionsAndroid.requestMultiple([readKey, writeKey]);
      // « Ne plus demander » : il ne reste que la page de l'application dans les réglages.
      if (result[writeKey] === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) Native?.fmOpenAccessSettings?.();
      reload();
    } else {
      Native?.fmOpenAccessSettings?.();
    }
  }

  // ─── Affichage ─────────────────────────────────────────────────────────────

  const header = (
    <ScreenHeader
      noBack
      title={t("tabs.files")}
      right={
        <View style={{ flexDirection: "row" }}>
          <IconBtn icon="upload-cloud" label={t("g.fm.upload")} onPress={() => router.push("/upload" as any)} />
          {available ? <IconBtn icon="more-vertical" label={t("g.fm.options")} onPress={options} /> : null}
        </View>
      }
    />
  );

  if (!available) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <AppBackground />
        {header}
        <Empty icon="folder" text={t("g.fm.unavailable")} hint={t("g.fm.unavailableHint")} />
      </View>
    );
  }

  const chosen = selection.pane === active ? selection.names : new Set<string>();
  const location = locations[active];
  const folder = folderOf(location);
  const there = folderOf(locations[other(active)]);
  const chosenRow = panes[active].rows?.find((r) => chosen.has(r.name));

  const tool = (icon: React.ComponentProps<typeof Feather>["name"], label: string, onPress: () => void, enabled = true) => (
    <Pressable
      key={label}
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      style={({ pressed }) => [styles.tool, { opacity: enabled ? 1 : 0.35 }, pressed && { backgroundColor: colors.secondary }]}
    >
      <Feather name={icon} size={19} color={colors.accent} />
      <Text numberOfLines={1} style={{ ...typography.caption, fontSize: 11, color: colors.foreground }}>
        {label}
      </Text>
    </Pressable>
  );

  const toolbar = chosen.size ? (
    <>
      {location.kind === "archive"
        ? tool("download", t("g.fm.extract"), () => there && void extract(location.file, there, location.inner, [...chosen]), !!there && !single)
        : null}
      {folder && !single ? tool("arrow-right-circle", t("g.fm.copyShort"), () => there && void transfer([...chosen].map((n) => joinPath(folder, n)), there, false), !!there && there !== folder) : null}
      {folder && !single ? tool("corner-up-right", t("g.fm.moveShort"), () => there && void transfer([...chosen].map((n) => joinPath(folder, n)), there, true), !!there && there !== folder) : null}
      {tool("more-horizontal", t("g.fm.more"), () => chosenRow && menu(active, chosenRow), !!chosenRow)}
      {tool("check-square", t("g.fm.all"), () => setSelection({ pane: active, names: new Set(panes[active].rows?.map((r) => r.name)) }))}
      {tool("x", t("g.fm.cancelSelection", { n: chosen.size }), clearSelection)}
    </>
  ) : (
    <>
      {tool("arrow-up", t("g.fm.up"), () => { const up = upFrom(location, places); if (up) goTo(active, up); }, !!upFrom(location, places))}
      {tool("folder-plus", t("g.files.new"), () =>
        showActionSheet({
          title: t("g.files.new"),
          actions: [
            { label: t("g.files.newFolder"), icon: "folder-plus", onPress: () => create("folder") },
            { label: t("g.files.newFile"), icon: "file-plus", onPress: () => create("file") },
          ],
        }), !!folder)}
      {tool("clipboard", clipboard ? t("g.fm.pasteCount", { n: clipboard.kind === "files" ? clipboard.sources.length : clipboard.names.length }) : t("g.fm.paste"), paste, !!clipboard && !!folder)}
      {!single ? tool("columns", t("g.fm.mirror"), () => goTo(other(active), location)) : null}
    </>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      {header}
      {access !== "granted" ? (
        <View style={[styles.banner, { borderColor: colors.border, backgroundColor: colors.card }]}>
          <Text style={{ flex: 1, ...typography.caption, fontSize: 12.5, color: colors.foreground }}>{t("g.fm.accessBody")}</Text>
          <Btn small variant="primary" label={t("g.fm.allow")} onPress={() => void grant()} />
        </View>
      ) : null}
      <View style={styles.panes}>
        {([0, 1] as const).map((i) =>
          single && i !== active ? null : (
            <Pane
              key={i}
              path={where(locations[i])}
              rows={panes[i].rows}
              error={panes[i].error}
              active={!single && i === active}
              selected={selection.pane === i ? selection.names : new Set()}
              canGoUp={!!upFrom(locations[i], places)}
              meta={(row) =>
                [row.dir ? "" : formatSize(row.size, units), row.mtime ? new Date(row.mtime).toLocaleDateString() : ""].filter(Boolean).join(" · ")
              }
              labels={{ empty: t(locations[i].kind === "repos" ? "g.fm.noRepos" : "g.files.empty"), up: t("g.fm.up"), places: t("g.fm.places"), select: t("g.fm.select") }}
              bottomSpace={space.md}
              onActivate={() => setActive(i)}
              onPlaces={() => placesMenu(i)}
              onUp={() => {
                setActive(i);
                const up = upFrom(locations[i], places);
                if (up) goTo(i, up);
              }}
              onOpen={(row) => open(i, row)}
              onToggle={(row) => toggle(i, row)}
              onMenu={(row) => menu(i, row)}
            />
          )
        )}
      </View>
      <View style={[styles.toolbar, { borderColor: colors.border, backgroundColor: colors.card, marginBottom: insets.bottom + TAB_BAR_SPACE + space.xs }]}>
        {toolbar}
      </View>

      <PromptModal
        visible={!!prompt}
        title={prompt?.title ?? ""}
        fields={prompt?.fields ?? []}
        confirmText={t("g.common.ok")}
        cancelText={t("msg.cancel")}
        onConfirm={(values) => {
          const current = prompt;
          setPrompt(null);
          current?.submit(values);
        }}
        onClose={() => setPrompt(null)}
      />

      <Modal visible={!!busy} transparent animationType="fade" onRequestClose={() => Native?.fmCancel?.()}>
        <View style={styles.backdrop}>
          <View style={[styles.box, { backgroundColor: colors.cardSolid, borderColor: colors.border }]}>
            <Text accessibilityRole="header" style={{ ...typography.title, color: colors.foreground }}>{busy}</Text>
            <Text numberOfLines={1} style={{ ...typography.caption, color: colors.mutedForeground, marginVertical: space.md }}>
              {progress ? t("g.fm.progress", { n: progress.files, size: formatSize(progress.bytes, units), name: progress.current }) : "…"}
            </Text>
            <Btn label={t("msg.cancel")} onPress={() => Native?.fmCancel?.()} />
          </View>
        </View>
      </Modal>

      <Modal visible={!!viewer} animationType="slide" onRequestClose={() => setViewer(null)}>
        <View style={{ flex: 1, backgroundColor: colors.background }}>
          <ScreenHeader
            title={viewer ? nameOf(viewer.path) : ""}
            onBack={() => setViewer(null)}
            right={
              viewer?.text != null && draft !== viewer.text ? (
                <IconBtn
                  icon="save"
                  label={t("g.fm.save")}
                  onPress={() => {
                    const path = viewer.path;
                    Native!.fmWriteText!(path, draft)
                      .then(() => {
                        setViewer({ path, text: draft });
                        showToast(t("g.fm.saved"));
                        reload();
                      })
                      .catch((e) => showAlert(t("g.fm.save"), message(e)));
                  }}
                />
              ) : null
            }
          />
          {viewer?.text == null ? (
            viewer ? <Image source={{ uri: toUri(viewer.path) }} style={{ flex: 1 }} contentFit="contain" /> : null
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.md, paddingBottom: insets.bottom + space.xxxl }}>
              <TextInput
                value={draft}
                onChangeText={setDraft}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={nameOf(viewer.path)}
                style={{ fontFamily: MONO, fontSize: 13, color: colors.foreground, textAlignVertical: "top", minHeight: 300 }}
              />
            </ScrollView>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  panes: { flex: 1, flexDirection: "row", gap: space.xs + 2, paddingHorizontal: space.xs + 2, paddingTop: space.xs + 2 },
  toolbar: { flexDirection: "row", marginHorizontal: space.xs + 2, marginTop: space.xs + 2, borderWidth: 1, borderRadius: radius.md, overflow: "hidden" },
  tool: { flex: 1, minHeight: touch.comfortable, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 2 },
  banner: { flexDirection: "row", alignItems: "center", gap: space.sm, margin: space.xs + 2, marginBottom: 0, padding: space.sm, borderWidth: 1, borderRadius: radius.md },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "center", padding: space.xl },
  box: { padding: space.lg, borderWidth: 1, borderRadius: radius.xl },
});
