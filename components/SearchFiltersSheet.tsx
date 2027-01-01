/** Panneau du bas : filtres de la recherche GitHub. Rien n'est appliqué avant « Appliquer ». */
import { Feather } from "@expo/vector-icons";
import React, { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Btn, Segmented } from "@/components/GitUi";
import { radius, space, touch, typography as typo } from "@/constants/theme";
import { useI18n } from "@/context/LanguageContext";
import { useColors } from "@/hooks/useColors";
import { LANGUAGES, LICENSES, NO_FILTERS, type SearchFilters } from "@/utils/githubWeb";

export function SearchFiltersSheet({
  visible,
  filters,
  onApply,
  onClose,
}: {
  visible: boolean;
  filters: SearchFilters;
  onApply: (filters: SearchFilters) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const [draft, setDraft] = useState(filters);
  // Repartir des filtres en vigueur à chaque ouverture (une fermeture abandonne le brouillon).
  useEffect(() => {
    if (visible) setDraft(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const set = (patch: Partial<SearchFilters>) => setDraft((d) => ({ ...d, ...patch }));
  const title = { ...typo.label, color: colors.mutedForeground, marginBottom: 8 };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("g.common.close")} style={{ flex: 1 }} onPress={onClose} />
        <View style={{ maxHeight: "85%", backgroundColor: colors.cardSolid, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, borderWidth: 1, borderColor: colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: space.lg, paddingRight: 6 }}>
            <Text accessibilityRole="header" style={{ ...typo.title, flex: 1, color: colors.foreground }}>{t("g.ghs.filters")}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("g.common.close")} onPress={onClose} style={{ width: touch.comfortable, height: touch.comfortable, alignItems: "center", justifyContent: "center" }}>
              <Feather name="x" size={20} color={colors.mutedForeground} />
            </Pressable>
          </View>

          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: 4 }}>
            <Text style={title}>{t("g.ghs.language")}</Text>
            <Segmented
              value={draft.language}
              onChange={(language) => set({ language })}
              options={[{ value: "", label: t("g.ghs.anyLanguage") }, ...LANGUAGES.map((l) => ({ value: l, label: l }))]}
            />
            <Text style={title}>{t("g.ghs.minStars")}</Text>
            <Segmented
              value={String(draft.stars)}
              onChange={(v) => set({ stars: Number(v) })}
              options={[{ value: "0", label: t("g.ghs.anyStars") }, ...["10", "100", "1000"].map((n) => ({ value: n, label: `${n}+` }))]}
            />
            <Text style={title}>{t("g.ghs.updated")}</Text>
            <Segmented
              value={String(draft.days)}
              onChange={(v) => set({ days: Number(v) })}
              options={[
                { value: "0", label: t("g.ghs.anyDate") },
                { value: "30", label: t("g.ghs.month") },
                { value: "365", label: t("g.ghs.year") },
              ]}
            />
            <Text style={title}>{t("g.ghs.license")}</Text>
            <Segmented value={draft.license} onChange={(license) => set({ license })} options={[{ value: "", label: t("g.ghs.anyLicense") }, ...LICENSES]} />
            {(["forks", "activeOnly"] as const).map((key) => (
              <View key={key} style={{ flexDirection: "row", alignItems: "center", minHeight: touch.comfortable }}>
                <Text style={{ ...typo.body, flex: 1, color: colors.foreground }}>{t(`g.ghs.${key}`)}</Text>
                <Switch accessibilityLabel={t(`g.ghs.${key}`)} value={draft[key]} onValueChange={(v) => set({ [key]: v })} trackColor={{ true: colors.primary }} />
              </View>
            ))}
          </ScrollView>

          <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: space.lg, paddingTop: 10, paddingBottom: insets.bottom + 12 }}>
            {/* Le tri se règle à part, sur les résultats : réinitialiser ne le change pas. */}
            <Btn label={t("g.ghs.reset")} onPress={() => setDraft({ ...NO_FILTERS, sort: draft.sort })} style={{ flex: 1 }} />
            <Btn label={t("g.ghs.apply")} icon="check" variant="primary" onPress={() => onApply(draft)} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
