// The core tabs are defined first: the layers tab below replaces the shell's placeholder.
import "../../shell/panels/core-panels";
import { useT } from "../../i18n/hooks";
import { definePanel } from "../../shell/panels/registry";
import { EmptyState, type IconName } from "../../ui";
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

type Copy = (t: ReturnType<typeof useT>) => { title: string; body: string };

function placeholder(icon: IconName, copy: Copy) {
  return function Placeholder() {
    const t = useT("common");
    const { title, body } = copy(t);
    return (
      <EmptyState icon={icon} title={title} className="shell-tab-empty">
        {body}
      </EmptyState>
    );
  };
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

// Filled by the component libraries (M5) and the assets manager (M4), which keep these ids.
definePanel({
  id: "sidebar.components",
  titleKey: "left.tabs.components",
  icon: "component",
  placement: "sidebar-tab",
  order: 30,
  component: placeholder("component", (t) => ({
    title: t("left.tabs.componentsEmpty.title"),
    body: t("left.tabs.componentsEmpty.body"),
  })),
});

definePanel({
  id: "sidebar.assets",
  titleKey: "left.tabs.assets",
  icon: "asset",
  placement: "sidebar-tab",
  order: 40,
  component: placeholder("asset", (t) => ({
    title: t("left.tabs.assetsEmpty.title"),
    body: t("left.tabs.assetsEmpty.body"),
  })),
});
