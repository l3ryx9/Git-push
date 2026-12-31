import AsyncStorage from "@react-native-async-storage/async-storage";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { useAiReady } from "@/components/AiUi";
import { Btn, IconBtn, MONO, ScreenHeader } from "@/components/GitUi";
import { radius, space, touch, typography } from "@/constants/theme";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showActionSheet } from "@/utils/actionSheet";
import { redactSecrets } from "@/utils/ai/pure";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { listEntries } from "@/utils/git/fs";
import { repoDir } from "@/utils/git/store";
import { excludeGeneratedFiles, prepareRuntimes, terminal, terminalAvailable, terminalCommands, type Runtimes } from "@/utils/terminal";
import { ansiLines, complete, completionDir, completionTarget, plainText, riskOf, shortCwd } from "@/utils/terminal/pure";
import { MAX_SESSIONS, type Notes } from "@/utils/terminal/sessions";

const ACK_KEY = "@terminal_ack";
// Secours si le PATH n'est pas listable : commandes présentes sur les Android courants.
const COMMON = ["cat", "cd", "clear", "cp", "echo", "find", "grep", "head", "ls", "mkdir", "mv", "pwd", "rm", "sed", "sh", "sort", "tail", "tar", "touch", "wc", "xargs"];

export default function TerminalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const repos = useRepos();
  const container = repos.get(id);

  useSyncExternalStore(terminal.subscribe, terminal.version, terminal.version);
  const [active, setActive] = useState<string | null>(null);
  const aiOk = useAiReady();
  const [input, setInput] = useState("");
  const [choices, setChoices] = useState<string[]>([]);
  const commands = useRef<string[]>([]);
  const [runtimes, setRuntimes] = useState<Runtimes>({ state: "loading" });
  const cursor = useRef<number | null>(null);
  const scroll = useRef<ScrollView>(null);
  const follow = useRef(true);

  const dir = container ? repoDir(container) : "";
  const name = container?.name ?? "";
  const repo = useMemo(() => ({ id, name, dir }), [id, name, dir]);
  const notes: Notes = useMemo(
    () => ({
      waiting: t("g.term.waiting"),
      code: (code) => t("g.term.code", { code }),
      stopped: t("g.term.stopped"),
      leftovers: (n) => t("g.term.leftovers", { n }),
      lost: (n) => t("g.term.lost", { n }),
      noDir: t("g.term.noDir"),
      tooMany: t("g.term.tooMany"),
      failed: (message) => t("g.term.failed", { message }),
    }),
    [t]
  );

  useEffect(() => {
    if (!repo.dir || !terminalAvailable) return;
    void terminal.open(repo, notes);
  }, [repo, notes]);

  useEffect(() => {
    if (!dir || !terminalAvailable) return;
    let alive = true;
    void prepareRuntimes()
      .then(async (next) => {
        // Avant toute commande npm ou Python, pour que la synchro ignore leurs dossiers.
        if (next.state === "ready") await excludeGeneratedFiles(dir).catch(() => undefined);
        if (!alive) return;
        setRuntimes(next);
        commands.current = await terminalCommands();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [dir]);

  const runtimeHint =
    runtimes.state === "ready"
      ? t("g.term.hintRuntimes", { list: Object.entries(runtimes.versions).map(([n, v]) => `${n} ${v}`).join(" · ") })
      : runtimes.state === "loading"
        ? t("g.term.preparing")
        : runtimes.state === "error"
          ? t("g.term.runtimeError", { message: runtimes.message })
          : t("g.term.hint");

  const sessions = terminal.list(id);
  const session = sessions.find((s) => s.id === active) ?? sessions[0];
  const output = session?.output ?? "";
  const lines = useMemo(() => ansiLines(output), [output]);

  if (!container) return null;

  const palette = [colors.mutedForeground, colors.destructive, colors.success, colors.warning, colors.info, colors.violet, colors.cyan, colors.foreground];
  const outside = session ? terminal.isOutside(session, dir) : false;

  function edit(value: string) {
    setInput(value);
    setChoices([]);
    cursor.current = null;
  }

  function execute(command: string) {
    if (!session) return;
    edit("");
    follow.current = true;
    void terminal.run(session.id, command);
  }

  /** Avertissement unique sur les droits du terminal, puis confirmation des commandes à risque. */
  async function submit() {
    if (!session) return;
    const line = input;
    if (session.running) {
      edit("");
      follow.current = true;
      if (!(await terminal.send(session.id, line))) setInput(line);
      return;
    }
    if (!line.trim()) return;

    if ((await AsyncStorage.getItem(ACK_KEY).catch(() => null)) !== "1") {
      showConfirm({
        title: t("g.term.aboutTitle"),
        message: t("g.term.about"),
        confirmText: t("g.term.understood"),
        cancelText: t("msg.cancel"),
        onConfirm: () => {
          void AsyncStorage.setItem(ACK_KEY, "1").then(() => confirmRisk(line), () => confirmRisk(line));
        },
      });
      return;
    }
    confirmRisk(line);
  }

  function confirmRisk(command: string) {
    if (!session) return;
    const risks = riskOf(command, dir, session.cwd);
    if (!risks.length) return execute(command);
    showConfirm({
      title: t("g.term.riskTitle"),
      message: `${command.trim()}\n\n${risks.map((r) => `• ${t(`g.term.risk.${r}`)}`).join("\n")}`,
      confirmText: t("g.term.run"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: () => execute(command),
    });
  }

  async function onTab() {
    if (!session) return;
    const target = completionTarget(input);
    let candidates: string[];
    if (target.command) candidates = commands.current.length ? [...commands.current, "cd", "clear", "exit"] : COMMON;
    else {
      try {
        const entries = await listEntries(completionDir(target, session.cwd));
        candidates = entries.map((e) => (e.isDir ? `${e.name}/` : e.name));
      } catch {
        candidates = [];
      }
    }
    const result = complete(target, candidates);
    setInput(result.value);
    setChoices(result.choices.slice(0, 30));
  }

  function browse(step: 1 | -1) {
    const history = terminal.history(id);
    if (!history.length) return;
    const from = cursor.current ?? history.length;
    const next = Math.min(history.length, Math.max(0, from + step));
    cursor.current = next;
    setInput(history[next] ?? "");
    setChoices([]);
  }

  function addSession() {
    const created = terminal.add(repo, notes);
    if (!created) return showAlert(t("g.term.title"), t("g.term.maxSessions", { n: MAX_SESSIONS }));
    setActive(created);
    edit("");
  }

  /** Met la fin de la sortie (jetons masqués) dans le champ de l'agent ; rien n'est envoyé sans toi. */
  function askAi() {
    const text = redactSecrets(plainText(output)).slice(-4000);
    router.navigate({ pathname: "/(tabs)/ai", params: { repo: id, prompt: t("term.askAiPrompt", { output: text }), n: String(Date.now()) } } as any);
  }

  function menu() {
    if (!session) return;
    showActionSheet({
      title: t("g.term.session", { n: session.number }),
      actions: [
        ...(aiOk ? [{ label: t("term.askAi"), icon: "zap" as const, disabled: !output, onPress: askAi }] : []),
        { label: t("g.term.share"), icon: "share-2", disabled: !output, onPress: () => void Share.share({ message: plainText(output) }) },
        { label: t("g.term.clear"), icon: "trash", disabled: !output, onPress: () => terminal.clear(session.id) },
        { label: t("g.term.aboutTitle"), icon: "info", onPress: () => showAlert(t("g.term.aboutTitle"), t("g.term.about")) },
        {
          label: t("g.term.close"),
          icon: "x-circle",
          destructive: true,
          disabled: sessions.length < 2 && !session.running,
          onPress: () => {
            const close = () =>
              void terminal.close(session.id).then(() => {
                if (!terminal.list(id).length) router.back();
                setActive(null);
              });
            if (!session.running) return close();
            showConfirm({
              title: t("g.term.close"),
              message: t("g.term.closeRunning"),
              confirmText: t("g.term.stop"),
              cancelText: t("msg.cancel"),
              destructive: true,
              onConfirm: close,
            });
          },
        },
      ],
    });
  }

  const key = (label: string, onPress: () => void, a11y: string = label) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={({ pressed }) => ({
        minWidth: touch.min,
        height: touch.min,
        paddingHorizontal: space.sm,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radius.sm,
        backgroundColor: pressed ? colors.elevated : colors.secondary,
      })}
    >
      <Text style={{ ...typography.code, fontFamily: MONO, fontSize: 14, color: colors.foreground }}>{label}</Text>
    </Pressable>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding">
      <AppBackground />
      <ScreenHeader
        title={t("g.term.title")}
        subtitle={container.name}
        onBack={() => router.back()}
        right={session ? <IconBtn icon="more-vertical" label={t("a11y.actions")} onPress={menu} /> : undefined}
      />

      {!terminalAvailable ? (
        <Text style={{ ...typography.body, color: colors.mutedForeground, padding: space.lg }}>{t("g.term.unavailable")}</Text>
      ) : !session ? null : (
        <>
          <View style={{ flexDirection: "row", gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.sm, alignItems: "center" }}>
            {sessions.map((s) => (
              <Btn
                key={s.id}
                small
                label={`${sessions.length < 3 ? t("g.term.session", { n: s.number }) : s.number}${s.running ? " •" : ""}`}
                variant={s.id === session.id ? "primary" : "secondary"}
                onPress={() => {
                  setActive(s.id);
                  edit("");
                  follow.current = true;
                }}
              />
            ))}
            {sessions.length < MAX_SESSIONS ? <IconBtn icon="plus" label={t("g.term.new")} onPress={addSession} /> : null}
          </View>

          <ScrollView
            ref={scroll}
            style={{ flex: 1, marginHorizontal: space.md, borderRadius: radius.md, backgroundColor: colors.codeBg, borderWidth: 1, borderColor: colors.border }}
            contentContainerStyle={{ padding: space.md }}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={64}
            onScroll={({ nativeEvent: e }) => {
              follow.current = e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 40;
            }}
            onContentSizeChange={() => {
              if (follow.current) scroll.current?.scrollToEnd({ animated: false });
            }}
          >
            {output ? (
              <Text selectable style={{ ...typography.code, fontFamily: MONO, color: colors.foreground }}>
                {lines.map((spans, i) => (
                  <Text key={i}>
                    {spans.map((s, j) => (
                      <Text key={j} style={{ color: s.color === undefined ? undefined : palette[s.color % 8], fontWeight: s.bold ? "bold" : "normal" }}>
                        {s.text}
                      </Text>
                    ))}
                    {i < lines.length - 1 ? "\n" : ""}
                  </Text>
                ))}
              </Text>
            ) : (
              <Text style={{ ...typography.code, fontFamily: MONO, color: colors.mutedForeground }}>{runtimeHint}</Text>
            )}
          </ScrollView>

          <Text numberOfLines={1} ellipsizeMode="head" style={{ ...typography.code, fontFamily: MONO, color: outside ? colors.warning : colors.accent, paddingHorizontal: space.lg, paddingTop: space.sm }}>
            {session.running ? t("g.term.running") : `${shortCwd(session.cwd, dir, container.name)} $`}
            {outside ? `  ${t("g.term.outside")}` : ""}
          </Text>

          {choices.length ? (
            <ScrollView horizontal keyboardShouldPersistTaps="always" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm }}>
              {choices.map((c) =>
                key(c, () => {
                  const target = completionTarget(input);
                  edit(complete({ ...target, prefix: c }, [c]).value);
                })
              )}
            </ScrollView>
          ) : null}

          <ScrollView horizontal keyboardShouldPersistTaps="always" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm }}>
            {session.running ? <Btn small variant="danger" icon="square" label={t("g.term.stop")} onPress={() => void terminal.stop(session.id)} /> : null}
            {session.running ? key(t("g.term.eof"), () => void terminal.endInput(session.id)) : null}
            {key("Tab", () => void onTab(), t("g.term.complete"))}
            {key("↑", () => browse(-1), t("g.term.previous"))}
            {key("↓", () => browse(1), t("g.term.next"))}
            {["/", "-", "|", "*", ">", "~"].map((symbol) => key(symbol, () => edit(input + symbol)))}
          </ScrollView>

          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingBottom: insets.bottom + space.sm }}>
            <TextInput
              value={input}
              onChangeText={edit}
              onSubmitEditing={() => void submit()}
              submitBehavior="submit"
              returnKeyType="send"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              // Android : ce clavier désactive les suggestions, qui modifient les commandes.
              keyboardType={Platform.OS === "android" ? "visible-password" : "default"}
              accessibilityLabel={session.running ? t("g.term.inputRunning") : t("g.term.input")}
              placeholder={session.running ? t("g.term.inputRunning") : t("g.term.input")}
              placeholderTextColor={colors.mutedForeground}
              style={{ flex: 1, minHeight: touch.comfortable, paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.input, color: colors.foreground, fontFamily: MONO, fontSize: 14 }}
            />
            <IconBtn icon="send" label={t("g.term.run")} color={colors.accent} onPress={() => void submit()} />
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}
