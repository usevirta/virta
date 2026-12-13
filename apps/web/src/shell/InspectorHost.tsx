import { useT } from "../i18n/hooks";
import { useInspectorHeading } from "../panels/right/useInspectorHeading";
import { Button, cx, Icon, Tab, TabList, TabPanel, Tabs } from "../ui";
import { PanelOutlet } from "./panels/PanelOutlet";
import { getPanel, listPanels, openPanel } from "./panels/registry";
import { usePanelRegistry, useShell, useShellState } from "./shell-context";
import { activeTab } from "./shell-store";

/** The Prototype tab uses the flow blue when selected (16 · one accent, one meaning). */
const FLOW_TABS = new Set(["inspector.prototype"]);

/**
 * Inspector tabs (Design, Prototype, Code and every `inspector-tab` panel). Docked on the right in
 * Classic; the contextual card in Focus (`floating`), with a heading and a close button.
 */
export function InspectorHost({ floating = false }: { floating?: boolean }) {
  const t = useT("common");
  const tUi = useT("ui");
  const { store } = useShell();
  usePanelRegistry();
  const panels = useShellState((state) => state.panels);
  const tabs = listPanels("inspector-tab");
  const active = activeTab(panels, "inspector-tab");
  const activeDef = active ? getPanel(active.id) : undefined;
  const pinned = useShellState((state) => state.inspectorPinned);
  const heading = useInspectorHeading();

  return (
    <div className={cx("ins", floating && "ins--float")}>
      {floating && activeDef ? (
        <div className="ins-head">
          <span className="ins-head__icon">
            <Icon name={heading?.icon ?? activeDef.icon} />
          </span>
          <span className="ins-head__title v-ellipsis">
            {heading?.title ?? t(activeDef.titleKey)}
          </span>
          <Button
            icon
            variant="ghost"
            size="sm"
            className={pinned ? "is-active" : undefined}
            aria-label={t("shell.dockInspector")}
            aria-pressed={pinned}
            tip={t("shell.dockInspector")}
            onClick={() => {
              store.setInspectorPinned(!pinned);
            }}
          >
            <Icon name="sidebarRight" />
          </Button>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={tUi("close")}
            onClick={() => {
              store.setInspectorOpen(false);
            }}
          >
            <Icon name="close" />
          </Button>
        </div>
      ) : null}
      {active ? (
        <Tabs
          className="ins-tabsroot"
          value={active.id}
          onValueChange={(id) => {
            openPanel(id);
          }}
        >
          <TabList className="ins-tabs" aria-label={t("shell.inspectorTabs")}>
            {tabs.map((def) => (
              <Tab
                key={def.id}
                value={def.id}
                className={FLOW_TABS.has(def.id) ? "ins-tab--flow" : undefined}
              >
                {t(def.titleKey)}
              </Tab>
            ))}
          </TabList>
          <TabPanel value={active.id} className="ins-body">
            <PanelOutlet placement="inspector-tab" />
          </TabPanel>
        </Tabs>
      ) : null}
    </div>
  );
}
