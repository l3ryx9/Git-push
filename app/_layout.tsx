// Polyfills (Buffer, TextDecoder) requis par le moteur Git : doivent rester en tête.
import "@/utils/polyfills";
// Définit la tâche de synchronisation en arrière-plan dès le démarrage.
import "@/utils/git/background";

import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ActionSheetHost } from "@/components/ActionSheet";
import { TypedConfirmHost } from "@/components/TypedConfirm";
import { ToastHost } from "@/components/Toast";
import { SshHostPrompt } from "@/components/SshHostPrompt";
import { StatusBar } from "expo-status-bar";
import { useColors, useScheme } from "@/hooks/useColors";
import { GitHubProvider } from "@/context/GitHubContext";
import { LanguageProvider } from "@/context/LanguageContext";
import { ReposProvider } from "@/context/ReposContext";
import { installGlobalErrorLogging } from "@/utils/errorLog";
import { runSecretsMigration } from "@/utils/secretsMigration";
import { loadThemePreference } from "@/utils/theme";

SplashScreen.preventAutoHideAsync();
installGlobalErrorLogging();

const queryClient = new QueryClient({
  // Données GitHub : pas de rechargement en rafale à chaque retour sur un écran.
  defaultOptions: { queries: { staleTime: 30000, retry: 1, refetchOnWindowFocus: false } },
});

function RootLayoutNav() {
  const colors = useColors();
  const scheme = useScheme();
  return (
    <>
      <StatusBar style={scheme === "light" ? "dark" : "light"} />
    // contentStyle : même ton que le fond stylisé, pour éviter tout flash clair entre deux écrans.
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
        // Glissement façon iOS sur les deux plateformes, avec retour par geste.
        animation: "ios_from_right",
        gestureEnabled: true,
        fullScreenGestureEnabled: true,
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="login" options={{ headerShown: false, animation: "fade" }} />
      {/* Flux de création : transition verticale distincte des écrans de consultation. */}
      <Stack.Screen name="clone" options={{ headerShown: false, animation: "fade_from_bottom" }} />
      <Stack.Screen name="new-repo" options={{ headerShown: false, animation: "fade_from_bottom" }} />
      <Stack.Screen name="sync" options={{ headerShown: false, animation: "fade_from_bottom" }} />
    </Stack>
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  // Anciennes clés / tokens en clair → coffre sécurisé du téléphone (une seule fois, en silence).
  useEffect(() => {
    void runSecretsMigration();
  }, []);

  // Le thème choisi est lu avant le premier affichage, pour éviter un flash sombre → clair.
  const [themeReady, setThemeReady] = React.useState(false);
  useEffect(() => {
    void loadThemePreference().finally(() => setThemeReady(true));
  }, []);

  const ready = (fontsLoaded || !!fontError) && themeReady;
  useEffect(() => {
    if (ready) {
      SplashScreen.hideAsync();
    }
  }, [ready]);

  if (!ready) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <LanguageProvider>
                <GitHubProvider>
                  <ReposProvider>
                    <RootLayoutNav />
                    <ToastHost />
                    <ActionSheetHost />
                    <TypedConfirmHost />
                    <SshHostPrompt />
                  </ReposProvider>
                </GitHubProvider>
              </LanguageProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
