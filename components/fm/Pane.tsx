/** Un volet du gestionnaire de fichiers : fil d'Ariane et liste. */
import { Feather } from "@expo/vector-icons";
import React from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { PressableScale, tapFeedback } from "@/components/GitUi";
import { withAlpha } from "@/constants/colors";
import { radius, space, touch, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { isArchiveName, isImageName, type FmEntry } from "@/utils/fm/model";

export interface PaneRow extends FmEntry {
  /** Icône imposée (dépôts, emplacements). */
  icon?: React.ComponentProps<typeof Feather>["name"];
}

const iconOf = (row: PaneRow): React.ComponentProps<typeof Feather>["name"] =>
  row.icon ?? (row.link ? "link" : row.dir ? "folder" : isArchiveName(row.name) ? "archive" : isImageName(row.name) ? "image" : "file-text");

export function Pane({
  path,
  rows,
  error,
  active,
  selected,
  canGoUp,
  meta,
  labels,
  bottomSpace,
  onActivate,
  onPlaces,
  onUp,
  onOpen,
  onToggle,
  onMenu,
}: {
  path: string;
  rows: PaneRow[] | null;
  error: string | null;
  active: boolean;
  selected: Set<string>;
  canGoUp: boolean;
  meta: (row: PaneRow) => string;
  labels: { empty: string; up: string; places: string; select: string };
  bottomSpace: number;
  onActivate: () => void;
  onPlaces: () => void;
  onUp: () => void;
  onOpen: (row: PaneRow) => void;
  onToggle: (row: PaneRow) => void;
  onMenu: (row: PaneRow) => void;
}) {
  const colors = useColors();
  // Les derniers dossiers sont les plus utiles : on coupe le début du chemin.
  const parts = path.split(" › ");
  const title = parts[parts.length - 1];
  const above = parts.slice(0, -1).join(" › ");
  return (
    <View
      onTouchStart={onActivate}
      style={[styles.pane, { borderColor: active ? withAlpha(colors.accent, 0.6) : colors.border, backgroundColor: colors.card }]}
    >
      <Pressable
        onPress={onPlaces}
        accessibilityRole="button"
        accessibilityLabel={`${labels.places} : ${path}`}
        style={({ pressed }) => [styles.head, { borderColor: colors.border }, active && { backgroundColor: colors.greenBg }, pressed && { opacity: 0.7 }]}
      >
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} ellipsizeMode="head" style={{ ...typography.caption, fontSize: 11, color: colors.mutedForeground }}>
            {above || labels.places}
          </Text>
          <Text numberOfLines={1} style={{ ...typography.label, color: active ? colors.accent : colors.foreground }}>
            {title}
          </Text>
        </View>
        <Feather name="chevron-down" size={14} color={colors.mutedForeground} />
      </Pressable>
      {canGoUp ? (
        <Pressable onPress={onUp} accessibilityRole="button" accessibilityLabel={labels.up} style={({ pressed }) => [styles.row, { borderColor: colors.border }, pressed && { backgroundColor: colors.secondary }]}>
          <View style={styles.icon}>
            <Feather name="corner-left-up" size={16} color={colors.mutedForeground} />
          </View>
          <Text style={{ ...typography.body, color: colors.mutedForeground }}>..</Text>
        </Pressable>
      ) : null}
      {error ? (
        <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>
      ) : rows === null ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: space.xl }} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.name}
          extraData={selected}
          initialNumToRender={14}
          windowSize={9}
          contentContainerStyle={{ paddingBottom: bottomSpace }}
          ListEmptyComponent={<Text style={[styles.note, { color: colors.mutedForeground }]}>{labels.empty}</Text>}
          renderItem={({ item: row }) => {
            const on = selected.has(row.name);
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => onOpen(row)}
                onLongPress={() => {
                  tapFeedback();
                  onMenu(row);
                }}
                style={({ pressed }) => [styles.row, { borderColor: colors.border }, on && { backgroundColor: withAlpha(colors.accent, 0.18) }, pressed && { backgroundColor: colors.secondary }]}
              >
                <PressableScale
                  hitSlop={6}
                  haptic
                  onPress={() => onToggle(row)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`${labels.select} ${row.name}`}
                  contentStyle={[styles.icon, { borderRadius: radius.xs, backgroundColor: on ? colors.primary : row.dir ? colors.greenBg : "transparent" }]}
                >
                  <Feather name={on ? "check" : iconOf(row)} size={16} color={on ? colors.primaryForeground : row.dir || isArchiveName(row.name) ? colors.accent : colors.mutedForeground} />
                </PressableScale>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={2} style={{ ...typography.body, fontSize: 13, lineHeight: 17, color: colors.foreground }}>
                    {row.name}
                  </Text>
                  {meta(row) ? (
                    <Text numberOfLines={1} style={{ ...typography.caption, fontSize: 11, color: colors.mutedForeground }}>
                      {meta(row)}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pane: { flex: 1, borderWidth: 1, borderRadius: radius.md, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: touch.min, paddingHorizontal: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: touch.comfortable, paddingHorizontal: space.xs + 2, paddingVertical: space.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  icon: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  note: { ...typography.body, fontSize: 13, textAlign: "center", padding: space.lg },
});
