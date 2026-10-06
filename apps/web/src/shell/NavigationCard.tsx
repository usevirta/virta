import { useT } from "../i18n/hooks";
import { Layer } from "../ui";
import { useShell, useShellState } from "./shell-context";
import { SidebarHost } from "./SidebarHost";

/**
 * Focus: the summonable card with the sidebar content (boards and sidebar tabs). While open it is a
 * layer of the shared Escape stack; outside clicks leave it open, the canvas stays usable.
 */
export function NavigationCard() {
  const t = useT("common");
  const { store } = useShell();
  const open = useShellState((state) => state.navOpen);
  if (!open) {
    return (
      <div className="fc-left" inert aria-hidden="true">
        <SidebarHost floating />
      </div>
    );
  }
  return (
    <Layer
      className="fc-left is-open"
      role="dialog"
      aria-label={t("shell.nav.label")}
      onDismiss={() => {
        store.setNavOpen(false);
      }}
      onPointerDownOutside={(event) => {
        event.preventDefault();
      }}
      onFocusOutside={(event) => {
        event.preventDefault();
      }}
    >
      <SidebarHost floating />
    </Layer>
  );
}
