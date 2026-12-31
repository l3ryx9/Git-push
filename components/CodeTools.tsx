/** Barres et panneaux de l'éditeur : onglets, touches de code, suggestions, symboles. */
import { Feather } from "@expo/vector-icons";
import React, { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { IconBtn, MONO } from "@/components/GitUi";
import { radius, space, touch, typography } from "@/constants/theme";
import { useI18n } from "@/context/LanguageContext";
import { useColors } from "@/hooks/useColors";
import type { CodeSymbol } from "@/utils/code/analyze";

export function EditorTabs({
  paths,
  active,
  isDirty,
  onSelect,
  onClose,
  children,
}: {
  paths: string[];
  active: string;
  isDirty: (path: string) => boolean;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  /** Boutons affichés à droite des onglets. */
  children?: React.ReactNode;
}) {
  const colors = useColors();
  const { t } = useI18n();
  const base = (p: string) => p.split("/").pop() ?? p;
  // Deux fichiers de même nom : on ajoute le dossier.
  const label = (p: string) => (paths.some((o) => o !== p && base(o) === base(p)) ? p.split("/").slice(-2).join("/") : base(p));
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.sm, gap: space.xs, borderBottomWidth: 1, borderColor: colors.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: space.xs, paddingVertical: space.xs }}>
        {paths.map((p) => (
          <View
            key={p}
            style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.sm, backgroundColor: p === active ? colors.secondary : "transparent" }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={p}
              accessibilityState={{ selected: p === active }}
              onPress={() => onSelect(p)}
              style={{ minHeight: touch.min, justifyContent: "center", paddingLeft: space.sm, paddingRight: p === active ? 0 : space.sm }}
            >
              <Text numberOfLines={1} style={{ ...typography.code, fontFamily: MONO, color: p === active ? colors.foreground : colors.mutedForeground, maxWidth: 170 }}>
                {label(p)}
                {isDirty(p) ? " •" : ""}
              </Text>
            </Pressable>
            {p === active ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t("g.code.closeTab")} onPress={() => onClose(p)} hitSlop={8} style={{ padding: space.sm }}>
                <Feather name="x" size={14} color={colors.mutedForeground} />
              </Pressable>
            ) : null}
          </View>
        ))}
      </ScrollView>
      {children}
    </View>
  );
}

export type CodeKey = { label: string; hint: string; onPress: () => void; disabled?: boolean };

/** Suggestions puis touches de code, au-dessus du clavier (qui reste ouvert). */
export function CodeKeys({ suggestions, onPick, keys }: { suggestions: string[]; onPick: (word: string) => void; keys: CodeKey[] }) {
  const colors = useColors();
  const row = (items: React.ReactNode) => (
    <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs, paddingHorizontal: space.sm }}>
      {items}
    </ScrollView>
  );
  const chip = (key: string, label: string, hint: string, onPress: () => void, color: string, disabled?: boolean) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={hint}
      disabled={disabled}
      onPress={onPress}
      style={{ minWidth: touch.min, minHeight: touch.min, alignItems: "center", justifyContent: "center", paddingHorizontal: space.sm, borderRadius: radius.sm, backgroundColor: colors.secondary, opacity: disabled ? 0.4 : 1 }}
    >
      <Text style={{ ...typography.code, fontFamily: MONO, color }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ gap: space.xs, paddingVertical: space.xs, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
      {suggestions.length ? row(suggestions.map((w) => chip(w, w, w, () => onPick(w), colors.accent))) : null}
      {row(keys.map((k) => chip(k.hint, k.label, k.hint, k.onPress, colors.foreground, k.disabled)))}
    </View>
  );
}

/** Liste des symboles du fichier, et « aller à la ligne ». */
export function OutlineModal({
  visible,
  symbols,
  lineCount,
  onPick,
  onClose,
}: {
  visible: boolean;
  symbols: CodeSymbol[];
  lineCount: number;
  onPick: (line: number) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const number = /^\d+$/.test(query.trim()) ? Number(query.trim()) : 0;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? symbols.filter((s) => s.name.toLowerCase().includes(q)) : symbols;
  }, [symbols, query]);

  function pick(line: number) {
    setQuery("");
    onPick(line);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top + space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.sm }}>
          <TextInput
            accessibilityLabel={t("g.code.outlineQuery")}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => number > 0 && pick(Math.min(number, lineCount) - 1)}
            placeholder={t("g.code.outlineQuery")}
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ flex: 1, minHeight: touch.min, color: colors.foreground, ...typography.code, fontFamily: MONO, backgroundColor: colors.input, borderRadius: radius.md, paddingHorizontal: space.md }}
          />
          <IconBtn icon="x" label={t("msg.cancel")} onPress={onClose} />
        </View>
        {number > 0 ? (
          <Pressable accessibilityRole="button" onPress={() => pick(Math.min(number, lineCount) - 1)} style={{ padding: space.lg }}>
            <Text style={{ ...typography.body, color: colors.accent }}>{t("g.code.goLine", { n: Math.min(number, lineCount) })}</Text>
          </Pressable>
        ) : null}
        <FlatList
          data={shown}
          keyExtractor={(s) => `${s.line}:${s.name}`}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + space.lg }}
          ListEmptyComponent={number ? null : <Text style={{ ...typography.body, color: colors.mutedForeground, textAlign: "center", padding: space.lg }}>{t("g.code.noSymbols")}</Text>}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => pick(item.line)}
              style={{ flexDirection: "row", gap: space.sm, alignItems: "center", minHeight: touch.min, paddingHorizontal: space.lg, borderBottomWidth: 1, borderColor: colors.border }}
            >
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.mutedForeground, width: 72 }} numberOfLines={1}>
                {item.kind}
              </Text>
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.foreground, flex: 1 }} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.mutedForeground }}>{item.line + 1}</Text>
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}
