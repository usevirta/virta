import { Outlet } from "react-router";
import { useT } from "../../i18n/hooks";
import { LocaleSwitcher } from "../../i18n/LocaleSwitcher";
import { Logo, Spacer } from "../../ui";
import { UserMenu } from "./UserMenu";
import type { ReactNode } from "react";
import "./layout.css";

/**
 * Signed-in frame: top bar with the brand, language and the account menu above the page. Renders
 * the matched child route, or `children` when a page outside this layout's routes reuses it.
 */
export function AppLayout({ children }: { children?: ReactNode }) {
  const t = useT("common");
  return (
    <div className="app-shell">
      <header className="app-topbar">
        <nav className="app-topbar__brand" aria-label={t("layout.mainNav")}>
          <Logo variant="lockup" size={28} />
        </nav>
        <Spacer />
        <LocaleSwitcher />
        <UserMenu />
      </header>
      <main className="app-main">{children ?? <Outlet />}</main>
    </div>
  );
}
