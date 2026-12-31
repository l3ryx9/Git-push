import { useEffect } from "react";
import { Alert } from "react-native";

import { useI18n } from "@/context/LanguageContext";
import { setHostConfirmer, type HostInfo } from "@/utils/git/ssh";
import { GITHUB_FINGERPRINTS } from "@/utils/git/sshPure";

/** Demande à l'utilisateur d'accepter l'empreinte d'un serveur SSH jamais vu. */
export function SshHostPrompt() {
  const { t } = useI18n();
  useEffect(() => {
    setHostConfirmer(
      (info: HostInfo) =>
        new Promise<boolean>((resolve) => {
          let body = t("g.ssh.hostBody", { host: info.host, port: String(info.port), type: info.type, fingerprint: info.fingerprint });
          if (info.host === "github.com") {
            body += `\n\n${t(GITHUB_FINGERPRINTS.includes(info.fingerprint) ? "g.ssh.githubMatch" : "g.ssh.githubMismatch")}`;
          }
          Alert.alert(
            t("g.ssh.hostTitle"),
            body,
            [
              { text: t("msg.cancel"), style: "cancel", onPress: () => resolve(false) },
              { text: t("g.ssh.accept"), onPress: () => resolve(true) },
            ],
            // Fermer la fenêtre = refuser.
            { cancelable: true, onDismiss: () => resolve(false) }
          );
        })
    );
    return () => setHostConfirmer(null);
  }, [t]);
  return null;
}
