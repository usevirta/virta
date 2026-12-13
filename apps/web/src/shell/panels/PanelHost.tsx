import { createPortal } from "react-dom";
import { useT } from "../../i18n/hooks";
import { Drawer, Modal, PageView } from "../../ui";
import { usePanelRegistry, useShell, useShellState } from "../shell-context";
import { activeTab, isTabPlacement, type OpenPanel } from "../shell-store";
import { closePanel, getPanel, type PanelDef } from "./registry";
import type { UiMode } from "../ui-prefs";

function PanelBody({ def, entry, mode }: { def: PanelDef; entry: OpenPanel; mode: UiMode }) {
  const Component = def.component;
  return (
    <Component
      params={entry.params}
      placement={def.placement}
      mode={mode}
      close={() => {
        closePanel(def.id);
      }}
    />
  );
}

export function OverlayPanel({ entry, mode }: { entry: OpenPanel; mode: UiMode }) {
  const t = useT("common");
  const def = getPanel(entry.id);
  if (!def) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) closePanel(def.id);
  };
  const title = t(def.titleKey);
  const body = <PanelBody def={def} entry={entry} mode={mode} />;
  if (def.placement === "drawer") {
    return (
      <Drawer
        open
        onOpenChange={onOpenChange}
        title={title}
        size={def.size}
        chromeless={def.chromeless}
      >
        {body}
      </Drawer>
    );
  }
  if (def.placement === "page") {
    return (
      <PageView open onOpenChange={onOpenChange} title={title} backLabel={t("shell.backToBoard")}>
        {body}
      </PageView>
    );
  }
  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={title}
      size={def.size}
      chromeless={def.chromeless}
    >
      {body}
    </Modal>
  );
}

/**
 * Renders every open panel at a fixed place in the tree, so a mode switch never remounts one.
 * Overlays (modal, drawer, page) portal to the body as usual; the selected sidebar and inspector
 * tabs portal into stable elements that the hosts of the current mode attach (PanelOutlet).
 */
export function PanelHost() {
  const { mode, tabNodes } = useShell();
  const panels = useShellState((state) => state.panels);
  usePanelRegistry();
  const tabs = (["sidebar-tab", "inspector-tab"] as const).map((placement) => {
    const entry = activeTab(panels, placement);
    const def = entry ? getPanel(entry.id) : undefined;
    if (!entry || !def) return null;
    return createPortal(
      <PanelBody key={`${entry.id}:${entry.instance}`} def={def} entry={entry} mode={mode} />,
      tabNodes[placement],
      placement,
    );
  });
  return (
    <>
      {tabs}
      {panels
        .filter((entry) => !isTabPlacement(entry.placement))
        .map((entry) => (
          <OverlayPanel key={`${entry.id}:${entry.instance}`} entry={entry} mode={mode} />
        ))}
    </>
  );
}
