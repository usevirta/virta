import {
  addScreenBreakpoint,
  insertWireframeTemplate,
  readWireframe,
  sectionScreens,
} from "@virta/schema/ops";
import { BOARD, DESKTOP, emptyProject, MOBILE } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AssetUrlStoreContext, createAssetUrlStore } from "../../canvas/frame/useAssetResolver";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { monaco } from "../../editor/code/monaco-setup";
import { ThemeProvider } from "../../ui";
import { PasteForm } from "./PasteHtmlDialog";
import { createWireframeProposal } from "./wireframe-proposal";

vi.mock("./wireframe-proposal", () => ({ createWireframeProposal: vi.fn() }));

const edit = async (language: string, value: string) => {
  const model = () => monaco.editor.getModels().find((m) => m.getLanguageId() === language);
  await expect.poll(() => model()).toBeDefined();
  model()!.setValue(value);
};

it.each(["side-by-side", "replace", "keep", "overwrite"] as const)(
  "submits one page per screen in %s mode",
  async (choice) => {
    const mode = choice === "side-by-side" ? choice : "replace";
    const project = emptyProject([DESKTOP, MOBILE]);
    const sectionId = insertWireframeTemplate(
      project,
      BOARD,
      "listDetail",
      { x: 0, y: 0 },
      (key) => key,
    )!;
    const catalog = sectionScreens(project, BOARD, sectionId).find((s) => s.key === "catalog")!;
    addScreenBreakpoint(project, BOARD, catalog.id, MOBILE.id);
    const meta = readWireframe(project.boards.at(BOARD)!.record("nodes")!.at(sectionId)!.y)!;
    meta.proposals = ["A", "B"].map((label) => ({
      id: label,
      label,
      status: "active",
      createdAt: new Date().toISOString(),
      pages: [],
    }));
    const context: Parameters<typeof createWireframeProposal>[0] = {
      ops: {
        project,
        projectId: "project",
        role: "editor",
        api: { create: vi.fn(), duplicate: vi.fn() },
      },
      pool: createSubdocPool(vi.fn()),
      locks: { retain: vi.fn(), watch: vi.fn(), recheck: vi.fn(), start: vi.fn(), stop: vi.fn() },
    };
    const assets = createAssetUrlStore({
      fetchUrls: () => Promise.resolve({ ids: new Map(), aliases: new Map() }),
    });
    const close = vi.fn();
    const submit = vi.mocked(createWireframeProposal).mockReset().mockResolvedValue({
      status: "created",
      proposalId: "B",
      label: "B",
      pages: [],
      flowIds: [],
      unlinkedConnectorIds: [],
    });
    const detached = choice === "keep" || choice === "overwrite";
    if (detached)
      submit.mockResolvedValueOnce({ status: "confirmation-required", proposalId: "B" });
    const view = await render(
      <ThemeProvider>
        <AssetUrlStoreContext value={assets}>
          <PasteForm sectionId={sectionId} meta={meta} context={context} close={close} />
        </AssetUrlStoreContext>
      </ThemeProvider>,
    );
    await page.getByRole("tab", { name: "catalog" }).click();
    expect(document.querySelectorAll(".wf-paste-preview iframe")).toHaveLength(2);
    const html = '<img src="asset://@missing" data-wf="link">';
    const css = "img{color:var(--ink)}";
    await edit("html", html);
    await edit("css", css);
    await expect.element(page.getByText("Unresolved assets: @missing")).toBeVisible();
    await page.getByRole("button", { name: "Add proposal" }).click();
    await expect
      .element(page.getByRole("alert").filter({ hasText: "Enter HTML for product." }))
      .toBeVisible();
    expect(submit).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("tab", { name: "product" }))
      .toHaveAttribute("aria-selected", "true");
    await edit("html", "<p>Product</p>");
    if (mode === "replace") {
      await page.getByText("Replace existing", { exact: true }).click();
      await page.getByRole("combobox", { name: "Proposal to replace" }).selectOptions("B");
    }
    await page
      .getByRole("button", { name: mode === "replace" ? "Replace proposal" : "Add proposal" })
      .click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(context, {
      sectionId,
      mode,
      ...(mode === "replace" && { proposalId: "B" }),
      pages: [
        { screenKey: "catalog", html, css },
        { screenKey: "product", html: "<p>Product</p>", css: "" },
      ],
    });
    if (detached) {
      expect(close).not.toHaveBeenCalled();
      const dialog = page.getByRole("dialog", { name: "Replace proposal B?" });
      const overwrite = dialog.getByRole("button", { name: "Replace proposal" });
      await expect.element(overwrite).toBeDisabled();
      if (choice === "keep") {
        await dialog.getByRole("button", { name: "Add side-by-side" }).click();
      } else {
        await dialog.getByRole("checkbox").click();
        await overwrite.click();
      }
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenLastCalledWith(context, {
        sectionId,
        pages: submit.mock.calls[0]![1].pages,
        ...(choice === "keep"
          ? { mode: "side-by-side" }
          : { mode: "replace", proposalId: "B", force: true }),
      });
    }
    expect(close).toHaveBeenCalledOnce();
    await view.unmount();
    assets.stop();
    context.pool.destroy();
    project.doc.destroy();
  },
);
