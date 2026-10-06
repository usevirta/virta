import { createContext } from "react";
import type { ResolvedTheme, ThemePreference } from "./theme";

export type ThemeContextValue = {
  /** The user's choice: light, dark or system. */
  theme: ThemePreference;
  /** What is actually applied: system resolved against the operating system setting. */
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
};

export const ThemeContext = createContext<ThemeContextValue | null>(null);
