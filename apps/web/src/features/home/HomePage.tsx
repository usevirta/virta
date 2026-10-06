import { useT } from "../../i18n/hooks";
import { EmptyState } from "../../ui";
import { useUser } from "../auth/auth-context";

/** Placeholder landing page of the signed-in app; workspaces arrive with the next milestone. */
export function HomePage() {
  const t = useT("common");
  const user = useUser();
  return (
    <EmptyState icon="home" title={t("home.title", { name: user.name })}>
      {t("home.body")}
    </EmptyState>
  );
}
