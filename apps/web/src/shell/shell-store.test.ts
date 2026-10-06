import { describe, expect, it } from "vitest";
import { definePanel, type Placement } from "./panels/registry";
import { activeTab, createShellStore, inspectorCardVisible } from "./shell-store";

const Empty = () => null;
const def = (id: string, placement: Placement, order = 100) =>
  definePanel({ id, titleKey: id, icon: "spark", placement, order, component: Empty });

const sidebarA = def("store.sidebar.a", "sidebar-tab", 1);
const sidebarB = def("store.sidebar.b", "sidebar-tab", 2);
const inspector = def("store.inspector", "inspector-tab", 1);
const modalA = def("store.modal.a", "modal");
const modalB = def("store.modal.b", "modal");
const drawerA = def("store.drawer.a", "drawer");
const drawerB = def("store.drawer.b", "drawer");

describe("shell store", () => {
  it("shows the first registered tab by default and switches on open", () => {
    const store = createShellStore();
    expect(activeTab(store.getState().panels, "sidebar-tab")?.id).toBe(sidebarA.id);
    expect(store.isOpen(sidebarA)).toBe(true);
    store.open(sidebarB, { from: "test" });
    expect(store.isOpen(sidebarB)).toBe(true);
    expect(store.isOpen(sidebarA)).toBe(false);
    expect(store.getState().navOpen).toBe(true);
    store.close(sidebarB);
    expect(store.isOpen(sidebarA)).toBe(true);
    expect(store.getState().navOpen).toBe(false);
  });

  it("keeps the instance when the selected tab is opened again with new params", () => {
    const store = createShellStore();
    store.open(sidebarB, 1);
    const first = activeTab(store.getState().panels, "sidebar-tab");
    store.open(sidebarB, 2);
    const second = activeTab(store.getState().panels, "sidebar-tab");
    expect(second?.instance).toBe(first?.instance);
    expect(second?.params).toBe(2);
  });

  it("stacks modals, keeps one drawer, and restarts a panel opened again", () => {
    const store = createShellStore();
    store.open(modalA, undefined);
    store.open(modalB, undefined);
    store.open(drawerA, undefined);
    store.open(drawerB, undefined);
    expect(store.getState().panels.map((panel) => panel.id)).toEqual([
      modalA.id,
      modalB.id,
      drawerB.id,
    ]);
    const before = store.getState().panels[0]?.instance;
    store.open(modalA, { again: true });
    expect(store.getState().panels[0]?.instance).not.toBe(before);
    expect(store.getState().panels[0]?.params).toEqual({ again: true });
  });

  it("shows the inspector card for a new anchor and keeps it closed while the anchor moves", () => {
    const store = createShellStore();
    expect(inspectorCardVisible(store.getState())).toBe(false);
    store.setInspectorAnchor({ left: 1, top: 1, width: 1, height: 1 });
    expect(inspectorCardVisible(store.getState())).toBe(true);
    store.setInspectorOpen(false);
    store.setInspectorAnchor({ left: 2, top: 1, width: 1, height: 1 });
    expect(inspectorCardVisible(store.getState())).toBe(false);
    store.setInspectorAnchor(null);
    store.open(inspector, undefined);
    expect(inspectorCardVisible(store.getState())).toBe(true);
  });
});
