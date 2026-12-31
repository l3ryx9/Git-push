/**
 * Aperçu avant synchronisation : ce qui partira, ce qui arrivera, les conflits probables
 * et les secrets repérés — avant de toucher au serveur. Regroupe aussi l'historique des
 * synchronisations et l'annulation du dernier commit non envoyé.
 */
import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Btn, Card, describeError, IconBtn, MONO, ProgressLine, progressText, ScreenHeader, SectionTitle, timeAgo } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showAlert, showConfirm } from "@/utils/dialogs";
import * as engine from "@/utils/git/engine";
import type { Change, CommitInfo, SyncPreview } from "@/utils/git/engine";
import { pullContainer } from "@/utils/git/sync";
import { syncHistory, type SyncLogEntry } from "@/utils/git/syncLog";
import { showToast } from "@/utils/toast";

const SHOWN = 30;

export default function PreviewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const c = repos.get(id);
  const op = repos.busy[id];
  const [data, setData] = useState<SyncPreview | null>(null);
  const [history, setHistory] = useState<SyncLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState<string | null>(null);

  const load = useCallback(async (online: boolean) => {
    setLoading(true);
    setError(null);
    try {
      if (online && c?.url) {
        try {
          await repos.run(id, "fetch", (ctx) => engine.fetchRemote(ctx));
          setOffline(null);
        } catch (e) {
          setOffline(describeError(e, t));
        }
      }
      setData(await repos.read(id, (ctx) => engine.previewSync(ctx)));
    } catch (e) {
      setError(describeError(e, t));
      setData(null);
    } finally {
      setHistory(await syncHistory(id));
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
    }, [load])
  );

  if (!c) return null;

  async function act(label: string, fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      if (done) showToast(done, "success", t(`g.op.${label}`));
    } catch (e) {
      showAlert(t(`g.op.${label}`), describeError(e, t));
    } finally {
      void load(false);
    }
  }

  const openConflicts = () => router.push({ pathname: "/repo/[id]/conflicts", params: { id } } as any);

  function push() {
    const run = () =>
      void act(
        "push",
        () =>
          repos.run(id, "push", async (ctx) => {
            const branch = await engine.currentBranch(ctx.dir);
            if (!branch) throw engine.codeError("NoBranch");
            await engine.pushRemote(ctx, branch);
          }),
        t("g.push.done")
      );
    if (!data?.secrets.length) return run();
    showConfirm({
      title: t("g.secrets.title"),
      message: t("g.secrets.pushBody", { list: secretList(data.secrets) }),
      confirmText: t("g.secrets.pushAnyway"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: run,
    });
  }

  const pull = () =>
    void act("pull", async () => {
      const outcome = await repos.withBusy(id, "pull", (onProgress) => pullContainer(id, onProgress));
      if (outcome.kind === "conflict") openConflicts();
      else showToast(t(`g.merge.${outcome.kind}`), "success", t("g.op.pull"));
    });

  const sync = () =>
    void act("sync", async () => {
      const sum = await repos.sync(id);
      if (sum.pulled === "conflict") openConflicts();
      else showToast(t("g.feedback.done"), "success", t("g.op.sync"));
    });

  function secretList(list: SyncPreview["secrets"]) {
    return list
      .slice(0, 6)
      .map((s) => `• ${s.path}${s.line ? `:${s.line}` : ""} (${t(`g.secrets.kind.${s.kind}`)})`)
      .join("\n");
  }

  function undo() {
    showConfirm({
      title: t("g.undo.title"),
      message: t("g.undo.body", { message: data?.ahead[0]?.message ?? "" }),
      confirmText: t("g.undo.confirm"),
      cancelText: t("msg.cancel"),
      onConfirm: () => void act("undo", () => repos.run(id, "undo", (ctx) => engine.undoLastCommit(ctx.dir)), t("g.undo.done")),
    });
  }

  function commitRows(list: CommitInfo[]) {
    return (
      <Card>
        {list.slice(0, SHOWN).map((x, i) => (
          <View key={x.oid} style={{ padding: 11, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}>
            <Text style={{ color: colors.foreground, fontSize: 13 }} numberOfLines={2}>{x.message}</Text>
            <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 3, fontFamily: MONO }} numberOfLines={1}>
              {x.oid.slice(0, 7)} · {x.author} · {timeAgo(x.time, t)}
            </Text>
          </View>
        ))}
        {list.length > SHOWN ? <Text style={{ color: colors.mutedForeground, fontSize: 11, padding: 11 }}>{t("g.preview.more", { n: list.length - SHOWN })}</Text> : null}
      </Card>
    );
  }

  function fileRows(list: Change[], to: string | null) {
    return (
      <Card style={{ marginTop: 8 }}>
        {list.slice(0, SHOWN).map((f, i) => (
          <Pressable
            accessibilityRole="button"
            key={f.path}
            onPress={() =>
              router.push({ pathname: "/repo/[id]/diff", params: { id, path: f.path, from: f.a ? data?.baseOid ?? "" : "", to: f.b ? to ?? "" : "" } } as any)
            }
            style={{ flexDirection: "row", alignItems: "center", gap: 9, padding: 11, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}
          >
            <Feather
              name={f.kind === "added" ? "plus-circle" : f.kind === "deleted" ? "minus-circle" : "edit-3"}
              size={14}
              color={f.kind === "added" ? colors.success : f.kind === "deleted" ? colors.destructive : colors.warning}
            />
            <Text style={{ flex: 1, color: colors.foreground, fontSize: 12, fontFamily: MONO }} numberOfLines={1} ellipsizeMode="head">{f.path}</Text>
            <Feather name="chevron-right" size={14} color={colors.mutedForeground} />
          </Pressable>
        ))}
        {list.length > SHOWN ? <Text style={{ color: colors.mutedForeground, fontSize: 11, padding: 11 }}>{t("g.preview.more", { n: list.length - SHOWN })}</Text> : null}
      </Card>
    );
  }

  function warning(icon: React.ComponentProps<typeof Feather>["name"], color: string, text: string, onPress?: () => void) {
    return (
      <Pressable
        accessibilityRole={onPress ? "button" : "text"}
        disabled={!onPress}
        onPress={onPress}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, marginTop: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: color, backgroundColor: colors.card }}
      >
        <Feather name={icon} size={15} color={color} />
        <Text style={{ flex: 1, color: colors.foreground, fontSize: 12, lineHeight: 18 }}>{text}</Text>
      </Pressable>
    );
  }

  const busy = !!op || loading;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader
        art="sync"
        title={t("g.preview.title")}
        subtitle={data ? `${data.branch} · ${c.remote}` : c.name}
        right={<IconBtn icon="refresh-cw" label={t("g.preview.refresh")} onPress={() => void load(true)} disabled={busy} />}
      />
      <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 30 }}>
        {loading ? <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} /> : null}
        <ProgressLine text={progressText(repos.progress[id], t)} />
        {error ? <Text style={{ color: colors.destructive, padding: 8 }}>{error}</Text> : null}
        {offline ? warning("wifi-off", colors.warning, `${t("g.preview.offline")}\n${offline}`) : null}
        {data ? (
          <>
            <Card style={{ padding: 14 }}>
              <Text style={{ color: colors.foreground, fontSize: 15, fontFamily: "Inter_700Bold" }}>
                {t("g.preview.summary", { ahead: data.ahead.length, behind: data.behind.length })}
              </Text>
              {!data.upstream ? <Text style={{ color: colors.mutedForeground, fontSize: 12, marginTop: 5 }}>{t("g.preview.newBranch")}</Text> : null}
              {!data.ahead.length && !data.behind.length ? (
                <Text style={{ color: colors.mutedForeground, fontSize: 12, marginTop: 5 }}>{t("g.preview.upToDate")}</Text>
              ) : null}
            </Card>
            {data.conflicts.length
              ? warning("alert-triangle", colors.destructive, t("g.preview.conflicts", { files: data.conflicts.slice(0, 5).join(", "), n: data.conflicts.length }))
              : null}
            {data.shared.length ? warning("git-merge", colors.warning, t("g.preview.shared", { n: data.shared.length })) : null}
            {data.secrets.length ? warning("key", colors.destructive, `${t("g.secrets.found")}\n${secretList(data.secrets)}`) : null}
            {data.uncommitted.length ? warning("edit-3", colors.warning, t("g.preview.uncommitted", { n: data.uncommitted.length })) : null}

            <View style={{ flexDirection: "row", gap: 8, marginTop: 14 }}>
              {data.behind.length ? (
                <Btn label={t("g.op.pull")} icon="arrow-down-circle" onPress={pull} disabled={busy || !!c.merge} style={{ flex: 1 }} />
              ) : null}
              <Btn
                label={t("g.op.push")}
                icon="arrow-up-circle"
                variant="primary"
                onPress={push}
                disabled={busy || !!c.merge || !c.url || data.localOid === data.remoteOid || data.behind.length > 0}
                style={{ flex: 1 }}
              />
            </View>
            <Btn label={t("g.repo.sync")} icon="refresh-cw" onPress={sync} disabled={busy || !!c.merge} style={{ marginTop: 8 }} />

            {data.ahead.length ? (
              <>
                <SectionTitle>{t("g.preview.outgoing", { n: data.ahead.length })}</SectionTitle>
                {commitRows(data.ahead)}
                {fileRows(data.outgoing, data.localOid)}
                <Btn small label={t("g.undo.title")} icon="rotate-ccw" onPress={undo} disabled={busy || !!c.merge} style={{ marginTop: 8 }} />
              </>
            ) : null}
            {data.behind.length ? (
              <>
                <SectionTitle>{t("g.preview.incoming", { n: data.behind.length })}</SectionTitle>
                {commitRows(data.behind)}
                {fileRows(data.incoming, data.remoteOid)}
              </>
            ) : null}
          </>
        ) : null}

        <SectionTitle>{t("g.history.title")}</SectionTitle>
        <Card>
          {history.length ? (
            history.slice(0, 15).map((h, i) => (
              <View key={`${h.at}-${i}`} style={{ flexDirection: "row", gap: 9, padding: 11, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}>
                <Feather name={h.ok ? "check-circle" : "x-circle"} size={15} color={h.ok ? colors.success : colors.destructive} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.foreground, fontSize: 12 }}>
                    {timeAgo(h.at, t)} · {t(`g.history.reason.${h.reason}`)}
                  </Text>
                  <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 2 }} numberOfLines={3}>
                    {h.error ??
                      (h.pulled === "conflict"
                        ? t("g.history.conflict")
                        : t("g.history.done", { n: h.committed ?? 0, push: h.pushed ? t("g.history.pushed") : t("g.history.notPushed") }))}
                  </Text>
                </View>
              </View>
            ))
          ) : (
            <Text style={{ color: colors.mutedForeground, fontSize: 12, padding: 14, textAlign: "center" }}>{t("g.history.empty")}</Text>
          )}
        </Card>
      </ScrollView>
    </View>
  );
}
