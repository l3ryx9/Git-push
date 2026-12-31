/** Langue de l'application d'après une locale système (« fr-FR », « zh_Hans_CN »…). */
export type SupportedLang = "fr" | "en" | "es" | "zh" | "ru" | "de" | "pt" | "it" | "ja";

export function langFromLocale(locale: string | null | undefined): SupportedLang {
  const code = (locale ?? "").split(/[-_]/)[0].toLowerCase();
  return ["fr", "es", "zh", "ru", "de", "pt", "it", "ja"].includes(code) ? (code as SupportedLang) : "en";
}

export function systemLang(): SupportedLang {
  try {
    return langFromLocale(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return "en";
  }
}
