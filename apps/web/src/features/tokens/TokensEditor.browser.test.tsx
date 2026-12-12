import { newId } from "@virta/schema";
import { createVariable, readTokenSet, setValue } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { linkedLibrariesStore } from "../../canvas/frame/linked-libraries";
import { ThemeProvider } from "../../ui";
import { tokenFixture } from "./test-fixture";
import { VIRTUALIZE_ABOVE } from "./token-model";
import { TokensEditorView } from "./TokensEditor";

async function setup(options: { readOnly?: boolean; linked?: unknown } = {}) {
  const fixture = tokenFixture();
  if (options.linked !== undefined) {
    linkedLibrariesStore(fixture.project).set({
      components: [],
      tokens: [{ libraryId: "acme", name: "Acme UI", tokens: options.linked }],
    });
  }
  await render(
    <ThemeProvider>
      <div style={{ height: 700, display: "flex" }}>
        <TokensEditorView project={fixture.project} readOnly={options.readOnly ?? false} />
      </div>
    </ThemeProvider>,
  );
  return fixture;
}

function collection(name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
}

function variableNamed(fixture: ReturnType<typeof tokenFixture>, name: string) {
  const id = fixture.ids[name];
  const found = Object.values(readTokenSet(fixture.project).tokens.collections)
    .flatMap((collection) => Object.values(collection.variables))
    .find((variable) => variable.id === id);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

describe("TokensEditor", () => {
  it("lists the collections and shows one column per mode", async () => {
    await setup();
    await expect.element(collection("Primitives")).toBeVisible();
    await expect.element(collection("Theme")).toBeVisible();
    await collection("Theme").click();
    await expect.element(page.getByLabelText("Rename mode Light")).toBeVisible();
    await expect.element(page.getByLabelText("Rename mode Dark")).toBeVisible();
    await expect.element(page.getByLabelText("color/bg/page, Dark")).toHaveValue("#1B1A22");
  });

  it("edits a color value inline and rejects an invalid one", async () => {
    const fixture = await setup();
    await collection("Theme").click();
    const field = page.getByLabelText("color/bg/page, Light");
    await userEvent.clear(field);
    await userEvent.type(field, "#112233");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => variableNamed(fixture, "color/bg/page").values[fixture.light])
      .toBe("#112233");

    await userEvent.clear(field);
    await userEvent.type(field, "not a color");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter a valid color, such as #8C78FF.");
    expect(variableNamed(fixture, "color/bg/page").values[fixture.light]).toBe("#112233");
  });

  it("edits numbers, strings and booleans with their own inputs", async () => {
    const fixture = await setup();
    const spacing = page.getByLabelText("spacing/sm, Value");
    await userEvent.clear(spacing);
    await userEvent.type(spacing, "12");
    await userEvent.keyboard("{Enter}");
    const modeId = readTokenSet(fixture.project).tokens.collections[fixture.primitives]!
      .defaultModeId;
    await expect.poll(() => variableNamed(fixture, "spacing/sm").values[modeId]).toBe(12);

    await userEvent.clear(spacing);
    await userEvent.type(spacing, "abc");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a number.");

    const heading = page.getByLabelText("font/heading, Value");
    await userEvent.clear(heading);
    await userEvent.type(heading, "Georgia");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => variableNamed(fixture, "font/heading").values[modeId]).toBe("Georgia");

    await collection("Settings").click();
    const toggle = page.getByRole("switch", { name: "feature/animations, Default" });
    await expect.element(toggle).toBeChecked();
    await toggle.click({ force: true });
    const flagModes = readTokenSet(fixture.project).tokens.collections;
    const settings = Object.values(flagModes).find((c) => c.name === "Settings")!;
    await expect
      .poll(() => variableNamed(fixture, "feature/animations").values[settings.defaultModeId])
      .toBe(false);
  });

  it("aliases a value to another variable through the picker, and detaches it", async () => {
    const fixture = await setup();
    await collection("Theme").click();
    await page
      .getByRole("button", { name: "Alias color/bg/card (Light) to another variable" })
      .click({ force: true });
    await userEvent.type(page.getByRole("searchbox", { name: "Find a variable" }), "gray/900");
    await expect.element(page.getByRole("button", { name: /color\/gray\/900/ })).toBeVisible();
    expect(page.getByRole("button", { name: /color\/gray\/50/ }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: /color\/gray\/900/ }).click();
    await expect
      .poll(() => variableNamed(fixture, "color/bg/card").values[fixture.light])
      .toEqual({ alias: fixture.ids["color/gray/900"] });
    await expect
      .element(page.getByRole("button", { name: "color/bg/card, Light, alias" }))
      .toHaveTextContent("color/gray/900");

    await page.getByRole("button", { name: "color/bg/card, Light, alias" }).click();
    await page.getByRole("button", { name: "Detach alias (use value)" }).click();
    await expect
      .poll(() => variableNamed(fixture, "color/bg/card").values[fixture.light])
      .toBe("#1B1A22");
  });

  it("shows a localized message when an alias would form a cycle", async () => {
    const fixture = await setup();
    await collection("Theme").click();
    // brand/primary already aliases brand/500 (Primitives); aliasing brand/500 back to it is a cycle.
    await collection("Primitives").click();
    await page
      .getByRole("button", { name: "Alias color/brand/500 (Value) to another variable" })
      .click({ force: true });
    await userEvent.type(page.getByRole("searchbox", { name: "Find a variable" }), "brand/primary");
    await page.getByRole("button", { name: /color\/brand\/primary/ }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("This alias would make variables depend on each other in a loop.");
    expect(variableNamed(fixture, "color/brand/500").values).toBeDefined();
  });

  it("filters rows with the search and reports no match", async () => {
    await setup();
    await expect.element(page.getByLabelText("color/brand/500, Value")).toBeVisible();
    await userEvent.type(page.getByRole("searchbox", { name: "Search variables" }), "gray");
    await expect.element(page.getByLabelText("color/gray/50, Value")).toBeVisible();
    expect(page.getByLabelText("color/brand/500, Value").elements()).toHaveLength(0);
    await userEvent.clear(page.getByRole("searchbox", { name: "Search variables" }));
    await userEvent.type(page.getByRole("searchbox", { name: "Search variables" }), "zzz");
    await expect.element(page.getByText("No variables match your search.")).toBeVisible();
  });

  it("collapses and expands a group", async () => {
    await setup();
    const group = page.getByRole("button", { name: "Toggle group color/brand" });
    await expect.element(group).toHaveAttribute("aria-expanded", "true");
    await group.click();
    await expect.element(group).toHaveAttribute("aria-expanded", "false");
    expect(page.getByLabelText("color/brand/500, Value").elements()).toHaveLength(0);
    await expect.element(page.getByLabelText("color/gray/50, Value")).toBeVisible();
    await group.click();
    await expect.element(page.getByLabelText("color/brand/500, Value")).toBeVisible();
  });

  it("creates a variable, a collection and duplicates a collection", async () => {
    const fixture = await setup();
    await page.getByRole("button", { name: "Create variable" }).click();
    await page.getByRole("menuitem", { name: "Number" }).click();
    await expect
      .poll(() =>
        Object.values(
          readTokenSet(fixture.project).tokens.collections[fixture.primitives]!.variables,
        ).map((variable) => variable.name),
      )
      .toContain("spacing/new-variable");

    await page.getByRole("button", { name: "New collection" }).click();
    await userEvent.type(page.getByLabelText("Name of the new collection"), "Brand");
    await userEvent.keyboard("{Enter}");
    await expect.element(collection("Brand")).toBeVisible();

    await page.getByRole("button", { name: "Actions for Theme" }).click({ force: true });
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect.element(collection("Theme copy")).toBeVisible();
    const names = Object.values(readTokenSet(fixture.project).tokens.collections).map(
      (c) => c.name,
    );
    expect(names).toContain("Theme copy");
  });

  it("edits scopes and the description of a variable", async () => {
    const fixture = await setup();
    await page.getByRole("button", { name: "Properties of spacing/sm" }).click();
    await page.getByRole("checkbox", { name: "Spacing" }).click();
    await expect.poll(() => variableNamed(fixture, "spacing/sm").scopes).toEqual(["spacing"]);
    const description = page.getByLabelText("Description");
    await userEvent.type(description, "Small gap");
    await userEvent.tab();
    await expect.poll(() => variableNamed(fixture, "spacing/sm").description).toBe("Small gap");
  });

  it("asks before deleting a variable that others reference, then detaches them", async () => {
    const fixture = await setup();
    await page.getByRole("button", { name: "Properties of color/brand/500" }).click();
    await page.getByRole("button", { name: "Delete variable" }).click();
    await expect.element(page.getByRole("dialog", { name: "Delete anyway?" })).toBeVisible();
    await expect.element(page.getByText(/used by 1 other item/)).toBeVisible();
    await page.getByRole("button", { name: "Delete and detach" }).click();
    await expect
      .poll(() =>
        Object.values(
          readTokenSet(fixture.project).tokens.collections[fixture.primitives]!.variables,
        ).some((variable) => variable.name === "color/brand/500"),
      )
      .toBe(false);
    const accent = variableNamed(fixture, "color/brand/primary");
    expect(accent.values[fixture.light]).toBe("#8C78FF");
  });

  it("renames a variable and surfaces a name clash", async () => {
    const fixture = await setup();
    const name = page.getByLabelText("Name of color/gray/50");
    await userEvent.clear(name);
    await userEvent.type(name, "900");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alert")).toHaveTextContent("That name is already used.");
    await userEvent.clear(name);
    await userEvent.type(name, "100");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => variableNamed(fixture, "color/gray/50").name).toBe("color/gray/100");
  });

  it("shows the table read-only to viewers", async () => {
    await setup({ readOnly: true });
    await expect.element(page.getByText("Read only")).toBeVisible();
    await collection("Theme").click();
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
    expect(page.getByRole("switch").elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Create variable" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "New collection" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Add mode" }).elements()).toHaveLength(0);
    await expect.element(page.getByLabelText("color/bg/page, Dark")).toHaveTextContent("#1B1A22");
  });

  it("renders only the rows in view above the virtualization threshold", async () => {
    const fixture = tokenFixture();
    for (let n = 0; n < VIRTUALIZE_ABOVE + 150; n += 1) {
      const created = createVariable(
        fixture.project,
        fixture.primitives,
        { name: `bulk/item-${String(n).padStart(4, "0")}`, type: "number" },
        "system",
      );
      setValue(
        fixture.project,
        fixture.primitives,
        created.id,
        readTokenSet(fixture.project).tokens.collections[fixture.primitives]!.defaultModeId,
        n,
        "system",
      );
    }
    await render(
      <ThemeProvider>
        <div style={{ height: 600, display: "flex" }}>
          <TokensEditorView project={fixture.project} readOnly={false} />
        </div>
      </ThemeProvider>,
    );
    await expect.element(page.getByLabelText("bulk/item-0000, Value")).toBeVisible();
    const mounted = document.querySelectorAll("tbody tr").length;
    expect(mounted).toBeLessThan(80);
    const grid = document.querySelector(".tk-grid")!;
    grid.scrollTop = grid.scrollHeight;
    await expect.element(page.getByLabelText("bulk/item-0349, Value")).toBeVisible();
    expect(page.getByLabelText("bulk/item-0000, Value").elements()).toHaveLength(0);
  });

  it("shows linked library tokens read-only and offers them as alias targets", async () => {
    const mode = newId<"ModeId">();
    const primary = newId<"VarId">();
    const hidden = newId<"VarId">();
    const acme = newId<"CollectionId">();
    const fixture = await setup({
      linked: {
        collections: {
          [acme]: {
            id: acme,
            name: "Acme",
            modes: [{ id: mode, name: "Default" }],
            defaultModeId: mode,
            variables: {
              [primary]: {
                id: primary,
                name: "acme/primary",
                type: "color",
                values: { [mode]: "#2A5BD7" },
              },
              [hidden]: {
                id: hidden,
                name: "acme/internal",
                type: "color",
                values: { [mode]: "#123456" },
                hiddenFromPublishing: true,
              },
            },
          },
        },
        textStyles: {},
        effectStyles: {},
        gridStyles: {},
      },
    });
    await expect.element(page.getByRole("list", { name: "From libraries" })).toBeVisible();
    await collection("Acme").click();
    await expect.element(page.getByText("Read-only · Acme UI")).toBeVisible();
    await expect.element(page.getByLabelText("acme/primary, Default")).toHaveTextContent("#2A5BD7");
    expect(page.getByText("acme/internal").elements()).toHaveLength(0);
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Create variable" }).elements()).toHaveLength(0);

    await collection("Theme").click();
    await page
      .getByRole("button", { name: "Alias color/bg/card (Light) to another variable" })
      .click({ force: true });
    await userEvent.type(page.getByRole("searchbox", { name: "Find a variable" }), "acme");
    expect(page.getByRole("button", { name: /acme\/internal/ }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: /acme\/primary/ }).click();
    await expect
      .poll(() => variableNamed(fixture, "color/bg/card").values[fixture.light])
      .toEqual({ alias: primary });
    await expect
      .element(page.getByRole("button", { name: "color/bg/card, Light, alias" }))
      .toHaveTextContent("acme/primary");
  });
});
