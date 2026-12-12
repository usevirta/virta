// The core tabs are defined first: the layers tab below replaces the shell's placeholder.
import "../../shell/panels/core-panels";
import { definePanel } from "../../shell/panels/registry";
import { ComponentsPanel } from "./components/ComponentsPanel";
import "./assets/AssetsPanel";
import { LayersTree } from "./LayersTree";
import { LeftPanelContext, type LeftPanelValue } from "./left-context";
import { PagesList } from "./PagesList";
import type { ReactNode } from "react";

/** Gives the boards list, the pages tab and the layers tab the project, the active board and the selection. */
export function LeftPanelProvider({
  value,
  children,
}: {
  /** Null until the project document is open: the sections render nothing then. */
  value: LeftPanelValue | null;
  children: ReactNode;
}) {
  return <LeftPanelContext value={value}>{children}</LeftPanelContext>;
}

definePanel({
  id: "sidebar.pages",
  titleKey: "shell.tabs.pages",
  icon: "page",
  placement: "sidebar-tab",
  order: 10,
  component: PagesList,
});

definePanel({
  id: "sidebar.layers",
  titleKey: "shell.tabs.layers",
  icon: "layers",
  placement: "sidebar-tab",
  order: 20,
  component: LayersTree,
});

definePanel({
  id: "sidebar.components",
  titleKey: "left.tabs.components",
  icon: "component",
  placement: "sidebar-tab",
  order: 30,
  component: ComponentsPanel,
});
