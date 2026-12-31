/**
 * Android : les polices Inter sont placées dans l'APK au build (greffon « expo-font »
 * de app.json). Rien à charger au démarrage, le logo ne les attend plus.
 */
export function useAppFonts(): boolean {
  return true;
}
