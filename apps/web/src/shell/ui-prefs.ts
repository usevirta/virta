import {
  DEFAULT_UI_PREFS,
  UI_MODES,
  type UiMode,
  type UiPrefs,
  type UiPrefsPatch,
} from "@virta/schema/ui-prefs";
import { createContext, useContext } from "react";

export type { UiMode, UiPrefs, UiPrefsPatch };
export { DEFAULT_UI_PREFS };

/**
 * First-paint cache of the interface mode. The theme has its own cache in the theme provider.
 * The account copy (`users.ui_prefs`) is the source of truth once the user is known.
 */
export const MODE_STORAGE_KEY = "virta.mode";

function isUiMode(value: unknown): value is UiMode {
  return (UI_MODES as readonly unknown[]).includes(value);
}

export function readStoredMode(): UiMode | null {
  try {
    const stored = globalThis.localStorage?.getItem(MODE_STORAGE_KEY);
    return isUiMode(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function writeStoredMode(mode: UiMode): void {
  try {
    globalThis.localStorage?.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the account copy still holds it.
  }
}

/** Saved account value first, then the cache of this browser, then the defaults of a new user. */
export function initialMode(saved: UiPrefs | null): UiMode {
  return saved?.mode ?? readStoredMode() ?? DEFAULT_UI_PREFS.mode;
}

export type UiPrefsApi = {
  /** Applied preferences: the theme choice (not the resolved theme) and the interface mode. */
  prefs: UiPrefs;
  /** Applies a change at once, caches it in this browser and saves it to the account. */
  update: (patch: UiPrefsPatch) => void;
};

export const UiPrefsContext = createContext<UiPrefsApi | null>(null);

export function useUiPrefs(): UiPrefsApi {
  const value = useContext(UiPrefsContext);
  if (!value) throw new Error("useUiPrefs must be used inside a UiPrefsProvider");
  return value;
}
