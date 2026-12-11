import { ImportId } from "@virta/schema";
import { setWriteTailwind } from "@virta/schema/ops";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";

const HTML =
  '<main data-vid="mc8r3t2n"><p class="lead [@media(max-width:390px)]:p-2" data-vid="pa1b2c3d">One</p></main>';
const RECT = { x: 0, y: 0, width: 200, height: 40 };
const PARAGRAPH: ElementInfo = {
  vid: "pa1b2c3d",
  tag: "p",
  attributes: [{ name: "class", value: "lead [@media(max-width:390px)]:p-2" }],
  text: "One",
  textOnly: true,
  styles: {},
  rect: RECT,
  parent: { tag: "main", display: "block", flexDirection: "row" },
};

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup(tailwind: boolean) {
  const tab = await renderDesignTab({ [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) });
  cleanup = () => tab.locks.stop();
  setWriteTailwind(tab.project, true);
  if (tailwind) {
    tab.project.imports.set(
      ImportId.parse("imp000000002"),
      { kind: "tailwind", version: "4.1.0", css: '@import "tailwindcss";' },
      "system",
    );
  }
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  tab.modes.selectElement(FRAME, { vid: "pa1b2c3d", tag: "p", rect: RECT });
  tab.modes.setInspected(FRAME, { vid: "pa1b2c3d", info: PARAGRAPH });
  await expect.element(tab.screen.getByTestId("design-spacing")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const html = () => tab.source().getText("html").toJSON();
  const css = () => tab.source().getText("managedCss").toJSON();
  return { ...tab, html, css };
}

describe("Tailwind mode", () => {
  it("reads utilities of the breakpoint and writes classes instead of managed CSS", async () => {
    const { screen, html, css } = await setup(true);
    const top = screen.getByRole("textbox", { name: "Padding top" });
    // The frame shows the mobile breakpoint: `[@media(max-width:390px)]:p-2` is its padding.
    await expect.element(top).toHaveValue("8");
    await userEvent.fill(top, "24");
    await userEvent.keyboard("{Enter}");
    // The panel writes the four sides when one changes; they replace the shorthand.
    const mobile = "[@media(max-width:390px)]";
    expect(html()).toContain(
      `class="lead ${mobile}:pt-6 ${mobile}:pr-2 ${mobile}:pb-2 ${mobile}:pl-2"`,
    );
    expect(css()).toBe("");
  });

  it("writes managed CSS while the project has no Tailwind import", async () => {
    const { screen, html, css } = await setup(false);
    const top = screen.getByRole("textbox", { name: "Padding top" });
    await userEvent.fill(top, "24");
    await userEvent.keyboard("{Enter}");
    expect(css()).toContain("padding-top: 24px;");
    expect(html()).toContain("virta-pa1b2c3d");
  });
});
