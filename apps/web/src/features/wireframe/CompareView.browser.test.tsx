import { DocId } from "@virta/schema";
import {
  addBreakpoint,
  adoptIntoSections,
  createSection,
  createShape,
  createSticky,
  setAnnotation,
  markWireframe,
  locateWireframe,
  updateWireframe,
  planProposalSources,
  prepareProposal,
  publishProposal,
  setWireframeScreen,
} from "@virta/schema/ops";
import { BOARD, MOBILE } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard } from "../../canvas/whiteboard/whiteboard-test-utils";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { createBoardUndo } from "../../doc/undo";
import { setLocale } from "../../i18n";
import { fakeCollab, projectFixture } from "../../test/fake-collab";

it.each(["archive", "delete"])(
  "switches sketches and isolates adoption with %s in board history",
  async (action) => {
    await page.viewport(1440, 900);
    const collab = fakeCollab(projectFixture());
    const connection = collab.connect();
    const pool = createSubdocPool(connection.openSubdoc);
    const { project, selection } = await renderWhiteboard([], { pool });
    const section = createSection(project, BOARD, { x: 0, y: 0, w: 1100, h: 600, name: "Shop" });
    markWireframe(project, BOARD, section.id, true);
    const mobile = addBreakpoint(project, MOBILE).id!;
    function screen(key: string, breakpointId: string, x: number) {
      const { id } = createShape(project, BOARD, { shape: "rect", x, y: 50, w: 300, h: 400 });
      adoptIntoSections(project, BOARD, [id]);
      setWireframeScreen(project, BOARD, id, { key, breakpointId });
      return id;
    }
    screen("Home", "desktop", 20);
    screen("Cart", "desktop", 370);
    const target = screen("Cart", mobile, 720);
    const note = createSticky(project, BOARD, {
      x: 800,
      y: 100,
      w: 100,
      h: 100,
      text: "Mobile checkout",
    });
    setAnnotation(project, BOARD, note.id, target);
    function publish() {
      const ready = prepareProposal(project, {
        sectionId: section.id,
        mode: "side-by-side",
        pages: ["Home", "Cart"].map((screenKey) => ({ screenKey, html: "<p>Shop</p>", css: "" })),
      });
      if (ready.status !== "ready") throw new Error("Unexpected confirmation");
      const sources = planProposalSources(ready, new Map());
      return publishProposal(
        project,
        ready,
        sources,
        new Map(sources.map((s) => [s.screenKey, DocId.parse(crypto.randomUUID())])),
        "user",
      );
    }
    const chosen = publish();
    const other = publish();
    const exists = () => project.pages.has(other.pages[0]!.pageId);
    selection.set([section.id]);
    await page.getByRole("button", { name: "Wireframe brief" }).click();
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await expect
      .element(page.getByRole("radio", { name: "Mobile · 390", exact: true }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("checkbox", { name: "Show archived" }))
      .not.toBeInTheDocument();
    await page.getByRole("radio", { name: "Cart", exact: true }).click();
    await page.getByRole("radio", { name: "Mobile · 390", exact: true }).click();
    await expect
      .poll(() => document.querySelector(`.wf-compare [data-node-id="${target}"]`))
      .toBeTruthy();
    await expect
      .poll(() => document.querySelector(".wf-note")?.textContent)
      .toContain("Mobile checkout");
    const adopt = page.getByRole("button", { name: "Adopt proposal A", exact: true });
    await expect.element(page.getByRole("button", { name: "Adopt proposal B" })).toBeVisible();
    try {
      await setLocale("it");
      await expect
        .element(page.getByRole("button", { name: "Adotta la proposta A" }))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Adotta la proposta B" }))
        .toBeVisible();
    } finally {
      await setLocale("en");
    }
    await adopt.click();
    await expect
      .element(page.getByRole("button", { name: "Adopt and archive others" }))
      .toBeVisible();
    await page.getByText("Delete", { exact: true }).click();
    expect(exists()).toBe(true);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(exists()).toBe(true);
    await adopt.click();
    const confirm = page.getByRole("button", {
      name: action === "delete" ? "Adopt and delete others" : "Adopt and archive others",
    });
    if (action === "delete") {
      await page.getByText("Delete", { exact: true }).click();
      const targetPage = project.pages.at(other.pages[0]!.pageId)!;
      targetPage.set("origin", { ...targetPage.get("origin")!, detached: true }, "system");
      await confirm.click();
      await expect.element(page.getByText(/A page changed/)).toBeVisible();
      expect(exists()).toBe(true);
      collab.subdoc(targetPage.get("sourceDocId"))!.getText("css").insert(0, "body{}");
      await confirm.click();
      expect(exists()).toBe(true);
    }
    const undo = createBoardUndo(project);
    const read = () => locateWireframe(project, section.id, BOARD);
    const frame = other.pages[0]!.frameIds[0]!;
    updateWireframe(project, BOARD, section.id, { brief: "Before" });
    await confirm.click();
    updateWireframe(project, BOARD, section.id, { brief: "After" });
    expect(undo.undo()).toBe(true);
    expect(read().meta.brief).toBe("Before");
    expect(read().meta.adoption?.adoptedId).toBe(chosen.proposalId);
    expect(exists()).toBe(action === "archive");
    expect(read().nodes.has(frame)).toBe(false);
    expect(undo.undo()).toBe(true);
    expect(read().meta.brief).toBe("Before");
    expect(read().meta.proposals.map((p) => p.status)).toEqual(["active", "active"]);
    expect(exists()).toBe(true);
    expect(read().nodes.has(frame)).toBe(true);
    expect(undo.redo()).toBe(true);
    expect(read().meta.adoption?.adoptedId).toBe(chosen.proposalId);
    expect(exists()).toBe(action === "archive");
    expect(read().nodes.has(frame)).toBe(false);
    expect(undo.redo()).toBe(true);
    expect(read().meta.brief).toBe("After");
    if (action === "archive") {
      selection.set([section.id]);
      await page.getByRole("button", { name: "Wireframe brief" }).click();
      await page.getByRole("button", { name: "Compare", exact: true }).click();
      await page.getByRole("checkbox", { name: "Show archived" }).click();
      await expect.poll(() => document.querySelectorAll(".wf-col").length).toBe(3);
      await expect
        .element(page.getByRole("button", { name: "Adopt proposal B" }))
        .not.toBeInTheDocument();
      await page.getByRole("radio", { name: "Cart", exact: true }).click();
      await page.getByRole("radio", { name: "Mobile · 390", exact: true }).click();
      await page.getByRole("button", { name: "Show on board" }).click();
      expect(selection.getSnapshot()).toEqual([target]);
    }
    undo.destroy();
    pool.destroy();
    connection.destroy();
  },
);
