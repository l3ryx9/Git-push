import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Btn, Card, describeError, Empty, IconBtn, MONO, PromptModal, ScreenHeader, SectionTitle, timeAgo } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showActionSheet } from "@/utils/actionSheet";
import { showAlert, showConfirm } from "@/utils/dialogs";
import * as backups from "@/utils/git/backups";
import type { Backup } from "@/utils/git/backups";
import { codeError, currentBranch, type GitCtx } from "@/utils/git/engine";
import * as history from "@/utils/git/history";
import type { History, MoveOutcome, RewriteAction, RewriteItem } from "@/utils/git/history";
import { restoreStash } from "@/utils/git/stash";
import { isTerminalBusy } from "@/utils/terminal/busy";
import { showToast } from "@/utils/toast";

interface Row extends RewriteItem {
  subject: string;
  published: boolean;
  time: number;
}
type Ask =
  | { kind: "reword"; oid: string; initial: string }
  | { kind: "newBranch"; items: RewriteItem[] }
  | { kind: "backupBranch"; ref: string };

const ACTIONS: RewriteAction[] = ["pick", "reword", "squash", "fixup", "drop"];

export default function RewriteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const [data, setData] = useState<History | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saved, setSaved] = useState<Backup[]>([]);
  const [branch, setBranch] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const busy = !!repos.busy[id];

  const load = useCallback(async () => {
    try {
      const res = await repos.read(id, async (ctx) => {
        const current = (await currentBranch(ctx.dir)) ?? "";
        const points = await backups.listBackups(ctx.dir);
        const h = await history.editableHistory(ctx.dir).catch((e) => {
          if (e?.code === "NothingToRewrite" || e?.code === "NoBranch") return null;
          throw e;
        });
        return { current, points, h };
      });
      setBranch(res.current);
      setSaved(res.points);
      setData(res.h);
      setRows(
        (res.h?.commits ?? []).map((c) => ({
          oid: c.oid,
          action: "pick" as const,
          subject: c.message.split("\n")[0],
          message: c.message,
          published: c.published,
          time: c.time,
        }))
      );
    } catch (e) {
      setRows([]);
      showAlert(t("g.rw.title"), describeError(e, t));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  async function act<T>(fn: (ctx: GitCtx) => Promise<T>, done: (r: T) => void, failed?: (e: any) => boolean) {
    try {
      const r = await repos.run(id, "rewrite", (ctx) => {
        if (isTerminalBusy(id)) throw codeError("TerminalBusy");
        return fn(ctx);
      });
      done(r);
    } catch (e) {
      if (!failed?.(e)) showAlert(t("g.rw.title"), describeError(e, t));
    }
    void load();
  }

  function report(r: MoveOutcome) {
    if (r.kind === "uptodate") return;
    if (r.emptied.length) showAlert(t("g.rw.title"), t("g.rw.emptied", { list: r.emptied.join(", ") }));
    showToast(r.kind === "branch" ? t("g.rw.branchDone", { name: r.name }) : t("g.rw.done"), "success", t("g.op.rewrite"));
  }

  const changed = !!rows && !!data && rows.some((r, i) => r.action !== "pick" || r.oid !== data.commits[i]?.oid);
  const items = (): RewriteItem[] =>
    (rows ?? []).map((r) => ({ oid: r.oid, action: r.action, message: r.action === "reword" ? r.message : undefined }));

  function apply() {
    if (!data) return;
    const plan = { base: data.base, head: data.head, items: items() };
    showConfirm({
      title: t("g.rw.title"),
      message: t("g.rw.confirmBody", { branch }),
      confirmText: t("g.rw.apply"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: () =>
        void act(
          (ctx) => history.rewrite(ctx, plan),
          report,
          (e) => {
            if (e?.code !== "RewritePublished") return false;
            showConfirm({
              title: t("g.rw.publishedTitle"),
              message: t("g.rw.publishedBody", { branch }),
              confirmText: t("g.rw.toBranch"),
              cancelText: t("msg.cancel"),
              onConfirm: () => setAsk({ kind: "newBranch", items: plan.items }),
            });
            return true;
          }
        ),
    });
  }

  const patch = (oid: string, change: Partial<Row>) => setRows((all) => all?.map((r) => (r.oid === oid ? { ...r, ...change } : r)) ?? null);
  function move(i: number, by: -1 | 1) {
    setRows((all) => {
      if (!all || !all[i + by]) return all;
      const next = all.slice();
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });
  }
  function choose(row: Row) {
    showActionSheet({
      title: row.subject,
      actions: ACTIONS.map((a) => ({
        label: t(`g.rw.${a}`),
        destructive: a === "drop",
        onPress: () => (a === "reword" ? setAsk({ kind: "reword", oid: row.oid, initial: row.message ?? row.subject }) : patch(row.oid, { action: a })),
      })),
    });
  }

  function backupActions(b: Backup) {
    showActionSheet({
      title: b.subject,
      actions: [
        { label: t("g.rw.restoreBranch"), icon: "git-branch", onPress: () => setAsk({ kind: "backupBranch", ref: b.ref }) },
        ...(b.kind === "stash"
          ? [{ label: t("g.rw.restoreStash"), icon: "archive" as const, onPress: () => void act((ctx) => restoreStash(ctx, b.ref), () => showToast(t("g.feedback.done"), "success", t("g.op.stash"))) }]
          : b.branch === branch && b.kind !== "branch"
            ? [
                {
                  label: t("g.rw.reset", { branch }),
                  icon: "rotate-ccw" as const,
                  onPress: () =>
                    showConfirm({
                      title: t("g.rw.reset", { branch }),
                      message: t("g.rw.resetBody", { branch, subject: b.subject }),
                      confirmText: t("g.rw.reset", { branch }),
                      cancelText: t("msg.cancel"),
                      destructive: true,
                      onConfirm: () => void act((ctx) => history.resetToBackup(ctx, b.ref), report),
                    }),
                },
              ]
            : []),
        {
          label: t("g.rw.forget"),
          icon: "trash-2",
          destructive: true,
          onPress: () =>
            showConfirm({
              title: t("g.rw.forget"),
              message: t("g.rw.forgetBody"),
              confirmText: t("g.rw.forget"),
              cancelText: t("msg.cancel"),
              destructive: true,
              onConfirm: () => void act((ctx) => backups.deleteBackup(ctx.dir, b.ref), () => undefined),
            }),
        },
      ],
    });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="history" title={t("g.rw.title")} subtitle={branch} />
      <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 30 }}>
        <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18, marginBottom: 12 }}>{t("g.rw.intro")}</Text>
        {rows === null ? (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 20 }} />
        ) : !rows.length ? (
          <Empty icon="git-commit" art="history" text={t("g.rw.none")} />
        ) : (
          <>
            <Text style={{ color: colors.mutedForeground, fontSize: 11, marginBottom: 8 }}>{t("g.rw.order")}</Text>
            <Card>
              {rows.map((r, i) => (
                <View key={r.oid} style={[{ padding: 12, gap: 8 }, i < rows.length - 1 && { borderBottomWidth: 1, borderColor: colors.border }]}>
                  <View>
                    <Text
                      numberOfLines={2}
                      style={{
                        color: r.action === "drop" ? colors.mutedForeground : colors.foreground,
                        textDecorationLine: r.action === "drop" ? "line-through" : "none",
                        fontSize: 13,
                        fontFamily: "Inter_500Medium",
                      }}
                    >
                      {r.action === "reword" ? r.message?.split("\n")[0] : r.subject}
                    </Text>
                    <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 3, fontFamily: MONO }}>
                      {r.oid.slice(0, 7)} · {timeAgo(r.time, t)}
                      {r.published ? ` · ${t("g.rw.pushed")}` : ""}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t(`g.rw.${r.action}`)} : ${r.subject}`}
                      onPress={() => choose(r)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        minHeight: 44,
                        paddingHorizontal: 12,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: r.action === "pick" ? colors.border : r.action === "drop" ? colors.destructive : colors.accent,
                        backgroundColor: colors.secondary,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 12, fontFamily: "Inter_600SemiBold" }}>{t(`g.rw.${r.action}`)}</Text>
                      <Feather name="chevron-down" size={13} color={colors.mutedForeground} />
                    </Pressable>
                    <View style={{ flex: 1 }} />
                    <IconBtn icon="arrow-up" label={t("g.rw.up")} disabled={i === 0} onPress={() => move(i, -1)} />
                    <IconBtn icon="arrow-down" label={t("g.rw.down")} disabled={i === rows.length - 1} onPress={() => move(i, 1)} />
                  </View>
                </View>
              ))}
            </Card>
            <Btn label={t("g.rw.apply")} icon="check" variant="primary" onPress={apply} disabled={!changed || busy} loading={repos.busy[id] === "rewrite"} style={{ marginTop: 12 }} />
          </>
        )}

        <SectionTitle>{t("g.rw.backups")}</SectionTitle>
        {!saved.length ? (
          <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18, paddingHorizontal: 4 }}>{t("g.rw.noBackups")}</Text>
        ) : (
          <Card>
            {saved.map((b, i) => (
              <Pressable
                key={b.ref}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => backupActions(b)}
                style={[{ flexDirection: "row", alignItems: "center", gap: 10, padding: 13 }, i < saved.length - 1 && { borderBottomWidth: 1, borderColor: colors.border }]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>
                    {b.subject}
                  </Text>
                  <Text numberOfLines={2} style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 3 }}>
                    {t(`g.rw.kind.${b.kind}`)} · {b.branch} · {b.oid.slice(0, 7)} · {timeAgo(b.time, t)}
                  </Text>
                </View>
                <Feather name="more-vertical" size={16} color={colors.mutedForeground} />
              </Pressable>
            ))}
          </Card>
        )}
      </ScrollView>
      <PromptModal
        visible={!!ask}
        title={ask?.kind === "reword" ? t("g.rw.newMessage") : t("g.stash.branchName")}
        fields={[
          ask?.kind === "reword"
            ? { key: "value", label: t("g.rw.newMessage"), initial: ask.initial, multiline: true }
            : { key: "value", label: t("g.stash.branchName"), initial: "" },
        ]}
        confirmText="OK"
        cancelText={t("msg.cancel")}
        onClose={() => setAsk(null)}
        onConfirm={(v) => {
          const current = ask;
          const value = (v.value ?? "").trim();
          setAsk(null);
          if (!current || !value) return;
          if (current.kind === "reword") patch(current.oid, { action: "reword", message: value });
          else if (current.kind === "newBranch" && data) {
            void act((ctx) => history.rewrite(ctx, { base: data.base, head: data.head, items: current.items, newBranch: value }), report);
          } else if (current.kind === "backupBranch") {
            void act((ctx) => backups.backupToBranch(ctx.dir, current.ref, value), () => showToast(t("g.rw.branchDone", { name: value }), "success", t("g.op.rewrite")));
          }
        }}
      />
    </View>
  );
}
