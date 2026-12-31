import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Btn, describeError, MONO, ScreenHeader, Segmented } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { safeRouteRelPath } from "@/utils/git/securityPure";
import { showAlert } from "@/utils/dialogs";
import { codeError } from "@/utils/git/engine";
import { changeBlocks, type LineBlock, type LineRow } from "@/utils/git/linesPure";
import { applyLines, linePair, type LinePair, type LineSide } from "@/utils/git/partial";
import { isTerminalBusy } from "@/utils/terminal/busy";

type Item = { key: string; block: LineBlock; row?: LineRow };

/** Préparer ou retirer un fichier ligne par ligne. */
export default function LinesScreen() {
  const { id, path: raw = "" } = useLocalSearchParams<{ id: string; path: string }>();
  const path = safeRouteRelPath(raw) ?? ""; // un lien externe ne doit pas sortir du dépôt
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const [side, setSide] = useState<LineSide>("stage");
  const [pair, setPair] = useState<LinePair | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [working, setWorking] = useState(false);

  const load = useCallback(
    async (which: LineSide) => {
      setPair(null);
      setSelected(new Set());
      try {
        setPair(await repos.read(id, (ctx) => linePair(ctx.dir, path, which)));
      } catch (e) {
        showAlert(path, describeError(e, t));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, path]
  );
  useFocusEffect(
    useCallback(() => {
      void load(side);
    }, [load, side])
  );

  const items = useMemo<Item[]>(() => {
    if (!pair?.ok) return [];
    return changeBlocks(pair.from, pair.to).flatMap((block, b) => [
      { key: `h${b}`, block },
      ...block.rows.map((row, i) => ({ key: `${b}:${i}`, block, row })),
    ]);
  }, [pair]);

  function toggle(ops: number[]) {
    setSelected((old) => {
      const next = new Set(old);
      const all = ops.every((o) => next.has(o));
      for (const o of ops) {
        if (all) next.delete(o);
        else next.add(o);
      }
      return next;
    });
  }

  async function apply() {
    if (!pair?.ok || !selected.size) return;
    setWorking(true);
    try {
      await repos.read(id, (ctx) => {
        if (isTerminalBusy(id)) throw codeError("TerminalBusy");
        return applyLines(ctx.dir, path, side, selected, pair);
      });
    } catch (e) {
      showAlert(path, describeError(e, t));
    } finally {
      setWorking(false);
      void load(side);
    }
  }

  // Côté « préparées », la comparaison va de l'index vers le dernier commit : on inverse les signes.
  const sign = (row: LineRow) => (side === "stage" ? row.t : (-row.t as LineRow["t"]));

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="changes" title={t("g.lines.title")} subtitle={path} />
      <View style={{ paddingHorizontal: 12, paddingTop: 10, gap: 8 }}>
        <Segmented
          value={side}
          onChange={setSide}
          options={[
            { value: "stage", label: t("g.lines.stage") },
            { value: "unstage", label: t("g.lines.unstage") },
          ]}
        />
        <Text style={{ color: colors.mutedForeground, fontSize: 11, lineHeight: 16 }}>{t("g.lines.hint")}</Text>
      </View>
      {!pair ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />
      ) : !pair.ok ? (
        <Text style={{ color: colors.mutedForeground, padding: 20, textAlign: "center" }}>{t(`g.lines.${pair.reason}`)}</Text>
      ) : !items.length ? (
        <Text style={{ color: colors.mutedForeground, padding: 20, textAlign: "center" }}>{t("g.lines.none")}</Text>
      ) : (
        <FlatList
          style={{ flex: 1, marginTop: 8 }}
          data={items}
          extraData={selected}
          keyExtractor={(x) => x.key}
          initialNumToRender={60}
          renderItem={({ item }) => {
            const row = item.row;
            if (!row) {
              const ops = item.block.rows.filter((r) => r.t !== 0).map((r) => r.op);
              return (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => toggle(ops)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingHorizontal: 10, backgroundColor: colors.diffHunkBg }}
                >
                  <Feather name={ops.every((o) => selected.has(o)) ? "check-square" : "square"} size={16} color={colors.info} />
                  <Text style={{ color: colors.info, fontFamily: MONO, fontSize: 12 }}>{item.block.header}</Text>
                </Pressable>
              );
            }
            const s = sign(row);
            const on = row.t !== 0 && selected.has(row.op);
            return (
              <Pressable
                accessibilityRole={row.t === 0 ? "text" : "checkbox"}
                accessibilityState={row.t === 0 ? undefined : { checked: on }}
                disabled={row.t === 0}
                onPress={() => toggle([row.op])}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  minHeight: row.t === 0 ? 20 : 34,
                  paddingHorizontal: 10,
                  backgroundColor: s === 1 ? colors.diffAddBg : s === -1 ? colors.diffDelBg : "transparent",
                }}
              >
                <View style={{ width: 16 }}>
                  {row.t !== 0 ? <Feather name={on ? "check-square" : "square"} size={15} color={on ? colors.accent : colors.mutedForeground} /> : null}
                </View>
                <Text style={{ flex: 1, fontFamily: MONO, fontSize: 12, lineHeight: 18, color: s === 1 ? colors.diffAdd : s === -1 ? colors.diffDel : colors.foreground }}>
                  {s === 1 ? "+ " : s === -1 ? "− " : "  "}
                  {row.text}
                </Text>
              </Pressable>
            );
          }}
        />
      )}
      <View style={{ padding: 12, paddingBottom: insets.bottom + 12, gap: 8 }}>
        <Text style={{ color: colors.mutedForeground, fontSize: 11, lineHeight: 16 }}>{t("g.lines.sync")}</Text>
        <Btn
          label={t(side === "stage" ? "g.lines.doStage" : "g.lines.doUnstage", { n: selected.size })}
          icon="check"
          variant="primary"
          disabled={!selected.size || working}
          loading={working}
          onPress={() => void apply()}
        />
      </View>
    </View>
  );
}
