import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useApi } from "../../app/api-context";
import { useT } from "../../i18n/hooks";
import { LocaleSwitcher } from "../../i18n/LocaleSwitcher";
import { ProvidersSchema, parseAuthError, type OAuthProvider } from "./auth-schemas";
import { LoginCard } from "./LoginCard";
import "./auth.css";

/** Sign-in screen: brand panel on the left, the form on the right. */
export function LoginPage() {
  const t = useT("common");
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const [authError] = useState(() => parseAuthError(params.get("authError")));
  const [providers, setProviders] = useState<readonly OAuthProvider[]>([]);

  useEffect(() => {
    if (!params.has("authError")) return;
    const next = new URLSearchParams(params);
    next.delete("authError");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    let cancelled = false;
    api.json("GET", "/auth/providers", ProvidersSchema).then(
      (enabled) => {
        if (!cancelled) setProviders(enabled);
      },
      () => {
        // The email link works without the list; social buttons simply stay hidden.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <div className="auth-page">
      <aside className="auth-art" aria-hidden="true">
        <div className="auth-art__brand">
          <span className="auth-logo">{t("app.name").charAt(0)}</span>
          <span>{t("app.name")}</span>
        </div>
        <div className="auth-art__quote">
          <div className="v-display">{t("auth.login.art.quote")}</div>
          <p>{t("auth.login.art.body")}</p>
        </div>
        <div className="auth-art__frames">
          <i />
          <i />
          <i />
          <span className="auth-cursor auth-cursor--human">{t("auth.login.art.cursorHuman")}</span>
          <span className="auth-cursor auth-cursor--agent">{t("auth.login.art.cursorAgent")}</span>
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-card">
          <LoginCard providers={providers} authError={authError} />
          <footer className="auth-foot">
            <span className="v-micro">{t("auth.login.terms")}</span>
            <LocaleSwitcher variant="segmented" />
          </footer>
        </div>
      </main>
    </div>
  );
}
