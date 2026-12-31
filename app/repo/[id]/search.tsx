/** Recherche d'un texte dans tous les fichiers du dépôt ; un résultat ouvre l'éditeur dessus. */
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { IconBtn, MONO, ScreenHeader } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { isBinary } from "@/utils/git/diff";
import { decodeUtf8, listEntries, readBytes } from "@/utils/git/fs";
import { repoDir } from "@/utils/git/store";
import { excerpt, findMatches } from "@/utils/textSearch";

type Hit = { path: string; line: number; text: string };

const SKIP_DIRS = new Set([".git", "node_modules", "build", "dist", ".gradle", ".expo"]);
const MAX_FILE = 512 * 1024;
const MAX_FILES = 4000;
const MAX_HITS = 200;

export default function SearchScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const c = useRepos().get(id);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [scanned, setScanned] = useState(0);
  const [running, setRunning] = useState(false);
  /** Numéro de la recherche en cours : une nouvelle saisie ou la sortie de l'écran annule l'ancienne. */
  const generation = useRef(0);

  useEffect(() => () => void generation.current++, []);

  if (!c) return null;
  const root = repoDir(c);

  async function search(sensitive = caseSensitive) {
    const q = query.trim();
    const run = ++generation.current;
    if (!q) return setHits(null);
    setRunning(true);
    setHits([]);
    setScanned(0);
    const found: Hit[] = [];
    let files = 0;
    const queue = [""];
    while (queue.length && found.length < MAX_HITS && files < MAX_FILES && run === generation.current) {
      const dir = queue.shift()!;
      const entries = await listEntries(dir ? `${root}/${dir}` : root).catch(() => []);
      for (const e of entries) {
        if (run !== generation.current || found.length >= MAX_HITS || files >= MAX_FILES) break;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDir) {
          if (!SKIP_DIRS.has(e.name)) queue.push(rel);
          continue;
        }
        if (e.size > MAX_FILE) continue;
        files++;
        const bytes = await readBytes(e.path).catch(() => null);
        if (!bytes || isBinary(bytes)) continue;
        const content = decodeUtf8(bytes);
        const lines = content.split("\n");
        let lastLine = -1;
        for (const m of findMatches(content, q, sensitive, MAX_HITS - found.length)) {
          if (m.line === lastLine) continue;
          lastLine = m.line;
          found.push({ path: rel, line: m.line, text: excerpt(lines[m.line], m.start) });
        }
        if (files % 20 === 0 && run === generation.current) {
          setHits([...found]);
          setScanned(files);
        }
      }
    }
    if (run !== generation.current) return;
    setHits([...found]);
    setScanned(files);
    setRunning(false);
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="editor" title={t("g.search.title")} subtitle={c.name} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingTop: 10 }}>
        <TextInput
          accessibilityLabel={t("g.find.query")}
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void search()}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          placeholder={t("g.find.query")}
          placeholderTextColor={colors.mutedForeground}
          style={{ flex: 1, minHeight: 44, color: colors.foreground, fontSize: 14, backgroundColor: colors.input, borderRadius: 10, paddingHorizontal: 12 }}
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
      {hits ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 8 }}>
          {running ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>
            {t("g.search.count", { n: hits.length >= MAX_HITS ? `${MAX_HITS}+` : hits.length, files: scanned })}
          </Text>
        </View>
      ) : null}
      <FlatList
        data={hits ?? []}
        keyExtractor={(h) => `${h.path}:${h.line}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 30 }}
        ListEmptyComponent={
          <Text style={{ color: colors.mutedForeground, fontSize: 12, textAlign: "center", padding: 24 }}>
            {hits && !running ? t("g.search.none") : hits ? "" : t("g.search.hint")}
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: "/repo/[id]/editor", params: { id, path: item.path, find: query.trim() } } as any)}
            style={{ paddingHorizontal: 14, paddingVertical: 9, borderBottomWidth: 1, borderColor: colors.border }}
          >
            <Text style={{ color: colors.accent, fontSize: 11, fontFamily: MONO }} numberOfLines={1} ellipsizeMode="head">
              {item.path}:{item.line + 1}
            </Text>
            <Text style={{ color: colors.foreground, fontSize: 12, fontFamily: MONO, marginTop: 2 }} numberOfLines={2}>{item.text}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}
