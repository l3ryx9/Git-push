/**
 * Aperçu HTML/CSS/JS d'un fichier du dépôt, saisies non enregistrées comprises.
 * La sécurité est décrite dans utils/code/webPreview.ts et docs/EDITEUR.md.
 * (« preview.tsx » est autre chose : l'aperçu avant synchronisation.)
 */
import { Feather } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppBackground } from "@/components/AppBackground";
import { describeError, IconBtn, MONO, ScreenHeader } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { getDraft } from "@/utils/code/tabs";
import {
  buildPreview,
  dirOf,
  findPreviewPage,
  isPage,
  MAX_ASSET,
  parseMessage,
  PREVIEW_BASE,
  realInsideRepo,
  resolveRef,
  type Level,
  type PreviewIo,
} from "@/utils/code/webPreview";
import { showConfirm } from "@/utils/dialogs";
import { encodeUtf8, pathInfo, readBytes } from "@/utils/git/fs";
import { safeRouteRelPath } from "@/utils/git/securityPure";
import { repoDir } from "@/utils/git/store";
import { Native } from "@/utils/native";

type Log = { id: number; level: Level; text: string };
type Place = { page: string; hash: string };
type Built = { key: string; html: string; drafts: string[]; unused: string | null };
const MAX_TRAIL = 20;

export default function WebPreviewRoute() {
  const { id, path = "" } = useLocalSearchParams<{ id: string; path: string }>();
  return <WebPreviewScreen key={`${id}/${path}`} id={id} path={path} />;
}

function WebPreviewScreen({ id, path }: { id: string; path: string }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardState().isVisible;
  const { t } = useI18n();
  const repos = useRepos();
  // AUDIT-008 : un lien avec « .. » ne doit pas sortir du dépôt.
  const rel = safeRouteRelPath(path);
  const c = rel ? repos.get(id) : undefined;
  const root = c ? repoDir(c) : "";

  const [trail, setTrail] = useState<Place[]>([]);
  const [online, setOnline] = useState(false);
  const [run, setRun] = useState(0);
  const [built, setBuilt] = useState<Built | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [open, setOpen] = useState(false);
  const current = trail[trail.length - 1] as Place | undefined;

  // La console est mise à jour par paquets : une page bavarde ne fige pas l'écran.
  const sequence = useRef(0);
  const pending = useRef<Log[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const addLog = useCallback((level: Level, text: string) => {
    if (pending.current.length < 200) pending.current.push({ id: ++sequence.current, level, text });
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      const added = pending.current.splice(0);
      setLogs((previous) => [...previous, ...added].slice(-300));
    }, 150);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Faux si le fichier est un lien symbolique qui mène hors du dépôt (créé au terminal). */
  const inRepo = (abs: string) => !Native?.realPath || realInsideRepo(Native.realPath(abs), Native.realPath(root));

  async function exists(file: string): Promise<boolean> {
    if (getDraft(id, file)) return true;
    const info = await pathInfo(`${root}/${file}`);
    return info.exists && !info.isDirectory;
  }

  const source = (drafts: Set<string>): PreviewIo => ({
    async read(file) {
      const abs = `${root}/${file}`;
      const info = await pathInfo(abs);
      if (info.exists && !inRepo(abs)) return "refused";
      const draft = getDraft(id, file);
      if (draft) {
        drafts.add(file);
        return encodeUtf8(draft.text);
      }
      if (!info.exists || info.isDirectory) return null;
      return info.size > MAX_ASSET ? "tooBig" : readBytes(abs);
    },
  });

  useEffect(() => {
    if (!root || !rel) return;
    let cancelled = false;
    setBuilt(null);
    setProblem(null);
    (async () => {
      try {
        if (!current) {
          const page = await findPreviewPage(rel, exists);
          if (cancelled) return;
          if (page) setTrail([{ page, hash: "" }]);
          else setProblem(t("g.web.noIndex"));
          return;
        }
        const drafts = new Set<string>();
        const result = await buildPreview(source(drafts), current.page, { online, hash: current.hash, webRoot: dirOf(trail[0].page) });
        if (cancelled) return;
        if (!result) {
          setProblem(t("g.web.note.missing", { ref: current.page }));
          return;
        }
        clearTimeout(timer.current);
        timer.current = undefined;
        pending.current = [];
        setLogs(result.notes.map((n) => ({ id: ++sequence.current, level: "warn" as const, text: t(`g.web.note.${n.kind}`, { ref: n.ref }) })));
        setBuilt({
          key: `${run}|${online}|${trail.length}|${current.page}`,
          html: result.html,
          drafts: [...drafts],
          unused: trail.length === 1 && !isPage(rel) && !result.used.includes(rel) ? rel : null,
        });
      } catch (e) {
        if (!cancelled) setProblem(describeError(e, t));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, rel, current, online, run]);

  async function navigate(href: string) {
    if (!current) return;
    const target = resolveRef(current.page, href, dirOf(trail[0].page));
    if (target.kind === "keep") return;
    if (target.kind === "external") return addLog("warn", t("g.web.link", { ref: href }));
    if (target.kind === "refused") return addLog("warn", t("g.web.note.refused", { ref: href }));
    if (!isPage(target.path)) return addLog("warn", t("g.web.note.unsupported", { ref: href }));
    if (!(await exists(target.path))) return addLog("warn", t("g.web.note.missing", { ref: href }));
    const next = { page: target.path, hash: target.hash };
    // La première page reste : c'est elle qui fixe la racine du site.
    setTrail((all) => (all.length < MAX_TRAIL ? [...all, next] : [all[0], ...all.slice(2), next]));
  }

  function onMessage(raw: string) {
    const message = parseMessage(raw);
    if (!message) return;
    switch (message.gp) {
      case "console":
        return addLog(message.level, message.text);
      case "full":
        return addLog("warn", t("g.web.full"));
      case "blocked":
        return message.ref.startsWith(PREVIEW_BASE)
          ? addLog("warn", t("g.web.dynamic", { ref: message.ref.slice(PREVIEW_BASE.length) }))
          : addLog("warn", t("g.web.blocked", { ref: message.ref }));
      case "failed":
        // Internet coupé, l'échec est déjà signalé comme « bloqué ».
        return online ? addLog("warn", t("g.web.failed", { ref: message.ref })) : undefined;
      case "redirect":
        setOpen(true);
        return addLog("warn", t("g.web.redirect", { ref: message.ref }));
      case "navigate":
        return void navigate(message.href);
    }
  }

  function toggleOnline() {
    if (online) return setOnline(false);
    showConfirm({
      title: t("g.web.netTitle"),
      message: t("g.web.netBody"),
      confirmText: t("g.web.netAllow"),
      cancelText: t("msg.cancel"),
      onConfirm: () => setOnline(true),
    });
  }

  if (!c) return null;
  const errors = logs.filter((l) => l.level === "error").length;
  const tint: Record<Level, string> = {
    log: colors.foreground,
    info: colors.foreground,
    debug: colors.mutedForeground,
    warn: colors.warning,
    error: colors.destructive,
  };
  const info = { color: colors.mutedForeground, fontSize: 12, paddingHorizontal: 12, paddingVertical: 4 };

  return (
    // Sans cela, le clavier couvrirait les champs de la page prévisualisée.
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding">
      <AppBackground />
      <ScreenHeader
        art="editor"
        title={t("g.web.title")}
        subtitle={current?.page ?? path}
        onBack={() => router.back()}
        right={
          <View style={{ flexDirection: "row" }}>
            {trail.length > 1 ? <IconBtn icon="corner-up-left" label={t("g.web.back")} onPress={() => setTrail((all) => all.slice(0, -1))} /> : null}
            <IconBtn
              icon={online ? "wifi" : "wifi-off"}
              label={t(online ? "g.web.netCut" : "g.web.netAllow")}
              color={online ? colors.warning : undefined}
              onPress={toggleOnline}
            />
            <IconBtn icon="refresh-cw" label={t("g.web.reload")} onPress={() => setRun((n) => n + 1)} />
          </View>
        }
      />
      <Text style={[info, online && { color: colors.warning }]}>{t(online ? "g.web.online" : "g.web.offline")}</Text>
      {built?.drafts.length ? <Text style={[info, { color: colors.warning }]}>{t("g.web.drafts", { files: built.drafts.join(", ") })}</Text> : null}
      {built?.unused ? <Text style={[info, { color: colors.warning }]}>{t("g.web.unused", { file: built.unused, page: current?.page ?? "" })}</Text> : null}
      <View style={{ flex: 1 }}>
        {problem ? (
          <Text style={{ color: colors.foreground, padding: 20, textAlign: "center" }}>{problem}</Text>
        ) : !built ? (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />
        ) : (
          <WebView
            key={built.key}
            source={{ html: built.html, baseUrl: PREVIEW_BASE }}
            // « * » : sinon la WebView ouvrirait les autres adresses dans le navigateur du téléphone.
            originWhitelist={["*"]}
            onShouldStartLoadWithRequest={(request) => request.url === PREVIEW_BASE || request.url.startsWith("about:")}
            onMessage={(e) => onMessage(e.nativeEvent.data)}
            javaScriptEnabled
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            mixedContentMode="never"
            cacheEnabled={false}
            thirdPartyCookiesEnabled={false}
            geolocationEnabled={false}
            onRenderProcessGone={() => setProblem(t("g.web.crashed"))}
            style={{ flex: 1, backgroundColor: "#ffffff" }}
          />
        )}
      </View>
      <View style={{ paddingBottom: keyboardOpen ? 0 : insets.bottom, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((v) => !v)}
            style={{ flex: 1, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 }}
          >
            <Feather name={open ? "chevron-down" : "chevron-up"} size={18} color={colors.foreground} />
            <Text style={{ color: colors.foreground, fontSize: 13 }}>{t("g.web.console", { n: logs.length })}</Text>
            {errors ? <Text style={{ color: colors.destructive, fontSize: 13 }}>{t("g.web.errors", { n: errors })}</Text> : null}
          </Pressable>
          {open && logs.length ? <IconBtn icon="trash-2" label={t("g.web.clear")} onPress={() => setLogs([])} /> : null}
        </View>
        {open ? (
          <FlatList
            data={logs}
            keyExtractor={(l) => String(l.id)}
            style={{ maxHeight: 220 }}
            ListEmptyComponent={<Text style={info}>{t("g.web.empty")}</Text>}
            renderItem={({ item }) => (
              <Text selectable style={{ color: tint[item.level], fontFamily: MONO, fontSize: 12, paddingHorizontal: 12, paddingVertical: 3 }}>
                {item.text}
              </Text>
            )}
          />
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}
