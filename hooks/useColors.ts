import { useSyncExternalStore } from "react";

import colors from "@/constants/colors";
import { getScheme, subscribeTheme, type Scheme } from "@/utils/theme";

export type Colors = typeof colors.dark & { radius: number; radiusSm: number; radiusLg: number };

// Un objet stable par thème : le React Compiler (et tout useMemo) peut réutiliser les
// styles calculés tant que le thème ne change pas.
const radii = { radius: colors.radius, radiusSm: colors.radiusSm, radiusLg: colors.radiusLg };
const THEMES: Record<Scheme, Colors> = {
  dark: { ...colors.dark, ...radii },
  light: { ...colors.light, ...radii },
};

export function useScheme(): Scheme {
  return useSyncExternalStore(subscribeTheme, getScheme, getScheme);
}

export function useColors(): Colors {
  return THEMES[useScheme()];
}
