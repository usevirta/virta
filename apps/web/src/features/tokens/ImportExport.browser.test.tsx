import { deleteCollection, readTokenSet } from "@virta/tokens";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import figmaFixture from "../../../../../packages/tokens/src/figma/fixtures/variables-local.json?raw";
import { setLocale } from "../../i18n";
import { ThemeProvider } from "../../ui";
import { tokenFixture } from "./test-fixture";
import { TokensEditorView } from "./TokensEditor";

async function setup(options: { readOnly?: boolean; empty?: boolean } = {}) {
  const fixture = tokenFixture();
  if (options.empty) {
    for (const id of Object.keys(readTokenSet(fixture.project).tokens.collections)) {
      deleteCollection(fixture.project, id as never, "system", { force: true });
    }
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

async function openImport(item: string) {
  await page.getByRole("button", { name: "Import / export" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

function upload(name: string, content: string, label = "JSON file") {
  return userEvent.upload(
    page.getByLabelText(label),
    new File([content], name, { type: "application/json" }),
  );
}

function names(fixture: ReturnType<typeof tokenFixture>) {
  return Object.values(readTokenSet(fixture.project).tokens.collections).map((c) => c.name);
}

function themeValue(fixture: ReturnType<typeof tokenFixture>, name: string) {
  const theme = readTokenSet(fixture.project).tokens.collections[fixture.theme]!;
  const variable = Object.values(theme.variables).find((v) => v.name === name)!;
  return variable.values[fixture.light];
}

const plain = JSON.stringify({
  color: {
    $type: "color",
    bg: { page: { $value: "#112233" } },
    fresh: { $value: "#abcdef" },
  },
});

afterEach(async () => {
  await setLocale("en");
  vi.restoreAllMocks();
});

describe("DTCG import", () => {
  it("shows a localized error for invalid JSON", async () => {
    const fixture = await setup();
    await openImport("Import DTCG JSON…");
    await upload("broken.json", "{ not json");
    await expect.element(page.getByRole("alert")).toHaveTextContent("This file is not valid JSON.");
    await expect.element(page.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
    expect(names(fixture)).toEqual(["Primitives", "Theme", "Settings"]);
  });

  it("localizes the invalid JSON error in Italian", async () => {
    await setLocale("it");
    await setup();
    await page.getByRole("button", { name: "Importa / esporta" }).click();
    await page.getByRole("menuitem", { name: "Importa JSON DTCG…" }).click();
    await upload("broken.json", "{ not json", "File JSON");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Questo file non è un JSON valido.");
  });

  it("previews the changes, then skips or overwrites a conflict", async () => {
    const fixture = await setup();
    await openImport("Import DTCG JSON…");
    await upload("tokens.json", plain);
    await page.getByLabelText("Import into").selectOptions("Theme");
    await expect.element(page.getByText("1 new")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByRole("cell", { name: "color/fresh" })).toBeVisible();

    await page.getByRole("radio", { name: "Overwrite" }).click();
    await expect.element(page.getByText("1 changed")).toBeVisible();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect.poll(() => themeValue(fixture, "color/bg/page")).toBe("#112233");
    expect(themeValue(fixture, "color/fresh")).toBe("#abcdef");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the existing value with the skip policy", async () => {
    const fixture = await setup();
    const before = themeValue(fixture, "color/bg/page");
    await openImport("Import DTCG JSON…");
    await upload("tokens.json", plain);
    await page.getByLabelText("Import into").selectOptions("Theme");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect.poll(() => themeValue(fixture, "color/fresh")).toBe("#abcdef");
    expect(themeValue(fixture, "color/bg/page")).toBe(before);
  });

  it("imports into a new collection", async () => {
    const fixture = await setup();
    await openImport("Import DTCG JSON…");
    await upload("brand.json", plain);
    await expect.element(page.getByLabelText("Collection name")).toHaveValue("brand");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect.poll(() => names(fixture)).toContain("brand");
  });
});

describe("Figma import", () => {
  it("previews two collections with modes and aliases, then applies", async () => {
    const fixture = await setup({ empty: true });
    await openImport("Import from Figma…");
    await upload("variables-local.json", figmaFixture);
    await expect.element(page.getByText("Collections 2 · Modes 3 · Variables 6")).toBeVisible();
    await expect.element(page.getByRole("cell", { name: "color/bg" })).toBeVisible();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect.poll(() => names(fixture)).toEqual(["Primitives", "Theme"]);
    const tokens = readTokenSet(fixture.project).tokens;
    const theme = Object.values(tokens.collections).find((c) => c.name === "Theme")!;
    expect(theme.modes.map((m) => m.name)).toEqual(["Light", "Dark"]);
    const values = Object.values(theme.variables).flatMap((v) => Object.values(v.values));
    expect(values.some((value) => typeof value === "object" && "alias" in value)).toBe(true);
  });

  it("warns about unknown scopes", async () => {
    await setup();
    await openImport("Import from Figma…");
    await upload("variables-local.json", figmaFixture);
    await expect.element(page.getByText("Unknown scope ignored.").first()).toBeVisible();
    await expect.element(page.getByText(/MADE_UP_SCOPE/)).toBeVisible();
  });

  it("reserves a tab for fetching from a Figma URL", async () => {
    await setup();
    await openImport("Import from Figma…");
    await expect.element(page.getByRole("tab", { name: "Figma URL" })).toBeDisabled();
  });
});

describe("export and read-only", () => {
  it("downloads the token set as DTCG JSON", async () => {
    await setup();
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:test";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await page.getByRole("button", { name: "Import / export" }).click();
    await page.getByRole("menuitem", { name: "Export DTCG JSON" }).click();
    expect(blobs).toHaveLength(1);
    const document = JSON.parse(await blobs[0]!.text()) as Record<string, unknown>;
    expect(Object.keys(document)).toContain("Theme");
  });

  it("offers only export to viewers", async () => {
    await setup({ readOnly: true });
    await page.getByRole("button", { name: "Export" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Export DTCG JSON" })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Import DTCG JSON…" }))
      .not.toBeInTheDocument();
  });
});
