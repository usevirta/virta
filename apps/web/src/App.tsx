import { useT } from "./i18n/hooks";
import { LocaleSwitcher } from "./i18n/LocaleSwitcher";

export function App() {
  const t = useT("common");
  return (
    <>
      <header>
        <LocaleSwitcher />
      </header>
      <main>
        <h1>{t("app.name")}</h1>
        <p>{t("app.tagline")}</p>
      </main>
    </>
  );
}
