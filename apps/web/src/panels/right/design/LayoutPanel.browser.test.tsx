import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";

const HTML =
  '<main data-vid="mc8r3t2n"><div class="cards" data-vid="cd4r8s2x">' +
  '<p data-vid="pa1b2c3d">One</p><p data-vid="pb2c3d4e">Two</p></div></main>';
const RECT = { x: 0, y: 0, width: 390, height: 120 };
const BLOCK: ElementInfo = {
  vid: "cd4r8s2x",
  tag: "div",
  attributes: [{ name: "class", value: "cards" }],
  text: "OneTwo",
  textOnly: false,
  styles: { display: "block", "row-gap": "normal", "column-gap": "normal" },
  rect: RECT,
  parent: { tag: "main", display: "block", flexDirection: "row" },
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
  tab.modes.selectElement(FRAME, { vid: "cd4r8s2x", tag: "div", rect: RECT });
  tab.modes.setInspected(FRAME, { vid: "cd4r8s2x", info: BLOCK });
  await expect.element(tab.screen.getByTestId("design-layout")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const css = () => tab.source().getText("managedCss").toJSON();
  return { ...tab, css };
}

describe("LayoutPanel", () => {
  it('writes "horizontal, gap 16" as flex, row and a 16px gap at the frame breakpoint', async () => {
    const { screen, css } = await setup();
    await expect.element(screen.getByRole("textbox", { name: "Gap" })).not.toBeInTheDocument();
    await screen.getByRole("radio", { name: "Auto layout (flex)" }).click();
    await expect.element(screen.getByRole("radio", { name: "Horizontal" })).toBeChecked();
    await userEvent.fill(screen.getByRole("textbox", { name: "Gap" }), "16");
    await userEvent.keyboard("{Enter}");
    expect(css()).toBe(
      "@media (max-width: 390px) {\n  .virta-cd4r8s2x {\n    display: flex;\n" +
        "    flex-direction: row;\n    gap: 16px;\n  }\n}\n",
    );
  });

  it("aligns with the matrix, wraps and switches direction", async () => {
    const { screen, css } = await setup();
    await screen.getByRole("radio", { name: "Auto layout (flex)" }).click();
    await screen.getByRole("button", { name: "Align bottom right" }).click();
    expect(css()).toContain("justify-content: flex-end;");
    expect(css()).toContain("align-items: flex-end;");
    await expect
      .element(screen.getByRole("button", { name: "Align bottom right" }))
      .toHaveAttribute("aria-pressed", "true");

    await screen.getByRole("checkbox", { name: "Wrap" }).click();
    expect(css()).toContain("flex-wrap: wrap;");
    await expect.element(screen.getByRole("textbox", { name: "Row gap" })).toBeVisible();

    await screen.getByRole("radio", { name: "Vertical" }).click();
    expect(css()).toContain("flex-direction: column;");
    // The same CSS now reads as the bottom-right cell of a vertical layout.
    await expect
      .element(screen.getByRole("button", { name: "Align bottom right" }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("sets grid columns from a count", async () => {
    const { screen, css } = await setup();
    await screen.getByRole("radio", { name: "Grid" }).click();
    await userEvent.fill(screen.getByRole("textbox", { name: "Columns" }), "3");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("display: grid;");
    expect(css()).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    await expect.element(screen.getByRole("textbox", { name: "Columns" })).toHaveValue("3");
  });
});
