import { createCollection, createVariable, setScopes, setValue } from "@virta/tokens";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";

const HTML = '<main data-vid="mc8r3t2n"><p data-vid="pa1b2c3d">One</p></main>';
const RECT = { x: 0, y: 0, width: 200, height: 40 };
const px = (value: number) => `${value}px`;
const box = (kind: string, values: readonly number[]) =>
  Object.fromEntries(
    ["top", "right", "bottom", "left"].map((side, index) => [
      `${kind}-${side}`,
      px(values[index] ?? 0),
    ]),
  );
const PARAGRAPH: ElementInfo = {
  vid: "pa1b2c3d",
  tag: "p",
  attributes: [],
  text: "One",
  textOnly: true,
  styles: { ...box("padding", [8, 8, 8, 8]), ...box("margin", [0, 0, 16, 0]) },
  rect: RECT,
  parent: { tag: "main", display: "block", flexDirection: "row" },
};
const MEDIA = (body: string) => `@media (max-width: 390px) {\n  .virta-pa1b2c3d {\n${body}  }\n}\n`;

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup() {
  const tab = await renderDesignTab({ [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) });
  cleanup = () => tab.locks.stop();
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  tab.modes.selectElement(FRAME, { vid: "pa1b2c3d", tag: "p", rect: RECT });
  tab.modes.setInspected(FRAME, { vid: "pa1b2c3d", info: PARAGRAPH });
  await expect.element(tab.screen.getByTestId("design-spacing")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const css = () => tab.source().getText("managedCss").toJSON();
  return { ...tab, css };
}

describe("SpacingPanel", () => {
  it("writes the shorthand in linked mode", async () => {
    const { screen, css } = await setup();
    await expect.element(screen.getByRole("textbox", { name: "Margin bottom" })).toHaveValue("16");
    await screen.getByRole("button", { name: "Padding, same on all sides" }).click();
    const padding = screen.getByRole("textbox", { name: "Padding", exact: true });
    await expect.element(padding).toHaveValue("8");
    await userEvent.fill(padding, "12");
    await userEvent.keyboard("{Enter}");
    expect(css()).toBe(MEDIA("    padding: 12px;\n"));
  });

  it("binds padding to a spacing variable, shows its name and detaches it", async () => {
    const { screen, css, project } = await setup();
    const { collectionId, modeId } = createCollection(
      project,
      { name: "Space", modeName: "Value" },
      "user",
    );
    const md = createVariable(
      project,
      collectionId,
      { name: "spacing/md", type: "number" },
      "user",
    );
    setValue(project, collectionId, md.id, modeId, 16, "user");
    setScopes(project, collectionId, md.id, ["spacing"], "user");
    const radius = createVariable(
      project,
      collectionId,
      { name: "radius/lg", type: "number" },
      "user",
    );
    setScopes(project, collectionId, radius.id, ["radius"], "user");

    await screen.getByRole("button", { name: "Padding, same on all sides" }).click();
    await screen.getByRole("button", { name: "Bind Padding to a variable" }).click();
    // Only variables scoped to spacing (or to everything) are offered.
    await expect.element(page.getByRole("button", { name: /radius\/lg/ })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /spacing\/md/ }).click();
    expect(css()).toBe(MEDIA("    padding: var(--spacing-md);\n"));
    const padding = screen.getByRole("textbox", { name: "Padding", exact: true });
    await expect.element(padding).toHaveValue("spacing/md");
    // The field may cut the name: its tooltip has it whole.
    await userEvent.hover(padding);
    await expect.element(page.getByRole("tooltip")).toHaveTextContent("Padding: spacing/md");

    await screen.getByRole("button", { name: "Bind Padding to a variable" }).click();
    await page.getByRole("button", { name: "Detach spacing/md" }).click();
    expect(css()).toBe(MEDIA("    padding: 16px;\n"));
    await expect.element(padding).toHaveValue("16");
  });

  it("writes longhands in independent mode", async () => {
    const { screen, css } = await setup();
    await userEvent.fill(screen.getByRole("textbox", { name: "Padding left" }), "24");
    await userEvent.keyboard("{Enter}");
    expect(css()).toBe(MEDIA("    padding-left: 24px;\n"));
    await userEvent.fill(screen.getByRole("textbox", { name: "Margin top" }), "-4");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("margin-top: -4px;");
    expect(css()).not.toContain("margin:");
  });

  it("keeps !important when a side of an important shorthand is edited", async () => {
    const { screen, css, source } = await setup();
    source().getText("managedCss").insert(0, MEDIA("    padding: 8px !important;\n"));
    await expect.element(screen.getByRole("textbox", { name: "Padding top" })).toHaveValue("8");
    await userEvent.fill(screen.getByRole("textbox", { name: "Padding left" }), "24");
    await userEvent.keyboard("{Enter}");
    expect(css()).toBe(
      MEDIA(
        "    padding-top: 8px !important;\n    padding-right: 8px !important;\n" +
          "    padding-bottom: 8px !important;\n    padding-left: 24px !important;\n",
      ),
    );
  });

  it("scrubs a value by dragging its prefix and writes it on release", async () => {
    const tab = await setup();
    const { screen, css } = tab;
    await screen.getByRole("button", { name: "Padding, same on all sides" }).click();
    const handle = screen
      .getByTestId("design-spacing")
      .element()
      .querySelector<HTMLElement>(".vd-box__all .vd-scrub");
    if (!handle) throw new Error("no scrub handle");
    const { x, y } = handle.getBoundingClientRect();
    const pointer = (type: string, clientX: number) =>
      handle.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY: y }),
      );
    let writes = 0;
    tab
      .source()
      .getText("managedCss")
      .observe(() => {
        writes += 1;
      });
    pointer("pointerdown", x);
    pointer("pointermove", x + 6);
    pointer("pointermove", x + 14);
    pointer("pointermove", x + 20);
    await expect
      .element(page.getByRole("textbox", { name: "Padding", exact: true }))
      .toHaveValue("18");
    expect(css()).toBe("");
    pointer("pointerup", x + 20);
    await expect.poll(css).toBe(MEDIA("    padding: 18px;\n"));
    // One write, so one undo step, for the whole drag.
    expect(writes).toBe(1);
  });
});
