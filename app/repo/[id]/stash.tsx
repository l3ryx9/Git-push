import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Btn, Card, describeError, Empty, Field, MONO, PromptModal, ScreenHeader, SectionTitle, timeAgo } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showActionSheet } from "@/utils/actionSheet";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { codeError, type GitCtx } from "@/utils/git/engine";
import * as stash from "@/utils/git/stash";
import type { StashEntry } from "@/utils/git/stash";
import { isTerminalBusy } from "@/utils/terminal/busy";
import { showToast } from "@/utils/toast";

export default function StashScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const [list, setList] = useState<StashEntry[] | null>(null);
  const [message, setMessage] = useState("");
  const [untracked, setUntracked] = useState(true);
  const [branchFor, setBranchFor] = useState<StashEntry | null>(null);
  const busy = !!repos.busy[id];

  const load = useCallback(async () => {
    try {
      setList(await repos.read(id, (ctx) => stash.listStashes(ctx.dir)));
    } catch (e) {
      setList([]);
      showAlert(t("g.stash.title"), describeError(e, t));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  /** Une opération sous le verrou du dépôt, jamais pendant qu'une commande du terminal écrit. */
  async function act<T>(fn: (ctx: GitCtx) => Promise<T>, done: (r: T) => void) {
    try {
      const r = await repos.run(id, "stash", (ctx) => {
        if (isTerminalBusy(id)) throw codeError("TerminalBusy");
        return fn(ctx);
      });
      done(r);
    } catch (e) {
      showAlert(t("g.stash.title"), describeError(e, t));
    } finally {
      void load();
    }
  }

  const save = () =>
    void act(
      (ctx) => stash.pushStash(ctx, { message, includeUntracked: untracked }),
      (r) => {
        setMessage("");
        if (r.kept.length) showAlert(t("g.stash.title"), t("g.stash.kept", { files: r.kept.slice(0, 6).join(", ") }));
        else showToast(t("g.stash.saved", { n: r.files }), "success", t("g.op.stash"));
      }
    );
  const apply = (s: StashEntry, drop: boolean) =>
    void act(
      // L'entrée est retrouvée par son identifiant : la liste a pu bouger (terminal).
      async (ctx) => stash.applyStash(ctx, await position(ctx, s.oid), { drop }),
      () => showToast(t("g.stash.applied"), "success", t("g.op.stash"))
    );

  async function position(ctx: GitCtx, oid: string): Promise<number> {
    const found = (await stash.listStashes(ctx.dir)).find((x) => x.oid === oid);
    if (!found) throw codeError("StashMissing");
    return found.index;
  }

  function actions(s: StashEntry) {
    showActionSheet({
      title: s.message,
      actions: [
        { label: t("g.stash.apply"), icon: "download", onPress: () => apply(s, false) },
        { label: t("g.stash.pop"), icon: "log-out", onPress: () => apply(s, true) },
        { label: t("g.stash.branch"), icon: "git-branch", onPress: () => setBranchFor(s) },
        {
          label: t("g.stash.drop"),
          icon: "trash-2",
          destructive: true,
          onPress: () =>
            showConfirm({
              title: t("g.stash.drop"),
              message: t("g.stash.dropBody", { name: s.message }),
              confirmText: t("g.stash.drop"),
              cancelText: t("msg.cancel"),
              destructive: true,
              onConfirm: () =>
                void act(
                  async (ctx) => stash.dropStash(ctx.dir, await position(ctx, s.oid)),
                  () => undefined
                ),
            }),
        },
      ],
    });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="changes" title={t("g.stash.title")} />
      <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 30 }} keyboardShouldPersistTaps="handled">
        <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18, marginBottom: 12 }}>{t("g.stash.intro")}</Text>
        <Card style={{ padding: 12, gap: 10 }}>
          <Field label={t("g.stash.message")} value={message} onChangeText={setMessage} />
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: untracked }}
            onPress={() => setUntracked((v) => !v)}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}
          >
            <Feather name={untracked ? "check-square" : "square"} size={19} color={untracked ? colors.accent : colors.mutedForeground} />
            <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{t("g.stash.untracked")}</Text>
          </Pressable>
          <Btn label={t("g.stash.save")} icon="archive" variant="primary" onPress={save} disabled={busy} loading={repos.busy[id] === "stash"} />
        </Card>

        <SectionTitle>{t("g.stash.title")}</SectionTitle>
        {list === null ? (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 20 }} />
        ) : !list.length ? (
          <Empty icon="archive" art="changes" text={t("g.stash.none")} />
        ) : (
          <Card>
            {list.map((s, i) => (
              <Pressable
                key={`${s.oid}-${i}`}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => actions(s)}
                style={[{ flexDirection: "row", alignItems: "center", gap: 10, padding: 13 }, i < list.length - 1 && { borderBottomWidth: 1, borderColor: colors.border }]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 13, fontFamily: "Inter_500Medium" }}>
                    {s.message}
                  </Text>
                  <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 3, fontFamily: MONO }}>
                    stash@{`{${s.index}}`} · {timeAgo(s.time, t)}
                  </Text>
                </View>
                <Feather name="more-vertical" size={16} color={colors.mutedForeground} />
              </Pressable>
            ))}
          </Card>
        )}
      </ScrollView>
      <PromptModal
        visible={!!branchFor}
        title={t("g.stash.branch")}
        fields={[{ key: "name", label: t("g.stash.branchName"), initial: "" }]}
        confirmText={t("g.stash.branch")}
        cancelText={t("msg.cancel")}
        onClose={() => setBranchFor(null)}
        onConfirm={(v) => {
          const s = branchFor;
          setBranchFor(null);
          if (s) void act(async (ctx) => stash.stashToBranch(ctx, await position(ctx, s.oid), (v.name ?? "").trim()), () => showToast(t("g.stash.applied"), "success", t("g.op.stash")));
        }}
      />
    </View>
  );
}
