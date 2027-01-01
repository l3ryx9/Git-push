/**
 * Onglet GitHub : chercher un dépôt sur github.com sans quitter l'application, puis le cloner.
 * La WebView reste sur github.com ; elle ne reçoit ni jeton ni pont vers l'application.
 * Les autres adresses sont proposées au navigateur du téléphone.
 */
import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useRef, useState } from "react";
import { BackHandler, Keyboard, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewNavigation } from "react-native-webview";

import { AppBackground } from "@/components/AppBackground";
import { Btn, Empty, IconBtn, ScreenHeader, Segmented } from "@/components/GitUi";
import { SearchFiltersSheet } from "@/components/SearchFiltersSheet";
import { TAB_BAR_SPACE } from "@/constants/layout";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showConfirm } from "@/utils/dialogs";
import {
  filterQualifiers,
  isGitHubUrl,
  LICENSES,
  NO_FILTERS,
  repoFromUrl,
  searchAddress,
  searchTerms,
  searchWords,
  type SearchFilters,
  type SearchSort,
} from "@/utils/githubWeb";

export default function GitHubTab() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const { findByUrl } = useRepos();
  const keyboardOpen = useKeyboardState().isVisible;

  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  /** Page demandée à la WebView ; changer `key` la recrée. */
  const [page, setPage] = useState<{ url: string; key: number } | null>(null);
  const [current, setCurrent] = useState("");
  const [progress, setProgress] = useState(1);
  const [failed, setFailed] = useState(false);
  const web = useRef<WebView>(null);
  const canGoBack = useRef(false);

  const load = useCallback((url: string) => {
    canGoBack.current = false;
    setFailed(false);
    setProgress(0);
    setCurrent(url);
    setPage((p) => ({ url, key: (p?.key ?? 0) + 1 }));
  }, []);

  /** Des filtres seuls suffisent : GitHub accepte une recherche sans mot. */
  const canSearch = (f: SearchFilters) => !!query.trim() || filterQualifiers(f).length > 0;

  function search(withFilters = filters) {
    if (!canSearch(withFilters)) return;
    Keyboard.dismiss();
    const url = searchAddress(query, withFilters);
    // Dans la page ouverte, pour que « retour » revienne à la recherche précédente.
    if (page && !failed && web.current) web.current.injectJavaScript(`location.assign(${JSON.stringify(url)});true;`);
    else load(url);
  }

  // Bouton retour du téléphone : page précédente d'abord, puis l'écran.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!canGoBack.current) return false;
        web.current?.goBack();
        return true;
      });
      return () => sub.remove();
    }, [])
  );

  function fail() {
    canGoBack.current = false;
    setFailed(true);
  }

  function openInBrowser(url: string) {
    void Linking.openURL(url).catch(() => undefined);
  }

  function allow(url: string) {
    if (isGitHubUrl(url) || url.startsWith("about:")) return true;
    if (/^https?:\/\//i.test(url)) {
      showConfirm({
        title: t("g.ghs.external"),
        message: url,
        confirmText: t("g.ghs.browser"),
        cancelText: t("msg.cancel"),
        onConfirm: () => openInBrowser(url),
      });
    }
    return false;
  }

  function onNavigation(nav: WebViewNavigation) {
    if (isGitHubUrl(nav.url)) {
      canGoBack.current = nav.canGoBack;
      setCurrent(nav.url);
    } else if (/^https?:/i.test(nav.url)) {
      // Android laisse passer l'adresse si l'application répond trop tard : retour sur GitHub.
      load(current);
    }
  }

  const terms = searchTerms(current);
  const words = terms === null ? "" : searchWords(terms);
  // La barre d'onglets flotte sur l'écran (elle se cache quand le clavier est ouvert).
  const tabBar = keyboardOpen ? 0 : insets.bottom + TAB_BAR_SPACE + 4;
  const repo = failed ? null : repoFromUrl(current);
  const local = repo ? findByUrl(repo.cloneUrl) : undefined;

  /** Nouveaux filtres : retenus, et la recherche est relancée s'il y a de quoi chercher. */
  function applyFilters(next: SearchFilters) {
    setFilters(next);
    setFiltersOpen(false);
    search(next);
  }

  // Filtres en cours, chacun retirable d'un appui.
  const chips: { label: string; off: Partial<SearchFilters> }[] = [];
  if (filters.language) chips.push({ label: filters.language, off: { language: "" } });
  if (filters.stars) chips.push({ label: t("g.ghs.chipStars", { n: filters.stars }), off: { stars: 0 } });
  if (filters.days) chips.push({ label: t("g.ghs.chipDays", { d: t(filters.days === 30 ? "g.ghs.month" : "g.ghs.year") }), off: { days: 0 } });
  if (filters.license) chips.push({ label: LICENSES.find((l) => l.value === filters.license)?.label ?? filters.license, off: { license: "" } });
  if (filters.forks) chips.push({ label: t("g.ghs.forks"), off: { forks: false } });
  if (filters.activeOnly) chips.push({ label: t("g.ghs.activeOnly"), off: { activeOnly: false } });

  function openRepo() {
    if (!repo) return;
    if (local) router.push({ pathname: "/repo/[id]", params: { id: local.id } } as any);
    else router.push({ pathname: "/clone", params: { url: repo.cloneUrl, name: repo.name } } as any);
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding">
      <AppBackground />
      <ScreenHeader
        noBack
        art="repos"
        title={t("g.ghs.title")}
        subtitle={terms !== null ? (words ? t("g.ghs.results", { q: words }) : t("g.ghs.filtered")) : current ? current.replace(/^https:\/\//, "") : undefined}
        right={
          page ? (
            <View style={{ flexDirection: "row" }}>
              <IconBtn icon="rotate-cw" label={t("g.ghs.reload")} onPress={() => (failed || !web.current ? load(current) : web.current.reload())} />
              <IconBtn icon="external-link" label={t("g.ghs.browser")} onPress={() => openInBrowser(current)} />
            </View>
          ) : undefined
        }
      />

      <View style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.card, paddingLeft: 12 }}>
          <Feather name="search" size={16} color={colors.mutedForeground} />
          <TextInput
            accessibilityLabel={t("g.ghs.placeholder")}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => search()}
            placeholder={t("g.ghs.placeholder")}
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={{ flex: 1, minHeight: 44, color: colors.foreground, paddingVertical: 10, fontSize: 14 }}
          />
          {query ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("g.repos.clearSearch")} onPress={() => setQuery("")} hitSlop={8}>
              <Feather name="x-circle" size={17} color={colors.mutedForeground} />
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={chips.length ? `${t("g.ghs.filters")} (${chips.length})` : t("g.ghs.filters")}
            onPress={() => {
              Keyboard.dismiss();
              setFiltersOpen(true);
            }}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Feather name="sliders" size={18} color={chips.length ? colors.accent : colors.mutedForeground} />
            {chips.length ? (
              <View style={{ position: "absolute", top: 5, right: 2, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 3, alignItems: "center", justifyContent: "center", backgroundColor: colors.primary }}>
                <Text style={{ fontSize: 11, lineHeight: 14, fontFamily: "Inter_700Bold", color: colors.primaryForeground }}>{chips.length}</Text>
              </View>
            ) : null}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("g.ghs.go")}
            accessibilityState={{ disabled: !canSearch(filters) }}
            disabled={!canSearch(filters)}
            onPress={() => search()}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: canSearch(filters) ? 1 : 0.4 }}
          >
            <Feather name="arrow-right" size={19} color={colors.accent} />
          </Pressable>
        </View>
      </View>

      {chips.length && (!page || terms !== null) ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8, gap: 6 }}>
          {chips.map((chip) => (
            <Pressable
              key={chip.label}
              accessibilityRole="button"
              accessibilityLabel={t("g.ghs.remove", { f: chip.label })}
              onPress={() => applyFilters({ ...filters, ...chip.off })}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: 12, borderRadius: 22, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.greenBg }}
            >
              <Text style={{ fontSize: 13, fontFamily: "Inter_600SemiBold", color: colors.accent }}>{chip.label}</Text>
              <Feather name="x" size={14} color={colors.accent} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {terms !== null && !keyboardOpen ? (
        <View style={{ paddingHorizontal: 12 }}>
          <Segmented<SearchSort>
            value={filters.sort}
            onChange={(sort) => {
              if (sort !== filters.sort) applyFilters({ ...filters, sort });
            }}
            options={[
              { value: "", label: t("g.ghs.best") },
              { value: "stars", label: t("g.ghs.byStars") },
              { value: "updated", label: t("g.ghs.byDate") },
            ]}
          />
        </View>
      ) : null}

      {/* Basée sur l'avancement réel : un changement de page interne ne la laisse pas bloquée. */}
      <View style={{ height: 2 }}>
        {page && !failed && progress < 1 ? <View style={{ height: 2, width: `${Math.max(8, progress * 100)}%`, backgroundColor: colors.accent }} /> : null}
      </View>

      <View style={{ flex: 1 }}>
        {!page ? (
          <Empty icon="search" art="repos" text={t("g.ghs.empty")} hint={t("g.ghs.hint")} />
        ) : failed ? (
          <View style={{ padding: 16 }}>
            <Empty icon="wifi-off" text={t("g.ghs.error")} />
            <Btn label={t("g.ghs.reload")} icon="rotate-cw" variant="primary" onPress={() => load(current)} />
          </View>
        ) : (
          <WebView
            key={page.key}
            ref={web}
            source={{ uri: page.url }}
            // « * » : sinon la WebView ouvrirait les autres adresses dans le navigateur sans demander.
            originWhitelist={["*"]}
            onShouldStartLoadWithRequest={(request) => allow(request.url)}
            onNavigationStateChange={onNavigation}
            onLoadProgress={(e) => setProgress(e.nativeEvent.progress)}
            onError={fail}
            onRenderProcessGone={fail}
            setSupportMultipleWindows={false}
            allowFileAccess={false}
            mixedContentMode="never"
            thirdPartyCookiesEnabled={false}
            geolocationEnabled={false}
            style={{ flex: 1, backgroundColor: "#ffffff" }}
          />
        )}
      </View>

      {repo && !keyboardOpen ? (
        <View style={{ padding: 10, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
          <Btn
            label={t(local ? "g.ghs.openLocal" : "g.ghs.clone", { repo: `${repo.owner}/${repo.name}` })}
            icon={local ? "folder" : "download-cloud"}
            variant="primary"
            onPress={openRepo}
          />
        </View>
      ) : null}
      <View style={{ height: tabBar }} />
      <SearchFiltersSheet visible={filtersOpen} filters={filters} onApply={applyFilters} onClose={() => setFiltersOpen(false)} />
    </KeyboardAvoidingView>
  );
}
