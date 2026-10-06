import { useT } from "../i18n/hooks";
import { InspectorHost } from "./InspectorHost";
import { SidebarHost } from "./SidebarHost";
import { TopBar } from "./TopBar";

/**
 * Classic chrome around the canvas: top bar and left sidebar before it (`start`), the docked
 * inspector after it (`end`). The canvas itself belongs to the Shell and is never rendered here.
 */
export function ClassicLayout({ region }: { region: "start" | "end" }) {
  const t = useT("common");
  if (region === "end") {
    return (
      <aside className="cl-right" aria-label={t("shell.inspector")}>
        <InspectorHost />
      </aside>
    );
  }
  return (
    <>
      <TopBar />
      <aside className="cl-left" aria-label={t("shell.navigation")}>
        <SidebarHost />
      </aside>
    </>
  );
}
