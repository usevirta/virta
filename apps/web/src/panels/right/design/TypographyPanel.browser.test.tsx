import {
  createCollection,
  createTextStyle,
  createVariable,
  setScopes,
  setValue,
} from "@virta/tokens";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";
import type { ProjectDocAccessor } from "@virta/schema";

const HTML = '<main data-vid="mc8r3t2n"><p class="lead" data-vid="pl4r8s2x">Hi</p></main>';
const RECT = { x: 0, y: 0, width: 200, height: 24 };
const LEAD: ElementInfo = {
  vid: "pl4r8s2x",
  tag: "p",
  attributes: [{ name: "class", value: "lead" }],
  text: "Hi",
  textOnly: true,
  styles: {
    "font-family": "Inter, sans-serif",
    "font-size": "16px",
    "font-weight": "400",
    "line-height": "24px",
    "letter-spacing": "normal",
    color: "rgb(17, 17, 17)",
    "text-align": "start",
    "text-transform": "none",
    "text-decoration-line": "none",
  },
  rect: RECT,
  parent: { tag: "main", display: "block", flexDirection: "row" },
};

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function seedTokens(project: ProjectDocAccessor) {
  const { collectionId, modeId } = createCollection(
    project,
    { name: "Type", modeName: "Value" },
    "user",
  );
  const body = createVariable(project, collectionId, { name: "font/body", type: "string" }, "user");
  setValue(project, collectionId, body.id, modeId, "Inter, sans-serif", "user");
  setScopes(project, collectionId, body.id, ["font-family"], "user");
  const bold = createVariable(
    project,
    collectionId,
    { name: "weight/bold", type: "number" },
    "user",
  );
  setValue(project, collectionId, bold.id, modeId, 700, "user");
  setScopes(project, collectionId, bold.id, ["font-weight"], "user");
  const ink = createVariable(project, collectionId, { name: "color/ink", type: "color" }, "user");
  setValue(project, collectionId, ink.id, modeId, "#111111", "user");
}

async function setup() {
  const tab = await renderDesignTab({ [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) });
  cleanup = () => tab.locks.stop();
  seedTokens(tab.project);
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  tab.modes.selectElement(FRAME, { vid: "pl4r8s2x", tag: "p", rect: RECT });
  tab.modes.setInspected(FRAME, { vid: "pl4r8s2x", info: LEAD });
  await expect.element(tab.screen.getByTestId("design-typography")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const css = () => tab.source().getText("managedCss").toJSON();
  const field = (name: string) => tab.screen.getByRole("textbox", { name, exact: true });
  const commit = async (name: string, value: string) => {
    await userEvent.fill(field(name), value);
    await userEvent.keyboard("{Enter}");
  };
  return { ...tab, css, field, commit };
}

describe("TypographyPanel", () => {
  it("shows the rendered values", async () => {
    const { field, screen } = await setup();
    await expect.element(field("Font family")).toHaveValue("Inter, sans-serif");
    await expect.element(field("Font size")).toHaveValue("16");
    await expect.element(screen.getByRole("combobox", { name: "Font weight" })).toHaveValue("400");
    await expect.element(field("Line height")).toHaveValue("24px");
    await expect.element(field("Letter spacing")).toHaveValue("0");
    await expect.element(field("Color")).toHaveValue("#111111");
    await expect
      .element(screen.getByRole("radio", { name: "Align text left" }))
      .toHaveAttribute("aria-checked", "true");
  });

  it("writes the font family typed or bound to a variable", async () => {
    const { screen, css, commit, field } = await setup();
    await commit("Font family", '"Inter Tight", system-ui');
    expect(css()).toContain('font-family: "Inter Tight", system-ui;');
    await screen.getByRole("button", { name: "Bind font family to a variable" }).click();
    // Only families are offered.
    await expect
      .element(page.getByRole("button", { name: /weight\/bold/ }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: /font\/body/ }).click();
    expect(css()).toContain("font-family: var(--font-body);");
    await expect.element(field("Font family")).toHaveValue("font/body");
  });

  it("applies a text style as its class and removes it", async () => {
    const { screen, project, source } = await setup();
    createTextStyle(
      project,
      {
        name: "Heading",
        fontFamily: "Georgia, serif",
        fontWeight: 600,
        fontSize: 32,
        lineHeight: 40,
        letterSpacing: 0,
      },
      "user",
    );
    const select = screen.getByRole("combobox", { name: "Text style" });
    await expect.element(select).toHaveValue("");
    await userEvent.selectOptions(select, "Heading · 32/40");
    const html = () => source().getText("html").toJSON();
    expect(html()).toContain('class="lead ts-heading"');
    await expect.element(select).toHaveValue("ts-heading");
    await userEvent.selectOptions(select, "Text style…");
    expect(html()).toContain('class="lead"');
  });

  it("shows and removes the class of a deleted text style", async () => {
    const { screen, source } = await setup();
    const html = source().getText("html");
    const at = html.toJSON().indexOf('class="lead"') + 'class="lead'.length;
    html.insert(at, " ts-gone");
    const select = screen.getByRole("combobox", { name: "Text style" });
    await expect.element(select).toHaveValue("ts-gone");
    await userEvent.selectOptions(select, "Text style…");
    expect(html.toJSON()).toContain('class="lead"');
  });

  it("binds an unscoped number in pixels to font size and letter spacing, as is to line height", async () => {
    const { screen, css, project } = await setup();
    const { collectionId, modeId } = createCollection(
      project,
      { name: "Scale", modeName: "Value" },
      "user",
    );
    const scale = createVariable(
      project,
      collectionId,
      { name: "scale/2", type: "number" },
      "user",
    );
    setValue(project, collectionId, scale.id, modeId, 18, "user");
    const bind = async (field: string) => {
      await screen.getByRole("button", { name: `Bind ${field} to a variable` }).click();
      await page.getByRole("button", { name: /scale\/2/ }).click();
    };
    await bind("Font size");
    expect(css()).toContain("font-size: calc(var(--scale-2) * 1px);");
    await bind("Letter spacing");
    expect(css()).toContain("letter-spacing: calc(var(--scale-2) * 1px);");
    // A unitless line height is a multiplier of the font size: valid as it is.
    await bind("Line height");
    expect(css()).toContain("line-height: var(--scale-2);");
  });

  it("writes the font size as pixels", async () => {
    const { css, commit } = await setup();
    await commit("Font size", "20");
    expect(css()).toContain("font-size: 20px;");
    await commit("Font size", "1.25rem");
    expect(css()).toContain("font-size: 1.25rem;");
  });

  it("writes the font weight picked or bound to a variable", async () => {
    const { screen, css, field } = await setup();
    await screen.getByRole("combobox", { name: "Font weight" }).selectOptions("600");
    expect(css()).toContain("font-weight: 600;");
    await screen.getByRole("button", { name: "Bind font weight to a variable" }).click();
    await page.getByRole("button", { name: /weight\/bold/ }).click();
    expect(css()).toContain("font-weight: var(--weight-bold);");
    // A bound weight is shown by name, still editable as text.
    await expect.element(field("Font weight")).toHaveValue("weight/bold");
  });

  it("writes the line height unitless or in pixels", async () => {
    const { css, commit } = await setup();
    await commit("Line height", "1.5");
    expect(css()).toContain("line-height: 1.5;");
    await commit("Line height", "28px");
    expect(css()).toContain("line-height: 28px;");
  });

  it("writes the letter spacing as pixels", async () => {
    const { css, commit } = await setup();
    await commit("Letter spacing", "0.5");
    expect(css()).toContain("letter-spacing: 0.5px;");
    await commit("Letter spacing", "0.02em");
    expect(css()).toContain("letter-spacing: 0.02em;");
  });

  it("writes the color typed or bound to a variable", async () => {
    const { screen, css, commit, field } = await setup();
    await commit("Color", "#333");
    expect(css()).toContain("color: #333;");
    await screen.getByRole("button", { name: "Bind text color to a variable" }).click();
    await page.getByRole("button", { name: /color\/ink/ }).click();
    expect(css()).toContain("color: var(--color-ink);");
    await expect.element(field("Color")).toHaveValue("color/ink");
  });

  it("writes the alignment, transform and decoration", async () => {
    const { screen, css } = await setup();
    await screen.getByRole("radio", { name: "Center text" }).click();
    expect(css()).toContain("text-align: center;");
    await screen.getByRole("radio", { name: "Justify text" }).click();
    expect(css()).toContain("text-align: justify;");
    await screen.getByRole("combobox", { name: "Text transform" }).selectOptions("uppercase");
    expect(css()).toContain("text-transform: uppercase;");
    await screen.getByRole("combobox", { name: "Text decoration" }).selectOptions("underline");
    expect(css()).toContain("text-decoration-line: underline;");
  });

  it("keeps !important when a value is edited", async () => {
    const { css, commit, field, source } = await setup();
    source()
      .getText("managedCss")
      .insert(
        0,
        "@media (max-width: 390px) {\n  .virta-pl4r8s2x {\n    font-size: 14px !important;\n  }\n}\n",
      );
    await expect.element(field("Font size")).toHaveValue("14");
    await commit("Font size", "18");
    expect(css()).toContain("font-size: 18px !important;");
  });
});
