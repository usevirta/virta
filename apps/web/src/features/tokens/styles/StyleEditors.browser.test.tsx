import {
  createEffectStyle,
  createGridStyle,
  createTextStyle,
  readTokenSet,
  setScopes,
} from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider } from "../../../ui";
import { tokenFixture } from "../test-fixture";
import { TokensEditorView } from "../TokensEditor";
import type { Effect } from "@virta/schema";

const SHADOW: Extract<Effect, { x: number }> = {
  type: "drop-shadow",
  x: 0,
  y: 4,
  blur: 12,
  spread: 0,
  color: "#00000040",
};
const BLUR: Effect = { type: "layer-blur", radius: 8 };

async function setup(options: { readOnly?: boolean; tab?: string } = {}) {
  const fixture = tokenFixture();
  const heading = createTextStyle(
    fixture.project,
    {
      name: "Heading",
      fontFamily: "Georgia, serif",
      fontWeight: 600,
      fontSize: 32,
      lineHeight: 40,
      letterSpacing: 0,
    },
    "system",
  );
  const card = createEffectStyle(
    fixture.project,
    { name: "Card", effects: [SHADOW, BLUR, { ...SHADOW, y: 8 }] },
    "system",
  );
  const columns = createGridStyle(
    fixture.project,
    { name: "Desktop", columns: 12, gutter: 16, margin: 24 },
    "system",
  );
  await render(
    <ThemeProvider>
      <div style={{ height: 700, display: "flex" }}>
        <TokensEditorView project={fixture.project} readOnly={options.readOnly ?? false} />
      </div>
    </ThemeProvider>,
  );
  await page.getByRole("radio", { name: options.tab ?? "Text styles" }).click();
  return { ...fixture, heading, card, columns };
}

const tokens = (fixture: { project: Parameters<typeof readTokenSet>[0] }) =>
  readTokenSet(fixture.project).tokens;

describe("TextStyleEditor", () => {
  it("binds the font size to a variable and writes { var: id }", async () => {
    const fixture = await setup();
    await page.getByRole("button", { name: "Bind Font size, Heading to a variable" }).click();
    await page.getByRole("button", { name: /^spacing\/md/ }).click();
    await expect
      .poll(() => tokens(fixture).textStyles[fixture.heading.id]?.fontSize)
      .toEqual({ var: fixture.ids["spacing/md"] });
    await expect
      .element(page.getByRole("button", { name: "Font size, Heading, variable spacing/md" }))
      .toBeVisible();
  });

  it("filters the picker by variable type and scope", async () => {
    const fixture = await setup();
    const theme = Object.values(tokens(fixture).collections).find((c) => c.name === "Primitives")!;
    setScopes(fixture.project, theme.id, fixture.ids["spacing/sm"]!, ["radius"], "system");
    await page.getByRole("button", { name: "Bind Font size, Heading to a variable" }).click();
    await expect.element(page.getByRole("button", { name: /^spacing\/md/ })).toBeVisible();
    expect(page.getByRole("button", { name: /^spacing\/sm/ }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: /^color\/brand\/500/ }).elements()).toHaveLength(0);
  });

  it("detaches a bound field into its resolved value", async () => {
    const fixture = await setup();
    await page.getByRole("button", { name: "Bind Font size, Heading to a variable" }).click();
    await page.getByRole("button", { name: /^spacing\/md/ }).click();
    await page.getByRole("button", { name: "Font size, Heading, variable spacing/md" }).click();
    await page.getByRole("button", { name: "Detach variable (use value)" }).click();
    await expect.poll(() => tokens(fixture).textStyles[fixture.heading.id]?.fontSize).toBe(16);
  });

  it("edits a literal, rejects an invalid one, and creates and deletes styles", async () => {
    const fixture = await setup();
    const size = page.getByLabelText("Font size, Heading");
    await userEvent.clear(size);
    await userEvent.type(size, "28");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => tokens(fixture).textStyles[fixture.heading.id]?.fontSize).toBe(28);

    await userEvent.clear(size);
    await userEvent.type(size, "big");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a number.");

    await page.getByRole("button", { name: "New text style" }).click();
    await expect.poll(() => Object.keys(tokens(fixture).textStyles)).toHaveLength(2);
    await page.getByRole("button", { name: "Delete Heading" }).click();
    await expect.poll(() => Object.keys(tokens(fixture).textStyles)).toHaveLength(1);
  });

  it("is read only for viewers and ignores writes", async () => {
    await setup({ readOnly: true });
    expect(page.getByRole("button", { name: "New text style" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Delete Heading" }).elements()).toHaveLength(0);
    await expect.element(page.getByLabelText("Font size, Heading")).toHaveAttribute("readonly");
  });
});

describe("EffectStyleEditor", () => {
  it("adds, removes and reorders effects", async () => {
    const fixture = await setup({ tab: "Effect styles" });
    const types = () => tokens(fixture).effectStyles[fixture.card.id]?.effects.map((e) => e.type);
    expect(types()).toEqual(["drop-shadow", "layer-blur", "drop-shadow"]);

    await page.getByRole("button", { name: "Move down, effect 1 of Card" }).click();
    await expect.poll(types).toEqual(["layer-blur", "drop-shadow", "drop-shadow"]);
    await page.getByRole("button", { name: "Move up, effect 3 of Card" }).click();
    await expect
      .poll(() => tokens(fixture).effectStyles[fixture.card.id]?.effects.map((e) => e.type))
      .toEqual(["layer-blur", "drop-shadow", "drop-shadow"]);

    await page.getByRole("button", { name: "Add an effect to Card" }).click();
    await page.getByRole("menuitem", { name: "Inner shadow" }).click();
    await expect.poll(types).toEqual(["layer-blur", "drop-shadow", "drop-shadow", "inner-shadow"]);

    await page.getByRole("button", { name: "Remove, effect 1 of Card" }).click();
    await expect.poll(types).toEqual(["drop-shadow", "drop-shadow", "inner-shadow"]);
  });

  it("keeps the order of effects by moving the first to the last place", async () => {
    const fixture = await setup({ tab: "Effect styles" });
    await page.getByRole("button", { name: "Move down, effect 1 of Card" }).click();
    await page.getByRole("button", { name: "Move down, effect 2 of Card" }).click();
    await expect
      .poll(() => tokens(fixture).effectStyles[fixture.card.id]?.effects.map((e) => e.type))
      .toEqual(["layer-blur", "drop-shadow", "drop-shadow"]);
    const y = tokens(fixture).effectStyles[fixture.card.id]?.effects.map((e) =>
      "y" in e ? e.y : null,
    );
    expect(y).toEqual([null, 8, 4]);
  });

  it("binds a shadow color to a color variable", async () => {
    const fixture = await setup({ tab: "Effect styles" });
    await page.getByRole("button", { name: "Bind Color, effect 1 of Card to a variable" }).click();
    await page.getByRole("button", { name: /^color\/text\/primary/ }).click();
    await expect
      .poll(() => {
        const first = tokens(fixture).effectStyles[fixture.card.id]?.effects[0];
        return first && "color" in first ? first.color : undefined;
      })
      .toEqual({ var: fixture.ids["color/text/primary"] });
  });
});

describe("GridStyleEditor", () => {
  it("edits columns, binds the gutter and creates and deletes styles", async () => {
    const fixture = await setup({ tab: "Grid styles" });
    const columns = page.getByLabelText("Columns, Desktop");
    await userEvent.clear(columns);
    await userEvent.type(columns, "8");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => tokens(fixture).gridStyles[fixture.columns.id]?.columns).toBe(8);

    const max = page.getByLabelText("Max width, Desktop");
    await userEvent.type(max, "1200");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => tokens(fixture).gridStyles[fixture.columns.id]?.maxWidth).toBe(1200);

    await page.getByRole("button", { name: "Bind Gutter, Desktop to a variable" }).click();
    await page.getByRole("button", { name: /^spacing\/sm/ }).click();
    await expect
      .poll(() => tokens(fixture).gridStyles[fixture.columns.id]?.gutter)
      .toEqual({ var: fixture.ids["spacing/sm"] });

    await page.getByRole("button", { name: "New grid style" }).click();
    await expect.poll(() => Object.keys(tokens(fixture).gridStyles)).toHaveLength(2);
    await page.getByRole("button", { name: "Delete Desktop" }).click();
    await expect.poll(() => Object.keys(tokens(fixture).gridStyles)).toHaveLength(1);
  });
});
