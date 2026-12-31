// Thème Git-Push : encre vert-nuit + surfaces « verre » posées sur le fond
// graphe de commits (assets/images/bg.webp, voir components/AppBackground).
//
// Principe : le fond graphe de commits est l'élément marquant ; tout le reste
// reste sobre. L'ancien vert « néon » (#00ff41) est remplacé par un vert plus
// doux, lisible longtemps, et chaque usage a sa couleur nommée (succès,
// alerte, IA…) au lieu de codes couleur dispersés dans les écrans.
const colors = {
  dark: {
    text: "#e8f0ec",
    tint: "#4be08f",

    // Couleur unie sous l'image de fond (identique à son ton dominant).
    background: "#080f0d",
    foreground: "#e8f0ec",

    // Surfaces translucides : le fond reste visible à travers.
    card: "rgba(15, 27, 24, 0.94)",
    cardForeground: "#e8f0ec",
    // Surfaces opaques : feuilles, boîtes de dialogue, barre d'onglets.
    cardSolid: "#101d19",
    // Surface surélevée (notifications, menus).
    elevated: "#172821",
    tabBar: "rgba(12, 22, 19, 0.98)",

    // Vert des boutons principaux : saturé à 100 % (texte foncé à 11,5:1).
    primary: "#00e865",
    primaryForeground: "#03140b",

    secondary: "rgba(255, 255, 255, 0.06)",
    secondaryForeground: "#e8f0ec",

    muted: "rgba(255, 255, 255, 0.05)",
    mutedForeground: "#a0b3aa",

    accent: "#4be08f",
    accentForeground: "#03140b",

    destructive: "#ff6b6b",
    destructiveForeground: "#ffffff",
    destructiveBg: "rgba(255, 107, 107, 0.12)",
    /** Fond PLEIN des boutons destructifs : rouge adouci, texte blanc à 4,8:1 (le rouge clair ne donnait que 2,8:1). */
    destructiveSolid: "#d4343d",

    border: "rgba(190, 230, 210, 0.14)",
    borderStrong: "rgba(75, 224, 143, 0.38)",
    input: "rgba(0, 0, 0, 0.38)",

    // Noms historiques (utilisés par les écrans) : alignés sur l'accent.
    green: "#4be08f",
    greenDim: "#38d27f",
    greenBg: "rgba(75, 224, 143, 0.12)",

    // Sens précis.
    success: "#56d364",
    warning: "#f0b94a",
    warningBg: "rgba(240, 185, 74, 0.12)",
    info: "#6cb6ff",
    /** Tout ce qui relève de l'agent IA. */
    ai: "#9d8cff",
    aiBg: "rgba(157, 140, 255, 0.13)",
    /** Texte / icône posé sur un fond violet plein (7:1). */
    aiForeground: "#0d0828",
    diffAdd: "#56d364",
    diffDel: "#f85149",

    // Couleurs des voies du graphe (reprises dans l'interface).
    cyan: "#22d3ee",
    violet: "#a78bfa",
    amber: "#f0b94a",
    blue: "#6cb6ff",

    // Diffs et code.
    diffAddBg: "#0f2a17",
    diffDelBg: "#2d1215",
    diffHunkBg: "#0d1d33",
    codeBg: "#0b0b0b",
    codeComment: "#6a737d",
    codeString: "#9ecbff",
    codeNumber: "#f8c555",
    codeKeyword: "#ff7b72",

    /** Bandeau « à surveiller » (fond plein). */
    warningSurface: "#2a2208",
    /** Voile posé sur l'image de fond. */
    veil: "rgba(5, 12, 10, 0.52)",
  },
  // Thème clair : mêmes noms, chaque texte reste à 4,5:1 minimum (voir tests/ui-design).
  light: {
    text: "#0f1f19",
    tint: "#08713d",
    background: "#f4f8f6",
    foreground: "#0f1f19",
    card: "rgba(255, 255, 255, 0.96)",
    cardForeground: "#0f1f19",
    cardSolid: "#ffffff",
    elevated: "#ffffff",
    tabBar: "rgba(255, 255, 255, 0.98)",
    primary: "#007a3d",
    primaryForeground: "#ffffff",
    secondary: "rgba(16, 64, 44, 0.07)",
    secondaryForeground: "#0f1f19",
    muted: "rgba(16, 64, 44, 0.05)",
    mutedForeground: "#4c6158",
    accent: "#08713d",
    accentForeground: "#ffffff",
    destructive: "#c22730",
    destructiveForeground: "#ffffff",
    destructiveBg: "rgba(194, 39, 48, 0.10)",
    destructiveSolid: "#c8323b",
    border: "rgba(16, 64, 44, 0.16)",
    borderStrong: "rgba(8, 113, 61, 0.40)",
    input: "rgba(16, 64, 44, 0.07)",
    green: "#08713d",
    greenDim: "#0a6637",
    greenBg: "rgba(8, 113, 61, 0.10)",
    success: "#176b2f",
    warning: "#855500",
    warningBg: "rgba(133, 85, 0, 0.10)",
    info: "#0b5cb8",
    ai: "#5b43d6",
    aiBg: "rgba(91, 67, 214, 0.10)",
    aiForeground: "#ffffff",
    diffAdd: "#176b2f",
    diffDel: "#b4232c",
    cyan: "#0a6b7d",
    violet: "#6641cc",
    amber: "#855500",
    blue: "#0b5cb8",
    diffAddBg: "#e6f6ea",
    diffDelBg: "#fdecee",
    diffHunkBg: "#e6f0fc",
    codeBg: "#f6f8fa",
    codeComment: "#57606a",
    codeString: "#0a3069",
    codeNumber: "#8a4600",
    codeKeyword: "#a40e26",
    warningSurface: "#fdf3da",
    veil: "rgba(244, 248, 246, 0.93)",
  },
  // Alignés sur constants/theme.ts (radius.lg / radius.sm+2 / radius.xl).
  radius: 18,
  radiusSm: 12,
  radiusLg: 24,
};

/** "#22d3ee" + 0.12 → "rgba(34, 211, 238, 0.12)" */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export default colors;

/** Palette sombre fixe (panneaux toujours sombres). Ailleurs, utiliser `useColors()`. */
export const C = colors.dark;
