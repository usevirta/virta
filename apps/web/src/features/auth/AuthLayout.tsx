import { useT } from "../../i18n/hooks";
import { LocaleSwitcher } from "../../i18n/LocaleSwitcher";
import type { ReactNode } from "react";
import "./auth.css";

/** Full-page layout of the signed-out screens: brand panel on the left, a card on the right. */
export function AuthLayout({ children }: { children: ReactNode }) {
  const t = useT("common");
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
          {children}
          <footer className="auth-foot">
            <span className="v-micro">{t("auth.login.terms")}</span>
            <LocaleSwitcher variant="segmented" />
          </footer>
        </div>
      </main>
    </div>
  );
}
