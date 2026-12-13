import { renderTemplate } from "@virta/render/template";
import { projectDoc } from "@virta/schema";
import { readPageDatasets, savePageDatasets } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { describe, expect, inject, it, vi } from "vitest";
import * as Y from "yjs";
import {
  FRAME,
  inlineRuntimeDocument,
  PAGE,
  renderFrame,
  SOURCE,
} from "../../canvas/frame/frame-test-utils";
import { ToastProvider } from "../../ui";
import { LeftPanelContext } from "../left/left-context";
import { FrameTemplateData, PageDatasets } from "./PageDatasets";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { LeftPanelValue } from "../left/left-context";
import type { ProjectDocAccessor } from "@virta/schema";
import type { ReactNode } from "react";

const runtime = vi.hoisted(() => ({ code: "" }));

// The real runtime, inlined; placeholders are resolved as `composeFrameDocument` does.
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = {
    compose: (input) =>
      inlineRuntimeDocument(runtime.code, {
        ...input,
        source: {
          ...input.source,
          html: input.dataset
            ? renderTemplate(input.source.html, input.dataset)
            : input.source.html,
        },
      }),
  };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");

const TEMPLATE = '<p data-vid="aaaaaaaa">Hi {{name}}, total {{total}}</p>';

function leftPanel(project: ProjectDocAccessor, readOnly = false): LeftPanelValue {
  return {
    project,
    boards: [],
    boardId: BOARD,
    onBoardChange: () => undefined,
    selection: {
      getSnapshot: () => [FRAME],
      subscribe: () => () => undefined,
      set: () => {},
      has: (id: string) => id === FRAME,
    },
    readOnly,
    pageOps: { projectId: "project-1", role: "editor", project, api: {} },
  } as unknown as LeftPanelValue;
}

async function renderWith(
  extra: (project: ProjectDocAccessor) => ReactNode,
  datasets: Record<string, Record<string, unknown>> = {},
  showFrame = true,
) {
  const rendered = await renderFrame({}, (project, nodes) => {
    savePageDatasets(project, PAGE, { set: datasets });
    return (
      <ToastProvider>
        <LeftPanelContext value={leftPanel(project)}>
          <div style={{ width: 820 }}>{extra(project)}</div>
          {showFrame ? nodes : null}
        </LeftPanelContext>
      </ToastProvider>
    );
  });
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({ html: TEMPLATE });
  return rendered;
}

describe("template data of a frame", () => {
  it("switching the frame's dataset changes its rendered text", async () => {
    const { project, node, iframe, screen } = await renderWith((project) => (
      <FrameTemplateData project={project} boardId={BOARD} frameId={FRAME} />
    ));
    savePageDatasets(project, PAGE, {
      set: { Paid: { name: "Ada", total: "12 €" }, Refunded: { name: "<Bea>" } },
    });
    // Without a choice the frame shows the page's first dataset.
    await expect
      .poll(() => iframe()?.srcdoc ?? "", { timeout: 5000 })
      .toContain("Hi Ada, total 12 €");

    const select = screen.getByRole("combobox", { name: "Dataset" });
    await expect.element(select).toHaveValue("Paid");
    await select.selectOptions("Refunded");
    expect(node.get("dataset")).toBe("Refunded");
    // Values are escaped; a missing key renders empty.
    await expect
      .poll(() => iframe()?.srcdoc ?? "", { timeout: 5000 })
      .toContain("Hi &lt;Bea&gt;, total </p>");
  });

  it("warns when the dataset makes the page hit a template limit", async () => {
    const { screen, write } = await renderWith(
      (project) => <FrameTemplateData project={project} boardId={BOARD} frameId={FRAME} />,
      { Many: { a: Array.from({ length: 100 }, () => 1) } },
      false,
    );
    await expect.element(screen.getByText("Template data")).toBeVisible();
    await expect.element(screen.getByText(/too large to render/)).not.toBeInTheDocument();
    write({ html: `${"{{#a}}".repeat(4)}x${"{{/a}}".repeat(4)}` });
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "This dataset makes the page too large to render, so the frame shows the placeholders unfilled.",
      );
  });

  it("is hidden for pages without placeholders or datasets", async () => {
    const { write, screen } = await renderWith((project) => (
      <FrameTemplateData project={project} boardId={BOARD} frameId={FRAME} />
    ));
    await expect.element(screen.getByText("Template data")).toBeVisible();
    write({ html: "<p>static</p>" });
    await expect.element(screen.getByText("Template data")).not.toBeInTheDocument();
  });
});

describe("dataset editor", () => {
  it("adds, edits and deletes datasets as JSON, writing on save", async () => {
    const close = vi.fn();
    const { project, screen } = await renderWith(
      () => (
        <PageDatasets params={{ pageId: PAGE }} placement="modal" mode="classic" close={close} />
      ),
      { Old: { name: "Zed" } },
      false,
    );
    await expect.element(screen.getByText("Page Pricing has 2 placeholders:")).toBeVisible();
    const preview = () => document.querySelector<HTMLIFrameElement>(".pd-preview iframe")?.srcdoc;
    await expect.poll(preview).toContain("Hi Zed");
    // The old dataset has no total: it is flagged as missing.
    await expect.element(screen.getByText("{{total}}").nth(2)).toHaveClass(/pd-ph--missing/);

    // A new dataset starts with every placeholder of the page.
    await screen.getByRole("button", { name: "New dataset" }).click();
    await screen.getByRole("radio", { name: "JSON" }).click();
    const values = screen.getByRole("textbox", { name: "Values (JSON)" });
    await expect.element(values).toHaveValue('{\n  "name": "",\n  "total": ""\n}');
    await expect.element(screen.getByText(/Some placeholders have no value/)).toBeVisible();

    await values.clear();
    await values.fill("{ not json");
    await expect.element(screen.getByRole("alert")).toHaveTextContent("This is not valid JSON.");
    await expect.element(screen.getByRole("button", { name: "Save datasets" })).toBeDisabled();
    await values.clear();
    await values.fill('{"name": "Ada", "total": 9}');
    await screen.getByRole("textbox", { name: "Dataset name" }).fill("Paid");

    await expect.poll(preview).toContain("Hi Ada, total 9");
    expect(readPageDatasets(project, PAGE)).toEqual([{ name: "Old", values: { name: "Zed" } }]);
    // Delete the old one, then save: one write with both changes.
    await screen.getByRole("button", { name: "Old" }).click();
    await screen.getByRole("button", { name: "Delete dataset" }).click();
    await screen.getByRole("button", { name: "Save datasets" }).click();
    expect(readPageDatasets(project, PAGE)).toEqual([
      { name: "Paid", values: { name: "Ada", total: 9 } },
    ]);
    expect(close).toHaveBeenCalled();
  });

  it("renames a dataset and rejects a name another dataset uses", async () => {
    const { project, node, screen } = await renderWith(
      () => (
        <PageDatasets params={{ pageId: PAGE }} placement="modal" mode="classic" close={() => {}} />
      ),
      { A: {}, B: { name: "Bea" } },
      false,
    );
    node.set("dataset", "B");
    await screen.getByRole("button", { name: "B" }).click();
    const name = screen.getByRole("textbox", { name: "Dataset name" });
    await name.fill("A");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Another dataset already uses this name.");
    await expect.element(screen.getByRole("button", { name: "Save datasets" })).toBeDisabled();
    await name.fill("Refunded");
    await screen.getByRole("button", { name: "Save datasets" }).click();
    expect(readPageDatasets(project, PAGE).map((dataset) => dataset.name)).toEqual([
      "A",
      "Refunded",
    ]);
    // The frame that showed it follows the new name.
    expect(node.get("dataset")).toBe("Refunded");
  });

  it("edits the placeholder values in a table that stays in step with the JSON", async () => {
    const { screen } = await renderWith(
      () => (
        <PageDatasets params={{ pageId: PAGE }} placement="modal" mode="classic" close={() => {}} />
      ),
      { Old: { name: "Zed" } },
      false,
    );
    const total = screen.getByRole("textbox", { name: "{{total}}" });
    await expect.element(screen.getByRole("textbox", { name: "{{name}}" })).toHaveValue("Zed");
    await expect.element(total).toHaveValue("");
    await total.fill("42");
    await screen.getByRole("radio", { name: "JSON" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Values (JSON)" }))
      .toHaveValue('{\n  "name": "Zed",\n  "total": "42"\n}');
  });

  it("writes only the datasets changed since it opened, keeping a peer's edits", async () => {
    const { project, screen } = await renderWith(
      () => (
        <PageDatasets params={{ pageId: PAGE }} placement="modal" mode="classic" close={() => {}} />
      ),
      { A: { name: "Ada" }, B: { name: "Bea" }, C: { name: "Cy" }, D: { name: "Dee" } },
      false,
    );
    await expect.element(screen.getByRole("button", { name: "D" })).toBeVisible();

    // A peer, on its own doc, edits B and deletes C and D while the editor is open.
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(project.doc));
    savePageDatasets(projectDoc(peer), PAGE, {
      set: { B: { name: "Bea (peer)" } },
      remove: ["C", "D"],
    });
    Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(peer));

    // This editor changes A and D only.
    await screen.getByRole("button", { name: "A" }).click();
    await screen.getByRole("radio", { name: "JSON" }).click();
    const values = screen.getByRole("textbox", { name: "Values (JSON)" });
    await values.clear();
    await values.fill('{"name": "Ada 2"}');
    await screen.getByRole("button", { name: "D" }).click();
    await values.clear();
    await values.fill('{"name": "Dee 2"}');
    await screen.getByRole("button", { name: "Save datasets" }).click();

    // B keeps the peer's edit, C stays deleted, D comes back with this editor's values.
    expect(readPageDatasets(project, PAGE)).toEqual([
      { name: "A", values: { name: "Ada 2" } },
      { name: "B", values: { name: "Bea (peer)" } },
      { name: "D", values: { name: "Dee 2" } },
    ]);
  });
});
