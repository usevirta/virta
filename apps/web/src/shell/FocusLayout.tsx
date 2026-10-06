import { useT } from "../i18n/hooks";
import { FocusPills } from "./FocusPills";
import { InspectorCard } from "./InspectorCard";
import { NavigationCard } from "./NavigationCard";
import { useShell } from "./shell-context";

/**
 * Focus chrome floating over the full-screen canvas: the pills before it (`start`), the tool dock,
 * the navigation card and the contextual inspector card after it (`end`).
 */
export function FocusLayout({ region }: { region: "start" | "end" }) {
  const t = useT("common");
  const { config } = useShell();
  if (region === "start") return <FocusPills />;
  return (
    <>
      {config.tools ? (
        <div className="fc-dock" role="toolbar" aria-label={t("shell.tools")}>
          {config.tools}
        </div>
      ) : null}
      <NavigationCard />
      <InspectorCard />
    </>
  );
}
