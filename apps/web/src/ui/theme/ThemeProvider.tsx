import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  DARK_QUERY,
  applyTheme,
  readStoredTheme,
  resolveTheme,
  systemPrefersDark,
  writeStoredTheme,
  type ThemePreference,
} from "./theme";
import { ThemeContext, type ThemeContextValue } from "./theme-context";

function subscribeToSystem(onChange: () => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

export type ThemeProviderProps = {
  /** Used when nothing is cached yet. A new user starts on `system`. */
  defaultTheme?: ThemePreference;
  children: ReactNode;
};

/**
 * Owns the interface theme. `system` follows prefers-color-scheme live; the resolved value is
 * written to `data-theme` on <html>. The choice is cached in localStorage for the first paint; the
 * signed-in user's saved choice (`users.ui_prefs`) is applied and saved by the UiPrefsProvider.
 */
export function ThemeProvider({ defaultTheme = "system", children }: ThemeProviderProps) {
  const [theme, setThemeState] = useState<ThemePreference>(() => readStoredTheme() ?? defaultTheme);
  const systemDark = useSyncExternalStore(subscribeToSystem, systemPrefersDark, () => false);
  const resolvedTheme = resolveTheme(theme, systemDark);

  useLayoutEffect(() => {
    applyTheme(resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    writeStoredTheme(next);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
