/** Tags du dépôt : création (légère ou annotée), envoi et suppression locale ou distante. */
import { Feather } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Card, describeError, Empty, IconBtn, MONO, ProgressLine, progressText, PromptModal, ScreenHeader } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showActionSheet } from "@/utils/actionSheet";
import { showAlert, showConfirm } from "@/utils/dialogs";
import * as engine from "@/utils/git/engine";
import type { TagInfo } from "@/utils/git/engine";
import { showToast } from "@/utils/toast";

export default function TagsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const c = repos.get(id);
  const [tags, setTags] = useState<TagInfo[] | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setTags(await repos.read(id, (ctx) => engine.listTags(ctx.dir)));
    } catch (e) {
      showAlert(t("g.tags.title"), describeError(e, t));
      setTags([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  if (!c) return null;

  async function act(fn: () => Promise<unknown>, done: string) {
    try {
      await fn();
      showToast(done, "success", t("g.tags.title"));
    } catch (e) {
      showAlert(t("g.tags.title"), describeError(e, t));
    } finally {
      void load();
    }
  }

  const fetchTags = () => void act(() => repos.run(id, "fetch", (ctx) => engine.fetchRemote(ctx, ctx.remote, true)), t("g.tags.fetched"));

  function create(values: Record<string, string>) {
    setAdding(false);
    const name = (values.name ?? "").trim();
    if (!name) return;
    void act(() => repos.run(id, "tag", (ctx) => engine.createTag(ctx, name, values.message)), t("g.tags.created", { name }));
  }

  function actions(tag: TagInfo) {
    showActionSheet({
      title: tag.name,
      message: tag.message || tag.target.slice(0, 10),
      actions: [
        {
          label: t("g.tags.push"),
          icon: "upload-cloud",
          disabled: !c?.url,
          onPress: () =>
            showConfirm({
              title: t("g.tags.push"),
              message: t("g.tags.pushBody", { name: tag.name, remote: c?.remote ?? "origin" }),
              confirmText: t("g.tags.push"),
              cancelText: t("msg.cancel"),
              onConfirm: () => void act(() => repos.run(id, "push", (ctx) => engine.pushTag(ctx, tag.name)), t("g.push.done")),
            }),
        },
        {
          label: t("g.tags.deleteLocal"),
          icon: "trash-2",
          destructive: true,
          onPress: () =>
            showConfirm({
              title: t("g.tags.deleteLocal"),
              message: t("g.tags.deleteLocalBody", { name: tag.name }),
              confirmText: t("g.common.delete"),
              cancelText: t("msg.cancel"),
              destructive: true,
              onConfirm: () => void act(() => repos.run(id, "delete", (ctx) => engine.deleteTag(ctx.dir, tag.name)), t("g.feedback.done")),
            }),
        },
        {
          label: t("g.tags.deleteRemote"),
          icon: "cloud-off",
          destructive: true,
          disabled: !c?.url,
          onPress: () =>
            showConfirm({
              title: t("g.tags.deleteRemote"),
              message: t("g.tags.deleteRemoteBody", { name: tag.name, remote: c?.remote ?? "origin" }),
              confirmText: t("g.common.delete"),
              cancelText: t("msg.cancel"),
              destructive: true,
              onConfirm: () => void act(() => repos.run(id, "delete", (ctx) => engine.deleteRemoteTag(ctx, tag.name)), t("g.feedback.done")),
            }),
        },
      ],
    });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader
        art="history"
        title={t("g.tags.title")}
        subtitle={c.name}
        right={
          <View style={{ flexDirection: "row" }}>
            <IconBtn icon="download-cloud" label={t("g.tags.fetch")} onPress={fetchTags} disabled={!c.url || !!repos.busy[id]} />
            <IconBtn icon="plus" label={t("g.tags.new")} onPress={() => setAdding(true)} />
          </View>
        }
      />
      <ProgressLine text={progressText(repos.progress[id], t)} />
      {!tags ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 30 }}>
          {tags.length ? (
            <Card>
              {tags.map((tag, i) => (
                <Pressable
                  accessibilityRole="button"
                  key={tag.name}
                  onPress={() => actions(tag)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 13, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}
                >
                  <Feather name="tag" size={15} color={colors.accent} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.foreground, fontSize: 14, fontFamily: "Inter_600SemiBold" }} numberOfLines={1}>{tag.name}</Text>
                    <Text style={{ color: colors.mutedForeground, fontSize: 11, fontFamily: MONO }} numberOfLines={1}>
                      {tag.target.slice(0, 7)}
                      {tag.message ? ` · ${tag.message.split("\n")[0]}` : ""}
                    </Text>
                  </View>
                  <Feather name="more-vertical" size={15} color={colors.mutedForeground} />
                </Pressable>
              ))}
            </Card>
          ) : (
            <Empty icon="tag" text={t("g.tags.empty")} hint={t("g.tags.hint")} />
          )}
        </ScrollView>
      )}
      <PromptModal
        visible={adding}
        title={t("g.tags.new")}
        fields={[
          { key: "name", label: t("g.tags.name"), placeholder: "v1.0.0" },
          { key: "message", label: t("g.tags.message"), placeholder: t("g.tags.messagePh") },
        ]}
        confirmText={t("g.common.ok")}
        cancelText={t("msg.cancel")}
        onConfirm={create}
        onClose={() => setAdding(false)}
      />
    </View>
  );
}
