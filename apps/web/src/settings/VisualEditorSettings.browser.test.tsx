import { ImportId } from "@virta/schema";
import { readVisualEditorSettings } from "@virta/schema/ops";
import { emptyProject } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider, ToastProvider } from "../ui";
import { VisualEditorSettings } from "./VisualEditorSettings";

async function setup({ tailwind = false, readOnly = false } = {}) {
  const project = emptyProject();
  if (tailwind) {
    project.imports.set(
      ImportId.parse("imp000000002"),
      { kind: "tailwind", version: "4.1.0", css: '@import "tailwindcss";' },
      "system",
    );
  }
  await render(
    <ThemeProvider>
      <ToastProvider>
        <VisualEditorSettings project={project} readOnly={readOnly} />
      </ToastProvider>
    </ThemeProvider>,
  );
  return project;
}

const toggle = () => page.getByRole("switch", { name: "Write Tailwind classes" });
const output = () => page.getByTestId("visual-editor-output");

describe("VisualEditorSettings", () => {
  it("hides the switch until the project imports Tailwind", async () => {
    await setup();
    await expect.element(page.getByText(/Tailwind is off for this project/)).toBeVisible();
    await expect.element(toggle()).not.toBeInTheDocument();
    await expect.poll(() => output().element().textContent).toContain("virta-p4yb7n2c");
  });

  it("turns Tailwind classes on and off once Tailwind is imported", async () => {
    const project = await setup({ tailwind: true });
    await expect.element(toggle()).not.toBeChecked();
    await toggle().click({ force: true });
    expect(readVisualEditorSettings(project).writesTailwind).toBe(true);
    await expect
      .poll(() => output().element().textContent)
      .toContain("px-7 h-13 rounded-md bg-brand");
    await expect
      .element(page.getByText("The visual editor now writes Tailwind classes"))
      .toBeVisible();
    await toggle().click({ force: true });
    expect(readVisualEditorSettings(project).writeTailwind).toBe(false);
  });

  it("is read-only for viewers", async () => {
    await setup({ tailwind: true, readOnly: true });
    await expect.element(toggle()).toBeDisabled();
  });
});
