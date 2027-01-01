/** Lancer un workflow GitHub Actions : choix du workflow, de la branche et de ses réglages. */
import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { forgeErrorText, useForgeRef } from "@/components/ForgeUi";
import { Btn, Card, Empty, Field, ScreenHeader, SectionTitle, Segmented } from "@/components/GitUi";
import { PickerModal } from "@/components/PickerModal";
import { useI18n } from "@/context/LanguageContext";
import { useColors } from "@/hooks/useColors";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { dispatchWorkflow, listBranches, listWorkflows, readRepoFile, type Workflow } from "@/utils/forge";
import { showToast } from "@/utils/toast";
import { dispatchInputs, dispatchPayload, type DispatchInput } from "@/utils/workflowDispatch";

type Launchable = Workflow & { inputs: DispatchInput[] };

export default function DispatchScreen() {
  const ref = useForgeRef();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [list, setList] = useState<Launchable[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  /** Seule la dernière lecture demandée s'affiche (changements de branche rapprochés). */
  const request = useRef(0);

  const load = useCallback(
    async (wanted?: string) => {
      const mine = ++request.current;
      setList(null);
      setError(null);
      try {
        let name = wanted;
        if (!name) {
          const all = await listBranches(ref);
          name = all.default ?? all.names[0] ?? "main";
          setBranches(all.names);
        }
        setBranch(name);
        const workflows = await listWorkflows(ref);
        const read = await Promise.all(
          workflows.map(async (w) => {
            try {
              const inputs = dispatchInputs(await readRepoFile(ref, w.path, name!));
              return inputs ? { ...w, inputs } : null;
            } catch (e: any) {
              // Fichier absent de cette branche : ce workflow n'y est pas lançable.
              if (e?.data?.statusCode === 404) return null;
              throw e;
            }
          })
        );
        if (mine !== request.current) return;
        const found = read.filter((w): w is Launchable => !!w);
        setList(found);
        setSelected(found[0]?.id ?? null);
        setValues({});
      } catch (e) {
        if (mine !== request.current) return;
        setError(forgeErrorText(e, t));
        setList([]);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ref.project]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const workflow = list?.find((w) => w.id === selected);
  const value = (def: DispatchInput) => values[def.name] ?? def.default;
  const set = (name: string, v: string) => setValues((old) => ({ ...old, [name]: v }));

  function run() {
    if (!workflow) return;
    const { inputs, missing } = dispatchPayload(workflow.inputs, values);
    if (missing) {
      showAlert(t("f.dispatch.title"), t("f.dispatch.missing", { name: missing }));
      return;
    }
    const detail = Object.entries(inputs)
      .map(([k, v]) => `• ${k} : ${v}`)
      .join("\n");
    // Un workflow peut publier ou modifier le dépôt : les réglages sont relus avant l'envoi.
    showConfirm({
      title: t("f.dispatch.title"),
      message: `${t("f.dispatch.confirmBody", { name: workflow.name, branch })}${detail ? `\n\n${detail}` : ""}`,
      confirmText: t("f.dispatch.run"),
      cancelText: t("msg.cancel"),
      onConfirm: () => void send(workflow.id, inputs),
    });
  }

  async function send(id: number, inputs: Record<string, string>) {
    setBusy(true);
    try {
      await dispatchWorkflow(ref, id, branch, inputs);
      showToast(t("f.dispatch.started"), "success", "GitHub Actions");
      router.back();
    } catch (e) {
      showAlert("GitHub Actions", forgeErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const label = { color: colors.foreground, fontSize: 14, fontFamily: "Inter_500Medium" } as const;
  const hint = { color: colors.mutedForeground, fontSize: 11, lineHeight: 15 } as const;

  function field(def: DispatchInput) {
    const title = def.required ? `${def.name} *` : def.name;
    if (def.type === "boolean") {
      return (
        <View key={def.name} style={{ marginBottom: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={[label, { flex: 1 }]}>{title}</Text>
            <Switch accessibilityLabel={def.name} value={value(def) === "true"} onValueChange={(v) => set(def.name, v ? "true" : "false")} trackColor={{ true: colors.primary }} />
          </View>
          {def.description ? <Text style={hint}>{def.description}</Text> : null}
        </View>
      );
    }
    if (def.type === "choice" && def.options.length) {
      return (
        <View key={def.name}>
          <Text style={[label, { marginBottom: 6 }]}>{title}</Text>
          {def.description ? <Text style={[hint, { marginBottom: 6 }]}>{def.description}</Text> : null}
          <Segmented value={value(def)} onChange={(v) => set(def.name, v)} options={def.options.map((o) => ({ value: o, label: o }))} />
        </View>
      );
    }
    return <Field key={def.name} label={title} value={value(def)} onChangeText={(v) => set(def.name, v)} hint={def.description || undefined} />;
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding">
      <AppBackground />
      <ScreenHeader art="forge" title={t("f.dispatch.title")} subtitle={ref.project} />
      {list === null ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />
      ) : error ? (
        <View style={{ padding: 20 }}>
          <Text style={{ color: colors.destructive, marginBottom: 12 }}>{error}</Text>
          <Btn label={t("f.dispatch.retry")} icon="rotate-cw" onPress={() => void load(branch || undefined)} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 30 }} keyboardShouldPersistTaps="handled">
          <SectionTitle>{t("f.dispatch.branch")}</SectionTitle>
          <Btn label={branch} icon="git-branch" onPress={() => setPicker(true)} />

          <SectionTitle>{t("f.dispatch.workflow")}</SectionTitle>
          {list.length === 0 ? (
            <Empty icon="play-circle" text={t("f.dispatch.none")} hint={t("f.dispatch.noneHint")} />
          ) : (
            <Card>
              {list.map((w, i) => (
                <Pressable
                  key={w.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: w.id === selected }}
                  onPress={() => {
                    setSelected(w.id);
                    setValues({});
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 13, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}
                >
                  <Feather name={w.id === selected ? "check-circle" : "circle"} size={18} color={w.id === selected ? colors.accent : colors.mutedForeground} />
                  <View style={{ flex: 1 }}>
                    <Text style={label}>{w.name}</Text>
                    <Text style={hint} numberOfLines={1}>{w.path.replace(".github/workflows/", "")}</Text>
                  </View>
                </Pressable>
              ))}
            </Card>
          )}

          {workflow?.inputs.length ? (
            <>
              <SectionTitle>{t("f.dispatch.options")}</SectionTitle>
              {workflow.inputs.map(field)}
            </>
          ) : null}

          {workflow ? <Btn label={t("f.dispatch.button")} icon="play" variant="primary" onPress={run} loading={busy} style={{ marginTop: 12 }} /> : null}
        </ScrollView>
      )}

      <PickerModal
        visible={picker}
        title={t("f.dispatch.branch")}
        emptyLabel={t("files.noRepoFound")}
        items={branches.map((b) => ({ key: b, label: b, icon: "git-branch" as const, selected: b === branch }))}
        onSelect={(key) => {
          setPicker(false);
          if (key !== branch) void load(key);
        }}
        onClose={() => setPicker(false)}
      />
    </KeyboardAvoidingView>
  );
}
