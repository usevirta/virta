import { useT } from "../i18n/hooks";
import { Button, Icon, Tab, TabList, TabPanel, Tabs } from "../ui";
import { PanelOutlet } from "./panels/PanelOutlet";
import { listPanels, openPanel } from "./panels/registry";
import { usePanelRegistry, useShell, useShellState } from "./shell-context";
import { activeTab } from "./shell-store";

/**
 * Boards list on top, then the `sidebar-tab` panels. Docked on the left in Classic; inside the
 * summonable navigation card in Focus (`floating`), with a heading and a close button.
 */
export function SidebarHost({ floating = false }: { floating?: boolean }) {
  const t = useT("common");
  const tUi = useT("ui");
  const { config, store } = useShell();
  usePanelRegistry();
  const panels = useShellState((state) => state.panels);
  const tabs = listPanels("sidebar-tab");
  const active = activeTab(panels, "sidebar-tab");

  return (
    <div className="sb">
      {floating ? (
        <div className="sb-floathead">
          <span className="v-title">{t("shell.nav.title")}</span>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={tUi("close")}
            onClick={() => {
              store.setNavOpen(false);
            }}
          >
            <Icon name="close" />
          </Button>
        </div>
      ) : null}
      {config.boardsList ? <section className="sb-boards">{config.boardsList}</section> : null}
      {active ? (
        <Tabs
          className="sb-tabsroot"
          value={active.id}
          onValueChange={(id) => {
            openPanel(id);
          }}
        >
          <TabList className="sb-tabs" aria-label={t("shell.sidebarTabs")}>
            {tabs.map((def) => (
              <Tab key={def.id} value={def.id}>
                {t(def.titleKey)}
              </Tab>
            ))}
          </TabList>
          <TabPanel value={active.id} className="sb-body">
            <PanelOutlet placement="sidebar-tab" />
          </TabPanel>
        </Tabs>
      ) : null}
    </div>
  );
}
