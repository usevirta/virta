import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";

const HTML =
  '<main data-vid="mc8r3t2n"><div class="row" data-vid="rw4r8s2x">' +
  '<p data-vid="pa1b2c3d">One</p></div></main>';
const RECT = { x: 0, y: 0, width: 120.4, height: 40 };
const CARD: ElementInfo = {
  vid: "pa1b2c3d",
  tag: "p",
  attributes: [],
  text: "One",
  textOnly: true,
  styles: { width: "120.4px", height: "40px", "min-width": "auto", "max-width": "none" },
  rect: RECT,
  parent: { tag: "div", display: "flex", flexDirection: "row" },
};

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
  tab.modes.setInspected(FRAME, { vid: "pa1b2c3d", info: CARD });
  await expect.element(tab.screen.getByTestId("design-size")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const css = () => tab.source().getText("managedCss").toJSON();
  return { ...tab, css };
}

describe("DimensionsPanel", () => {
  it("shows the rendered size and writes width: fit-content for hug", async () => {
    const { screen, css } = await setup();
    await expect.element(screen.getByRole("textbox", { name: "Width" })).toHaveValue("120.4");
    await expect.element(screen.getByRole("combobox", { name: "Width mode" })).toHaveValue("auto");
    await screen.getByRole("combobox", { name: "Width mode" }).selectOptions("hug");
    expect(css()).toBe(
      "@media (max-width: 390px) {\n  .virta-pa1b2c3d {\n    width: fit-content;\n  }\n}\n",
    );
    await expect.element(screen.getByRole("combobox", { name: "Width mode" })).toHaveValue("hug");
  });

  it("fills a flex row with flex: 1, then fixes the width at the rendered size", async () => {
    const { screen, css } = await setup();
    await screen.getByRole("combobox", { name: "Width mode" }).selectOptions("fill");
    expect(css()).toContain("flex: 1;");
    expect(css()).not.toContain(" width:");
    await expect.element(screen.getByRole("combobox", { name: "Width mode" })).toHaveValue("fill");
    // Height crosses the row: fill is 100% there.
    await screen.getByRole("combobox", { name: "Height mode" }).selectOptions("fill");
    expect(css()).toContain("height: 100%;");

    await screen.getByRole("combobox", { name: "Width mode" }).selectOptions("fixed");
    expect(css()).toContain("width: 120px;");
    expect(css()).not.toContain("flex: 1");
  });

  it("writes a typed width and the min and max limits", async () => {
    const { screen, css } = await setup();
    await userEvent.fill(screen.getByRole("textbox", { name: "Width" }), "200");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("width: 200px;");
    await expect.element(screen.getByRole("combobox", { name: "Width mode" })).toHaveValue("fixed");
    await expect.element(screen.getByRole("textbox", { name: "Maximum width" })).toHaveValue("");
    await userEvent.fill(screen.getByRole("textbox", { name: "Maximum width" }), "50%");
    await userEvent.keyboard("{Enter}");
    await userEvent.fill(screen.getByRole("textbox", { name: "Minimum height" }), "24");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("max-width: 50%;");
    expect(css()).toContain("min-height: 24px;");
  });

  it("keeps !important on a width it replaces and shows the value without it", async () => {
    const { screen, css, source } = await setup();
    source()
      .getText("managedCss")
      .insert(
        0,
        "@media (max-width: 390px) {\n  .virta-pa1b2c3d {\n    width: 120px !important;\n  }\n}\n",
      );
    await expect.element(screen.getByRole("textbox", { name: "Width" })).toHaveValue("120");
    await expect.element(screen.getByRole("combobox", { name: "Width mode" })).toHaveValue("fixed");
    await userEvent.fill(screen.getByRole("textbox", { name: "Width" }), "200");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("width: 200px !important;");
  });
});
