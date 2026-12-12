import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { thumbnailCache } from "../../canvas/frame/thumbnail-cache";
import { changeOfflineAccount, recall } from "../../collab/offline-session";
import { getI18n, setLocalePersister, setUserLocalePreference } from "../../i18n";
import { useToast } from "../../ui";
import { AuthContext, type AuthContextValue, type AuthState } from "./auth-context";
import { UserSchema } from "./auth-schemas";

/**
 * Owns the session: loads `/auth/me` once, exposes the result and keeps the language in step with
 * the account (saved preference on sign-in, `PATCH /me/locale` on an explicit choice).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const toast = useToast();
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.json("GET", "/auth/me", UserSchema).then(
      (user) => {
        if (!cancelled) {
          void changeOfflineAccount(user);
          setState({ status: "authenticated", user });
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        if (isApiError(error) && error.code === "unauthenticated") {
          void changeOfflineAccount(null);
          setState({ status: "unauthenticated" });
        } else {
          const cached =
            isApiError(error) && error.code === "network" && recall("account", UserSchema);
          if (cached) {
            setState({ status: "authenticated", user: cached });
            return;
          }
          setState({
            status: "error",
            error: isApiError(error) ? error : new ApiError("internal", 0, "Unexpected failure"),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  const user = state.status === "authenticated" ? state.user : null;
  const userId = user?.id;
  const userLocale = user?.locale ?? null;

  useEffect(() => {
    if (!userId) return;
    void setUserLocalePreference(userLocale);
    setLocalePersister(async (locale) => {
      try {
        await api.send("PATCH", "/me/locale", { locale });
      } catch {
        // The choice stays applied in this browser; only the account copy failed to save.
        // Translated at failure time so the message follows the language just chosen.
        toast({
          message: getI18n().t("account.localeSaveFailed", { ns: "common" }),
          icon: "error",
        });
      }
    });
    return () => {
      setLocalePersister(null);
    };
  }, [api, userId, userLocale, toast]);

  const reload = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.send("POST", "/auth/logout");
      // A failed logout (especially offline) leaves the session and its drafts usable.
      await changeOfflineAccount(null);
    } finally {
      // Frame thumbnails show project content: none stay behind in this browser.
      if (userId) await thumbnailCache.clearUser(userId);
    }
    void setUserLocalePreference(null);
    setState({ status: "unauthenticated" });
  }, [api, userId]);

  const value = useMemo<AuthContextValue>(
    () => ({ state, reload, signOut }),
    [state, reload, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
