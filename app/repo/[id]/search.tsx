/**
 * Recherche dans tous les fichiers du dépôt (texte ou symboles), et remplacement dans
 * plusieurs fichiers : rien n'est écrit avant l'aperçu et la confirmation.
 */
import { Feather } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DiffApprovalModal } from "@/components/AiUi";
import { AppBackground } from "@/components/AppBackground";
import { Btn, describeError, IconBtn, MONO, ScreenHeader } from "@/components/GitUi";
import { radius, space, touch, typography } from "@/constants/theme";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { symbols } from "@/utils/code/analyze";
import { applyReplace, planReplace, scanText, strictUtf8, type FileChange, type ScanIo } from "@/utils/code/repoScan";
import { getDraft } from "@/utils/code/tabs";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { unifiedDiff } from "@/utils/git/diff";
import { codeError } from "@/utils/git/engine";
import { listEntries, readBytes, writeTextDeep } from "@/utils/git/fs";
import { repoDir } from "@/utils/git/store";
import { runExclusive } from "@/utils/git/sync";
import { isTerminalBusy } from "@/utils/terminal/busy";
import { excerpt, findMatches } from "@/utils/textSearch";

type Hit = { path: string; line: number; text: string; kind?: string };
type Plan = { changes: FileChange[]; excluded: Set<string>; truncated: boolean };
type Mode = "text" | "symbols" | "replace";

const MAX_HITS = 200;
const io: ScanIo = { list: listEntries, read: readBytes };

export default function SearchScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const c = useRepos().get(id);
  const [mode, setMode] = useState<Mode>("text");
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [preview, setPreview] = useState<FileChange | null>(null);
  const [scanned, setScanned] = useState(0);
  const [running, setRunning] = useState(false);
  /** Numéro de la recherche en cours : une nouvelle saisie ou la sortie de l'écran annule l'ancienne. */
  const generation = useRef(0);

  useEffect(() => () => void generation.current++, []);

  const diff = useMemo(() => (preview ? unifiedDiff(preview.before, preview.after) : null), [preview]);

  if (!c) return null;
  const root = repoDir(c);

  /** Tout changement de critère périme les résultats affichés. */
  function reset() {
    generation.current++;
    setRunning(false);
    setHits(null);
    setPlan(null);
  }

  async function search(sensitive = caseSensitive) {
    // En remplacement, les espaces saisis comptent.
    const q = mode === "replace" ? query : query.trim();
    const run = ++generation.current;
    const cancelled = () => run !== generation.current;
    setPlan(null);
    if (!q) return setHits(null);
    setRunning(true);
    setHits(mode === "replace" ? null : []);
    setScanned(0);
    try {
      if (mode === "replace") {
        const next = await planReplace(io, root, q, replacement, sensitive, cancelled);
        if (cancelled()) return;
        // Un fichier avec une saisie non enregistrée n'est pas coché d'office.
        const excluded = new Set(next.changes.filter((f) => getDraft(id, f.path)).map((f) => f.path));
        setPlan({ ...next, excluded });
      } else {
        const found: Hit[] = [];
        let files = 0;
        const needle = sensitive ? q : q.toLowerCase();
        await scanText(
          io,
          root,
          (path, content) => {
            files++;
            const lines = content.split("\n");
            if (mode === "symbols") {
              for (const s of symbols(content, path)) {
                if (found.length >= MAX_HITS) break;
                if ((sensitive ? s.name : s.name.toLowerCase()).includes(needle)) found.push({ path, line: s.line, text: s.name, kind: s.kind });
              }
            } else {
              let last = -1;
              for (const m of findMatches(content, q, sensitive, MAX_HITS - found.length)) {
                if (m.line === last) continue;
                last = m.line;
                found.push({ path, line: m.line, text: excerpt(lines[m.line], m.start) });
              }
            }
            if (files % 20 === 0 && !cancelled()) {
              setHits([...found]);
              setScanned(files);
            }
            return found.length < MAX_HITS;
          },
          { cancelled }
        );
        if (cancelled()) return;
        setHits(found);
        setScanned(files);
      }
    } catch (e) {
      showAlert(t("g.search.title"), describeError(e, t));
    }
    if (!cancelled()) setRunning(false);
  }

  const selected = plan ? plan.changes.filter((f) => !plan.excluded.has(f.path)) : [];
  const total = selected.reduce((n, f) => n + f.count, 0);

  function toggle(path: string, include?: boolean) {
    setPlan((p) => {
      if (!p) return p;
      const excluded = new Set(p.excluded);
      if (include ?? excluded.has(path)) excluded.delete(path);
      else excluded.add(path);
      return { ...p, excluded };
    });
  }

  async function apply(changes: FileChange[]) {
    setRunning(true);
    try {
      const result = await runExclusive(id, async () => {
        if (isTerminalBusy(id)) throw codeError("TerminalBusy");
        return applyReplace(changes, {
          read: async (path) => {
            const bytes = await readBytes(`${root}/${path}`);
            return bytes ? strictUtf8(bytes) : null;
          },
          write: (path, text) => writeTextDeep(`${root}/${path}`, text),
        });
      });
      setPlan(null);
      showAlert(
        t("g.search.replaceDone", { n: result.written.length }),
        result.skipped.length ? t("g.search.replaceSkipped", { files: result.skipped.join(", ") }) : t("g.search.replaceReview")
      );
    } catch (e) {
      showAlert(t("g.find.replaceAll"), describeError(e, t));
    } finally {
      setRunning(false);
    }
  }

  function confirmApply() {
    showConfirm({
      title: t("g.find.replaceAll"),
      message: t("g.search.replaceBody", { n: total, files: selected.length, from: query, to: replacement }),
      confirmText: t("g.find.replaceAll"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: () => void apply(selected),
    });
  }

  const input = {
    minHeight: touch.min,
    color: colors.foreground,
    ...typography.body,
    fontFamily: MONO,
    backgroundColor: colors.input,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
  };
  const note = { ...typography.caption, color: colors.mutedForeground };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="editor" title={t("g.search.title")} subtitle={c.name} />
      <View style={{ flexDirection: "row", gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm }}>
        {(["text", "symbols", "replace"] as Mode[]).map((m) => (
          <Btn
            key={m}
            small
            label={t(`g.search.mode.${m}`)}
            variant={mode === m ? "primary" : undefined}
            onPress={() => {
              reset();
              setMode(m);
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: space.md, paddingTop: space.sm }}>
        <TextInput
          accessibilityLabel={t("g.find.query")}
          value={query}
          onChangeText={(v) => {
            setQuery(v);
            if (mode === "replace") reset();
          }}
          onSubmitEditing={() => void search()}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          placeholder={t(mode === "symbols" ? "g.search.symbolQuery" : "g.find.query")}
          placeholderTextColor={colors.mutedForeground}
          style={[input, { flex: 1 }]}
        />
        <IconBtn
          icon="type"
          label={t("g.find.case")}
          color={caseSensitive ? colors.accent : colors.mutedForeground}
          onPress={() => {
            setCaseSensitive(!caseSensitive);
            void search(!caseSensitive);
          }}
        />
        <IconBtn icon="search" label={t("g.search.title")} onPress={() => void search()} />
      </View>
      {mode === "replace" ? (
        <View style={{ paddingHorizontal: space.md, paddingTop: space.sm, gap: space.xs }}>
          <TextInput
            accessibilityLabel={t("g.find.replacement")}
            value={replacement}
            onChangeText={(v) => {
              setReplacement(v);
              reset();
            }}
            onSubmitEditing={() => void search()}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t("g.find.replacement")}
            placeholderTextColor={colors.mutedForeground}
            style={input}
          />
          <Text style={note}>{t("g.search.replaceHint")}</Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm }}>
        {running ? <ActivityIndicator size="small" color={colors.accent} /> : null}
        {hits ? <Text style={note}>{t("g.search.count", { n: hits.length >= MAX_HITS ? `${MAX_HITS}+` : hits.length, files: scanned })}</Text> : null}
        {plan ? (
          <Text style={[note, { flex: 1 }]}>
            {t("g.search.planCount", { files: plan.changes.length, n: plan.changes.reduce((n, f) => n + f.count, 0) })}
            {plan.truncated ? ` ${t("g.search.truncated")}` : ""}
          </Text>
        ) : null}
      </View>

      {mode === "replace" ? (
        <>
          <FlatList
            data={plan?.changes ?? []}
            extraData={plan?.excluded}
            keyExtractor={(f) => f.path}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <Text style={[note, { textAlign: "center", padding: space.xl }]}>{plan ? t("g.search.none") : running ? "" : t("g.search.previewHint")}</Text>
            }
            renderItem={({ item }) => {
              const on = !plan?.excluded.has(item.path);
              return (
                <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.sm, borderBottomWidth: 1, borderColor: colors.border }}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={item.path}
                    onPress={() => toggle(item.path)}
                    style={{ width: touch.min, height: touch.min, alignItems: "center", justifyContent: "center" }}
                  >
                    <Feather name={on ? "check-square" : "square"} size={20} color={on ? colors.accent : colors.mutedForeground} />
                  </Pressable>
                  <Pressable accessibilityRole="button" onPress={() => setPreview(item)} style={{ flex: 1, minHeight: touch.comfortable, justifyContent: "center", paddingVertical: space.xs }}>
                    <Text style={{ ...typography.code, fontFamily: MONO, color: colors.foreground }} numberOfLines={1} ellipsizeMode="head">
                      {item.path}
                    </Text>
                    <Text style={note}>
                      {t("g.search.occurrences", { n: item.count })}
                      {getDraft(id, item.path) ? ` · ${t("g.search.hasDraft")}` : ""}
                    </Text>
                  </Pressable>
                  <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
                </View>
              );
            }}
          />
          {plan?.changes.length ? (
            <View style={{ padding: space.md, paddingBottom: insets.bottom + space.md }}>
              <Btn variant="primary" icon="repeat" label={t("g.search.replaceIn", { n: selected.length })} onPress={confirmApply} disabled={!selected.length || running} />
            </View>
          ) : null}
        </>
      ) : (
        <FlatList
          data={hits ?? []}
          keyExtractor={(h) => `${h.path}:${h.line}:${h.kind ? h.text : ""}`}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + 30 }}
          ListEmptyComponent={
            <Text style={[note, { textAlign: "center", padding: space.xl }]}>
              {hits && !running ? t("g.search.none") : hits ? "" : t(mode === "symbols" ? "g.search.symbolHint" : "g.search.hint")}
            </Text>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                router.push({
                  pathname: "/repo/[id]/editor",
                  params: { id, path: item.path, ...(item.kind ? { line: String(item.line) } : { find: query.trim() }) },
                } as any)
              }
              style={{ paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: 1, borderColor: colors.border, minHeight: touch.min }}
            >
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.accent }} numberOfLines={1} ellipsizeMode="head">
                {item.path}:{item.line + 1}
              </Text>
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.foreground, marginTop: space.xs }} numberOfLines={2}>
                {item.kind ? `${item.kind} ${item.text}` : item.text}
              </Text>
            </Pressable>
          )}
        />
      )}

      <DiffApprovalModal
        visible={!!preview}
        title={preview?.path ?? ""}
        diff={diff}
        icon="repeat"
        acceptLabel={t("g.search.include")}
        rejectLabel={t("g.search.exclude")}
        onAccept={() => {
          if (preview) toggle(preview.path, true);
          setPreview(null);
        }}
        onReject={() => {
          if (preview) toggle(preview.path, false);
          setPreview(null);
        }}
      />
    </View>
  );
}
