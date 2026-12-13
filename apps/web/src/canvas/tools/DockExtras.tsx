import { TOKENS_PANEL, TOKENS_SHORTCUT } from "../../features/tokens/tokens-panel";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { useShell, useShellState } from "../../shell/shell-context";
import { activeTab } from "../../shell/shell-store";
import { formatShortcut } from "../../shortcuts/registry";
import { ToolButton } from "../../ui";
import { PROTOTYPE_TAB } from "../prototype/FlowArrows";

/**
 * Focus only: the dock also reaches the prototype links and the variables, which Classic shows in
 * the inspector tabs and the main menu (mock `toolButtons(true)`).
 */
const DESIGN_TAB = "inspector.design";

export function DockExtras() {
  const t = useT("common");
  const { mode, store } = useShell();
  const panels = useShellState((state) => state.panels);
  if (mode !== "focus") return null;
  const links = activeTab(panels, "inspector-tab")?.id === PROTOTYPE_TAB;
  return (
    <>
      <span className="v-tooldiv" aria-hidden="true" />
      <ToolButton
        icon="flow"
        tone="flow"
        dock
        label={t("canvas.tools.prototype")}
        active={links}
        onClick={() => {
          openPanel(links ? DESIGN_TAB : PROTOTYPE_TAB);
          store.setInspectorOpen(true);
        }}
      />
      <ToolButton
        icon="token"
        dock
        label={t("canvas.tools.tokens")}
        kbd={formatShortcut(TOKENS_SHORTCUT)}
        onClick={() => {
          openPanel(TOKENS_PANEL);
        }}
      />
    </>
  );
}
