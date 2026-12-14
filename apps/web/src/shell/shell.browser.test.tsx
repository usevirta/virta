import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { IS_MAC } from "../shortcuts/registry";
import { ThemeProvider, ToastProvider } from "../ui";
import { openBoardMenu, type BoardMenuEntry } from "./context-menu";
import { CARD_BOTTOM, CARD_TOP } from "./inspector-placement";
import {
  closePanel,
  definePanel,
  isPanelOpen,
  openPanel,
  type PanelProps,
  type Placement,
} from "./panels/registry";
import { Shell } from "./Shell";
import { useShell, type ShellContextValue } from "./shell-context";
import { setInspectorAnchor } from "./shell-store";
import { MODE_STORAGE_KEY, type UiPrefs, type UiPrefsPatch } from "./ui-prefs";
import { UiPrefsProvider } from "./UiPrefsProvider";
import "../panels/left/LeftPanel";

type Params = { label: string };

/** Fixture panel: shows its params and keeps a local counter, to prove the instance survives. */
function FixturePanel({ params, placement }: PanelProps<Params>) {
  const [count, setCount] = useState(0);
  return (
    <div data-fixture={placement}>
      <p>params {params?.label}</p>
      <button
        type="button"
        onClick={() => {
          setCount((value) => value + 1);
        }}
      >
        {`${placement} count ${count}`}
      </button>
    </div>
  );
}

const FIXTURES: Record<Placement, string> = {
  modal: "fixture.modal",
  drawer: "fixture.drawer",
  "sidebar-tab": "fixture.sidebar",
  "inspector-tab": "fixture.inspector",
  page: "fixture.page",
};

for (const [placement, id] of Object.entries(FIXTURES) as [Placement, string][]) {
  definePanel<Params>({
    id,
    titleKey: `fixture.${placement}`,
    icon: "spark",
    placement,
    order: 90,
    component: FixturePanel,
  });
}

/** Canvas content with its own state, and a probe that exposes the shell context to the test. */
function Canvas({ onShell }: { onShell: (shell: ShellContextValue) => void }) {
  onShell(useShell());
  const [clicks, setClicks] = useState(0);
  return (
    <div>
      <input aria-label="Canvas field" />
      <button
        type="button"
        onClick={() => {
          setClicks((value) => value + 1);
        }}
      >
        {`canvas clicks ${clicks}`}
      </button>
    </div>
  );
}

async function renderShell(
  options: {
    saved?: UiPrefs | null;
    save?: (patch: UiPrefsPatch) => Promise<void>;
    onPresent?: () => void;
    onBoardChange?: (id: string) => void;
  } = {},
) {
  let latest: ShellContextValue | null = null;
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={options.saved ?? null} save={options.save}>
          <MemoryRouter>
            <Shell
              aria-label="Project editor"
              workspace={{ name: "Acme", href: "/w/acme" }}
              projectName="Checkout"
              boards={[
                { id: "b1", name: "Board 1" },
                { id: "b2", name: "Board 2" },
              ]}
              boardId="b1"
              onPresent={options.onPresent}
              onBoardChange={options.onBoardChange}
              tools={<span>tools slot</span>}
            >
              <Canvas
                onShell={(value) => {
                  latest = value;
                }}
              />
            </Shell>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return () => {
    if (!latest) throw new Error("Shell not mounted");
    return latest;
  };
}

const MOD_BACKSLASH = IS_MAC ? "{Meta>}\\{/Meta}" : "{Control>}\\{/Control}";

function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Nothing matches ${selector}`);
  return found;
}

const appMode = () => document.querySelector<HTMLElement>(".v-app")?.dataset["mode"];

async function switchMode(to: "Classic" | "Focus") {
  await page.getByRole("radio", { name: to }).click();
  await expect.poll(appMode).toBe(to.toLowerCase());
}

beforeEach(async () => {
  await page.viewport(1440, 900);
  localStorage.removeItem(MODE_STORAGE_KEY);
});

afterEach(() => {
  localStorage.removeItem(MODE_STORAGE_KEY);
  localStorage.removeItem("virta.theme");
  document.documentElement.removeAttribute("data-theme");
});

const running = (el: HTMLElement) =>
  el.getAnimations().filter((animation) => animation.playState !== "finished").length;

describe("shell modes", () => {
  it("shows only navigation and playback on a phone and preserves the saved layout", async () => {
    await page.viewport(390, 844);
    const save = vi.fn(() => Promise.resolve());
    const onPresent = vi.fn();
    const onBoardChange = vi.fn();
    const shell = await renderShell({
      saved: { mode: "focus", theme: "system" },
      save,
      onPresent,
      onBoardChange,
    });
    expect(appMode()).toBe("compact");
    expect(shell().compact).toBe(true);
    expect(document.documentElement.dataset["mode"]).toBe("compact");
    expect(
      document.querySelector(".cl-top, .cl-left, .cl-right, .fc-file, .v-modeswitch"),
    ).toBeNull();
    expect(page.getByText("tools slot").query()).toBeNull();
    const canvas = element("main.v-canvas-wrap");
    expect(canvas.clientWidth).toBe(390);
    await page.getByRole("button", { name: "Board 1" }).click();
    await page.getByText("Board 2").click();
    expect(onBoardChange).toHaveBeenCalledExactlyOnceWith("b2");
    await page.getByRole("button", { name: "Present" }).click();
    expect(onPresent).toHaveBeenCalledOnce();
    await userEvent.keyboard(MOD_BACKSLASH);
    expect(save).not.toHaveBeenCalled();

    await page.viewport(1440, 900);
    await expect.poll(appMode).toBe("focus");
    expect(shell().compact).toBe(false);
    expect(element("main.v-canvas-wrap")).toBe(canvas);
    expect(save).not.toHaveBeenCalled();
  });

  it("renders the Classic chrome around the canvas and the Focus pills over it", async () => {
    await renderShell();
    expect(appMode()).toBe("classic");
    await expect.element(page.getByRole("button", { name: "Main menu" })).toBeVisible();
    expect(element(".v-logo .v-brand").getAttribute("aria-hidden")).toBe("true");
    expect(element(".cl-top").getBoundingClientRect().height).toBe(52);
    await expect
      .element(page.getByRole("complementary", { name: "Project navigation" }))
      .toBeVisible();
    await expect.element(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    await expect.element(page.getByRole("tab", { name: "Design" })).toBeVisible();
    expect(document.documentElement.dataset["mode"]).toBe("classic");

    await switchMode("Focus");
    expect(document.querySelector(".cl-top")).toBeNull();
    expect(getComputedStyle(element(".fc-file")).top).toBe("14px");
    await expect
      .element(page.getByRole("toolbar", { name: "Tools" }))
      .toHaveTextContent("tools slot");
    expect(document.documentElement.dataset["mode"]).toBe("focus");
  });

  it("toggles with Mod+\\ also from a text field, without remounting the canvas", async () => {
    const save = vi.fn(() => Promise.resolve());
    const shell = await renderShell({ save });
    const canvas = element("main.v-canvas-wrap");
    await page.getByRole("button", { name: "canvas clicks 0" }).click();
    openPanel(FIXTURES["inspector-tab"], { label: "kept" });
    const stateBefore = shell().store.getState();

    await page.getByRole("textbox", { name: "Canvas field" }).fill("typing");
    await userEvent.keyboard(MOD_BACKSLASH);
    await expect.poll(appMode).toBe("focus");
    expect(element("main.v-canvas-wrap")).toBe(canvas);
    await expect.element(page.getByRole("button", { name: "canvas clicks 1" })).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Canvas field" })).toHaveValue("typing");
    expect(shell().store.getState()).toBe(stateBefore);
    expect(save).toHaveBeenLastCalledWith({ mode: "focus" });
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe("focus");

    await userEvent.keyboard(MOD_BACKSLASH);
    await expect.poll(appMode).toBe("classic");
    expect(element("main.v-canvas-wrap")).toBe(canvas);
    expect(shell().store.getState()).toBe(stateBefore);
    closePanel(FIXTURES["inspector-tab"]);
  });

  it("toggles with the mode switch and the main menu", async () => {
    await renderShell();
    await switchMode("Focus");
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Classic mode" }).click();
    await expect.poll(appMode).toBe("classic");
  });

  it("reports the canvas offset change so the camera can keep the content in place", async () => {
    const shell = await renderShell();
    const shifts: { dx: number; dy: number }[] = [];
    shell().onCanvasShift((shift) => {
      shifts.push(shift);
    });
    const before = element("main.v-canvas-wrap").getBoundingClientRect();
    await switchMode("Focus");
    const after = element("main.v-canvas-wrap").getBoundingClientRect();
    await expect.poll(() => shifts.length).toBe(1);
    expect(shifts[0]).toEqual({ dx: before.left - after.left, dy: before.top - after.top });
    expect(shifts[0]?.dx).toBeGreaterThan(0);
  });

  it("starts in the saved mode and theme", async () => {
    await renderShell({ saved: { mode: "focus", theme: "dark" } });
    expect(appMode()).toBe("focus");
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("dark");
  });
});

describe("panel placements", () => {
  /** The element that hosts a placement in the current mode. */
  function host(placement: Placement, mode: "classic" | "focus"): HTMLElement {
    const fixture = element(`[data-fixture="${placement}"]`);
    const selectors: Record<Placement, Record<"classic" | "focus", string>> = {
      modal: { classic: ".v-modal", focus: ".v-modal" },
      drawer: { classic: ".v-drawer", focus: ".v-drawer" },
      "sidebar-tab": { classic: ".cl-left", focus: ".fc-left.is-open" },
      "inspector-tab": { classic: ".cl-right", focus: ".fc-card.is-open" },
      page: { classic: ".v-pageview", focus: ".v-pageview" },
    };
    const container = fixture.closest<HTMLElement>(selectors[placement][mode]);
    if (!container) throw new Error(`${placement} is not in its ${mode} host`);
    return container;
  }

  async function settled(el: HTMLElement) {
    await expect.poll(() => running(el)).toBe(0);
  }

  it.each(Object.keys(FIXTURES) as Placement[])(
    "%s renders in its host in both modes and survives the switch with params and state",
    async (placement) => {
      await renderShell();
      const id = FIXTURES[placement];
      openPanel(id, { label: `for ${placement}` });
      expect(isPanelOpen(id)).toBe(true);
      await expect.element(page.getByText(`params for ${placement}`)).toBeVisible();
      host(placement, "classic");
      if (placement === "drawer") {
        // Classic: on the right under the top bar.
        await settled(host(placement, "classic"));
        expect(host(placement, "classic").getBoundingClientRect().top).toBe(52);
      }
      await page.getByRole("button", { name: `${placement} count 0` }).click();

      // Modal and page views cover the shell: switch with the shortcut.
      await userEvent.keyboard(MOD_BACKSLASH);
      await expect.poll(appMode).toBe("focus");
      expect(isPanelOpen(id)).toBe(true);
      await expect.element(page.getByText(`params for ${placement}`)).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: `${placement} count 1` }))
        .toBeVisible();
      host(placement, "focus");
      if (placement === "drawer") {
        // Focus: a floating card between the pills and the dock.
        await settled(host(placement, "focus"));
        const rect = host(placement, "focus").getBoundingClientRect();
        expect(rect.top).toBe(68);
        expect(innerWidth - rect.right).toBe(14);
      }

      await userEvent.keyboard(MOD_BACKSLASH);
      await expect.poll(appMode).toBe("classic");
      await expect
        .element(page.getByRole("button", { name: `${placement} count 1` }))
        .toBeVisible();
      host(placement, "classic");
      closePanel(id);
    },
  );
});

describe("focus cards", () => {
  function inViewport(rect: DOMRect) {
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(CARD_TOP);
    expect(rect.right).toBeLessThanOrEqual(innerWidth);
    expect(rect.bottom).toBeLessThanOrEqual(innerHeight - CARD_BOTTOM + 1);
  }

  const anchors: [string, AnchorLike][] = [
    ["left edge", { left: -120, top: 380, width: 160, height: 120 }],
    ["right edge", { left: 1380, top: 380, width: 160, height: 120 }],
    ["top edge", { left: 600, top: -60, width: 200, height: 90 }],
    ["bottom edge", { left: 600, top: 860, width: 200, height: 200 }],
    ["middle", { left: 400, top: 300, width: 200, height: 150 }],
  ];
  type AnchorLike = { left: number; top: number; width: number; height: number };

  it("the inspector card follows the anchor and never leaves the viewport", async () => {
    await renderShell({ saved: { mode: "focus", theme: "light" } });
    expect(page.getByRole("region", { name: "Inspector" }).query()).toBeNull();
    let previous: DOMRect | null = null;
    for (const [, anchor] of anchors) {
      setInspectorAnchor(anchor);
      const card = page.getByRole("region", { name: "Inspector" });
      await expect.element(card).toBeVisible();
      await expect
        .poll(() => {
          const rect = element(".fc-card.is-open").getBoundingClientRect();
          return previous === null || rect.left !== previous.left || rect.top !== previous.top;
        })
        .toBe(true);
      // Wait for the move transition to end before measuring.
      await expect.poll(() => running(element(".fc-card.is-open"))).toBe(0);
      const rect = element(".fc-card.is-open").getBoundingClientRect();
      inViewport(rect);
      previous = rect;
    }
    // Beside a visible anchor, the dashed connector joins the card to it.
    expect(document.querySelector(".fc-nub")).not.toBeNull();

    setInspectorAnchor(null);
    await expect.element(page.getByRole("region", { name: "Inspector" })).not.toBeInTheDocument();
  });

  it("closes the inspector card with Esc; a new selection brings it back", async () => {
    await renderShell({ saved: { mode: "focus", theme: "light" } });
    setInspectorAnchor({ left: 400, top: 300, width: 200, height: 150 });
    await expect.element(page.getByRole("region", { name: "Inspector" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("region", { name: "Inspector" })).not.toBeInTheDocument();
    setInspectorAnchor({ left: 420, top: 300, width: 200, height: 150 });
    await expect.element(page.getByRole("region", { name: "Inspector" })).not.toBeInTheDocument();
    setInspectorAnchor(null);
    setInspectorAnchor({ left: 420, top: 300, width: 200, height: 150 });
    await expect.element(page.getByRole("region", { name: "Inspector" })).toBeVisible();
  });

  it("the navigation card opens and closes, and Esc closes it", async () => {
    await renderShell({ saved: { mode: "focus", theme: "light" } });
    const toggle = page.getByRole("button", { name: "Layers & pages" });
    const card = page.getByRole("dialog", { name: "Layers and pages" });
    expect(card.query()).toBeNull();

    await toggle.click();
    await expect.element(card).toBeVisible();
    await expect.element(card.getByRole("tab", { name: "Pages" })).toBeVisible();
    await toggle.click();
    await expect.element(card).not.toBeInTheDocument();

    await toggle.click();
    await expect.element(card).toBeVisible();
    // Esc works with focus anywhere, also inside a text field.
    await page.getByRole("textbox", { name: "Canvas field" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(card).not.toBeInTheDocument();

    await toggle.click();
    await card.getByRole("button", { name: "Close" }).click();
    await expect.element(card).not.toBeInTheDocument();
  });
});

describe("board menu", () => {
  function entries(onSelect: (label: string) => void, count: number): BoardMenuEntry[] {
    const items: BoardMenuEntry[] = Array.from({ length: count }, (_, index) => ({
      label: `Action ${index + 1}`,
      icon: "spark",
      onSelect: () => {
        onSelect(`Action ${index + 1}`);
      },
    }));
    return [items[0], { separator: true }, ...items.slice(1)].filter(
      (entry): entry is BoardMenuEntry => entry !== undefined,
    );
  }

  it("shows a context menu in Classic", async () => {
    await renderShell();
    const selected = vi.fn();
    openBoardMenu(entries(selected, 3), { x: 500, y: 400 });
    const menu = page.getByRole("menu", { name: "Board actions" });
    await expect.element(menu).toBeVisible();
    expect(element(".v-menu").classList.contains("v-radial")).toBe(false);
    await expect.poll(() => menu.getByRole("menuitem").elements().length).toBe(3);
    await menu.getByRole("menuitem", { name: "Action 2" }).click();
    expect(selected).toHaveBeenCalledWith("Action 2");
    await expect.element(menu).not.toBeInTheDocument();
  });

  it("shows the radial menu in Focus with the same actions", async () => {
    await renderShell({ saved: { mode: "focus", theme: "light" } });
    const selected = vi.fn();
    openBoardMenu(entries(selected, 3), { x: 500, y: 400 });
    const menu = page.getByRole("menu", { name: "Board actions" });
    await expect.element(menu.getByRole("menuitem", { name: "Action 1" })).toBeVisible();
    expect(element(".v-radial")).toBeTruthy();
    await expect.poll(() => menu.getByRole("menuitem").elements().length).toBe(3);
    await menu.getByRole("menuitem", { name: "Action 2" }).click();
    expect(selected).toHaveBeenCalledWith("Action 2");
    await expect.element(menu).not.toBeInTheDocument();
  });

  it("puts the overflow behind More in Focus", async () => {
    await renderShell({ saved: { mode: "focus", theme: "light" } });
    const selected = vi.fn();
    openBoardMenu(entries(selected, 10), { x: 600, y: 400 });
    const radial = page.getByRole("menu", { name: "Board actions" });
    await expect.poll(() => radial.getByRole("menuitem").elements().length).toBe(8);
    await expect.element(radial.getByRole("menuitem", { name: "Action 7" })).toBeVisible();
    expect(radial.getByRole("menuitem", { name: "Action 8" }).query()).toBeNull();
    await radial.getByRole("menuitem", { name: "More" }).click();
    const full = page.getByRole("menu", { name: "Board actions" });
    await expect.poll(() => full.getByRole("menuitem").elements().length).toBe(10);
    await full.getByRole("menuitem", { name: "Action 10" }).click();
    expect(selected).toHaveBeenCalledWith("Action 10");
  });
});
