import { useT } from "../../i18n/hooks";
import { EmptyState, type IconName } from "../../ui";
import "../../shortcuts/HelpPanel";
import { definePanel } from "./registry";

type Copy = (t: ReturnType<typeof useT>) => { title: string; body: string };

/**
 * Empty state of a core tab whose content has not landed yet. The features that fill these tabs
 * (pages, layers, design, prototype, code) replace the component and keep the panel id.
 */
function emptyTab(icon: IconName, copy: Copy) {
  return function EmptyTab() {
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
  component: emptyTab("page", (t) => ({
    title: t("shell.tabs.pagesEmpty.title"),
    body: t("shell.tabs.pagesEmpty.body"),
  })),
});

definePanel({
  id: "sidebar.layers",
  titleKey: "shell.tabs.layers",
  icon: "layers",
  placement: "sidebar-tab",
  order: 20,
  component: emptyTab("layers", (t) => ({
    title: t("shell.tabs.layersEmpty.title"),
    body: t("shell.tabs.layersEmpty.body"),
  })),
});

definePanel({
  id: "inspector.design",
  titleKey: "shell.tabs.design",
  icon: "design",
  placement: "inspector-tab",
  order: 10,
  component: emptyTab("design", (t) => ({
    title: t("shell.tabs.nothingSelected"),
    body: t("shell.tabs.designEmpty"),
  })),
});

definePanel({
  id: "inspector.prototype",
  titleKey: "shell.tabs.prototype",
  icon: "flow",
  placement: "inspector-tab",
  order: 20,
  component: emptyTab("flow", (t) => ({
    title: t("shell.tabs.nothingSelected"),
    body: t("shell.tabs.prototypeEmpty"),
  })),
});

definePanel({
  id: "inspector.code",
  titleKey: "shell.tabs.code",
  icon: "code",
  placement: "inspector-tab",
  order: 30,
  component: emptyTab("code", (t) => ({
    title: t("shell.tabs.nothingSelected"),
    body: t("shell.tabs.codeEmpty"),
  })),
});
