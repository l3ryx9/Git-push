/**
 * Tableau de bord de l'accueil : pour chaque dépôt cloné, la branche, les fichiers modifiés,
 * les commits à envoyer / recevoir, la dernière synchronisation, l'opération en cours et les
 * alertes. Les chiffres sont lus dans les dépôts (aucun accès réseau), un par un.
 */
import { Feather } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Badge, syncSummaryText } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import * as engine from "@/utils/git/engine";
import type { Container } from "@/utils/git/store";
import { formatCount } from "@/utils/git/safetyPure";
import { dashboardOrder, dashboardTotals, repoAlerts, type RepoStat } from "@/utils/homePure";

const SHOWN = 6;
type Stat = RepoStat & { branch: string | null; behindCapped?: boolean; aheadCapped?: boolean };
/** Dernières valeurs connues : affichées tout de suite au retour sur l'accueil. */
const known: Record<string, Stat> = {};

export function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const colors = useColors();
  const { t } = useI18n();
  const repos = useRepos();
  const reposRef = useRef(repos);
  useEffect(() => {
    reposRef.current = repos;
  });
  const [stats, setStats] = useState<Record<string, Stat>>({ ...known });

  const list = dashboardOrder<Container>(repos.containers);
  const shown = list.slice(0, SHOWN);
  const ids = shown.map((c) => c.id).join(",");
  // Une opération qui se termine (ou une synchro d'arrière-plan) relance la lecture.
  const version = shown.map((c) => `${repos.busy[c.id] ?? ""}:${c.lastSync?.at ?? 0}`).join(",");

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        for (const id of ids.split(",").filter(Boolean)) {
          if (cancelled) return;
          if (reposRef.current.busy[id]) continue;
          try {
            const stat = await reposRef.current.read(id, async (ctx) => {
              const branch = await engine.currentBranch(ctx.dir);
              const files = (await engine.getStatus(ctx.dir)).length;
              const ab = branch ? await engine.aheadBehind(ctx.dir, branch, ctx.remote) : null;
              return {
                branch,
                files,
                ahead: ab?.ahead ?? 0,
                behind: ab?.behind ?? 0,
                upstream: !!ab?.upstream,
                aheadCapped: ab?.aheadCapped,
                behindCapped: ab?.behindCapped,
              };
            });
            known[id] = stat;
            if (!cancelled) setStats((cur) => ({ ...cur, [id]: stat }));
          } catch {
            /* dépôt illisible : sa ligne reste sans chiffres, son écran affiche l'erreur */
          }
        }
      })();
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ids, version])
  );

  if (!list.length) return null;
  const totals = dashboardTotals(list, stats);

  const tile = (value: number, label: string, color: string) => (
    <View style={{ flex: 1, alignItems: "center", paddingVertical: 10 }}>
      <Text style={{ color, fontSize: 20, fontFamily: "Inter_700Bold" }}>{value}</Text>
      <Text style={{ color: colors.mutedForeground, fontSize: 11 }} numberOfLines={1}>{label}</Text>
    </View>
  );

  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 18, backgroundColor: colors.card, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border }}>
        {tile(totals.repos, t("g.dash.repos"), colors.foreground)}
        {tile(totals.files, t("g.dash.files"), totals.files ? colors.warning : colors.foreground)}
        {tile(totals.ahead, t("g.dash.ahead"), totals.ahead ? colors.accent : colors.foreground)}
        {tile(totals.alerts, t("g.dash.alerts"), totals.alerts ? colors.destructive : colors.foreground)}
      </View>
      {shown.map((c, i) => {
        const s = stats[c.id];
        const op = repos.busy[c.id];
        const alerts = repoAlerts(c, s);
        return (
          <Pressable
            accessibilityRole="button"
            key={c.id}
            onPress={() => onOpen(c.id)}
            style={{ padding: 12, gap: 5, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ flex: 1, color: colors.foreground, fontSize: 14, fontFamily: "Inter_600SemiBold" }} numberOfLines={1}>{c.name}</Text>
              <Badge icon="git-branch" label={s?.branch ?? c.branch ?? "—"} color={colors.violet} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {s ? (
                <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>
                  {t("g.dash.line", {
                    files: s.files,
                    ahead: s.upstream ? formatCount(s.ahead, s.aheadCapped) : "?",
                    behind: s.upstream ? formatCount(s.behind, s.behindCapped) : "?",
                  })}
                </Text>
              ) : null}
              <Text style={{ color: op ? colors.accent : colors.mutedForeground, fontSize: 11, flexShrink: 1 }} numberOfLines={1}>
                {op ? t(`g.op.${op}`) : syncSummaryText(c, t)}
              </Text>
            </View>
            {alerts.length ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Feather name="alert-triangle" size={12} color={alerts[0] === "behind" ? colors.warning : colors.destructive} />
                <Text style={{ flex: 1, color: alerts[0] === "behind" ? colors.warning : colors.destructive, fontSize: 11 }} numberOfLines={2}>
                  {alerts.map((a) => t(`g.dash.alert.${a}`)).join(" · ")}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
