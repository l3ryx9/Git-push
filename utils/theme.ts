/**
 * Préférence de thème (sombre par défaut, clair, ou celui du système), mémorisée sur
 * l'appareil. Les écrans lisent les couleurs avec `useColors()`, qui suit cette préférence.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Appearance } from "react-native";

export type ThemePreference = "dark" | "light" | "system";
export type Scheme = "dark" | "light";

const KEY = "@gitpush_theme_v1";
let preference: ThemePreference = "dark";
const listeners = new Set<() => void>();

export function getThemePreference(): ThemePreference {
  return preference;
}

export function getScheme(): Scheme {
  if (preference !== "system") return preference;
  return Appearance.getColorScheme() === "light" ? "light" : "dark";
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  const system = Appearance.addChangeListener(() => listener());
  return () => {
    listeners.delete(listener);
    system.remove();
  };
}

export async function setThemePreference(next: ThemePreference): Promise<void> {
  preference = next;
  listeners.forEach((fn) => fn());
  await AsyncStorage.setItem(KEY, next).catch(() => undefined);
}

export async function loadThemePreference(): Promise<void> {
  const saved = await AsyncStorage.getItem(KEY).catch(() => null);
  if (saved === "light" || saved === "system" || saved === "dark") {
    preference = saved;
    listeners.forEach((fn) => fn());
  }
}
