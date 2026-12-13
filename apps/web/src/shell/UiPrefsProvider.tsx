import { UiPrefs } from "@virta/schema/ui-prefs";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useApi } from "../app/api-context";
import { useAuth } from "../features/auth/auth-context";
import { useT } from "../i18n/hooks";
import { useTheme, useToast } from "../ui";
import {
  initialMode,
  UiPrefsContext,
  writeStoredMode,
  type UiMode,
  type UiPrefsApi,
  type UiPrefsPatch,
} from "./ui-prefs";

type Props = {
  /** The account copy (`uiPrefs` of `/auth/me`); null for a new user or when signed out. */
  saved: UiPrefs | null;
  /** Saves a change to the account; without it changes stay in this browser. */
  save?: (patch: UiPrefsPatch) => Promise<void>;
  children: ReactNode;
};

/**
 * Interface mode and theme of the user. The account copy wins as soon as it is known; the browser
 * cache only covers the first paint. Every change applies at once and is then saved.
 */
export function UiPrefsProvider({ saved, save, children }: Props) {
  const t = useT("common");
  const toast = useToast();
  const { theme, setTheme } = useTheme();
  const [mode, setMode] = useState<UiMode>(() => initialMode(saved));
  const [home, setHome] = useState<UiPrefsPatch>(saved ?? {});
  const [appliedSaved, setAppliedSaved] = useState(saved);

  // A newly loaded account copy (sign-in, another account) replaces what this browser had.
  if (saved !== appliedSaved) {
    setAppliedSaved(saved);
    setHome(saved ?? {});
    if (saved) setMode(saved.mode);
  }

  useEffect(() => {
    if (!saved) return;
    setTheme(saved.theme);
    writeStoredMode(saved.mode);
  }, [saved, setTheme]);

  const update = useCallback(
    (patch: UiPrefsPatch) => {
      setHome((current) => ({ ...current, ...patch }));
      if (patch.theme) setTheme(patch.theme);
      if (patch.mode) {
        setMode(patch.mode);
        writeStoredMode(patch.mode);
      }
      save?.(patch).catch(() => {
        toast({ message: t("preferences.saveFailed"), icon: "error" });
      });
    },
    [save, setTheme, t, toast],
  );

  const value = useMemo<UiPrefsApi>(
    () => ({ prefs: { ...home, mode, theme }, update }),
    [home, mode, theme, update],
  );
  return <UiPrefsContext value={value}>{children}</UiPrefsContext>;
}

/** Connects the preferences to the signed-in account: reads `/auth/me`, saves with PATCH. */
export function AccountUiPrefsProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  const signedIn = user !== null;
  const save = useCallback(
    async (patch: UiPrefsPatch) => {
      await api.json("PATCH", "/me/preferences", UiPrefs, patch);
    },
    [api],
  );
  return (
    <UiPrefsProvider saved={user?.uiPrefs ?? null} save={signedIn ? save : undefined}>
      {children}
    </UiPrefsProvider>
  );
}
