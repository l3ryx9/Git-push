import { useFocusEffect } from "expo-router";
import React, { useCallback, useState } from "react";
import { ScrollView, Share, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { Btn, Card, describeError, ScreenHeader, SectionTitle } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useColors } from "@/hooks/useColors";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { createKey, deleteKey, forgetHost, getPublicKey, knownHosts, sshAvailable, type HostInfo } from "@/utils/git/ssh";

export default function SshScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [hosts, setHosts] = useState<HostInfo[]>([]);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setPublicKey(await getPublicKey());
    setHosts(await knownHosts());
  }, []);
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload])
  );

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      await reload();
    } catch (e) {
      showAlert(t("msg.error"), describeError(e, t));
    } finally {
      setBusy(false);
    }
  }

  const note = { color: colors.mutedForeground, fontSize: 12, lineHeight: 17 } as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppBackground />
      <ScreenHeader art="account" title={t("g.ssh.title")} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40 }}>
        <Text style={note}>{t("g.ssh.intro")}</Text>

        {!sshAvailable() ? (
          <Text style={[note, { color: colors.destructive, marginTop: 14 }]}>{t("g.err.SshUnavailable")}</Text>
        ) : publicKey ? (
          <>
            <SectionTitle>{t("g.ssh.public")}</SectionTitle>
            <Card style={{ padding: 14 }}>
              <Text selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontFamily: "monospace" }}>
                {publicKey}
              </Text>
            </Card>
            <Btn label={t("g.ssh.share")} icon="share-2" variant="primary" style={{ marginTop: 10 }} onPress={() => void Share.share({ message: publicKey })} />
            <Text style={[note, { marginTop: 8 }]}>{t("g.ssh.addHint")}</Text>
            <Btn
              label={t("g.ssh.delete")}
              icon="trash-2"
              variant="danger"
              style={{ marginTop: 16 }}
              loading={busy}
              onPress={() =>
                showConfirm({
                  title: t("g.ssh.delete"),
                  message: t("g.ssh.deleteBody"),
                  confirmText: t("g.common.delete"),
                  cancelText: t("msg.cancel"),
                  destructive: true,
                  onConfirm: () => void act(deleteKey),
                })
              }
            />
          </>
        ) : (
          <Btn label={t("g.ssh.create")} icon="key" variant="primary" style={{ marginTop: 14 }} loading={busy} onPress={() => void act(() => createKey())} />
        )}

        <SectionTitle>{t("g.ssh.hosts")}</SectionTitle>
        {hosts.length === 0 ? <Text style={note}>{t("g.ssh.noHosts")}</Text> : null}
        {hosts.map((h) => (
          <Card key={`${h.host}:${h.port}`} style={{ padding: 14, marginBottom: 8 }}>
            <Text style={{ color: colors.foreground, fontSize: 14, fontFamily: "Inter_600SemiBold" }}>{`${h.host}:${h.port}`}</Text>
            <Text selectable style={[note, { marginTop: 4 }]}>{`${h.type}\n${h.fingerprint}`}</Text>
            <Btn
              label={t("g.ssh.forget")}
              icon="x"
              small
              style={{ marginTop: 8 }}
              onPress={() =>
                showConfirm({
                  title: t("g.ssh.forget"),
                  message: t("g.ssh.forgetBody", { host: h.host }),
                  confirmText: t("g.ssh.forget"),
                  cancelText: t("msg.cancel"),
                  destructive: true,
                  onConfirm: () => void act(() => forgetHost(h.host, h.port)),
                })
              }
            />
          </Card>
        ))}

        <Text style={[note, { marginTop: 16 }]}>{t("g.ssh.terminalNote")}</Text>
      </ScrollView>
    </View>
  );
}
