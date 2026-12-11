import { addPage, DocId, NodeId, PageId, Vid, type ProjectDocAccessor } from "@virta/schema";
import { createFlow, createSnapshot, deleteFlow } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { orphanRegistry, reportPageVids, resetLostVids } from "../../doc/orphans";
import { ThemeProvider } from "../../ui";
import { OrphanWarnings } from "./OrphanWarnings";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const LOST = Vid.parse("a1b2c3d4");
const KEPT = Vid.parse("e5f6a7b8");

function setupProject(): ProjectDocAccessor {
  const project = projectWith([
    frame(A, { pageId: PAGE, name: "Cart" }),
    frame(B, { pageId: PageId.parse("page00000002"), name: "Payment", x: 600 }),
  ]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  return project;
}

async function setup() {
  const project = setupProject();
  const flowId = createFlow(project, BOARD, {
    from: { frameId: A, vid: LOST },
    to: { frameId: B },
  });
  createSnapshot(project, {
    pageId: PAGE,
    name: "Promo applied",
    actions: [
      { t: "click", target: { vid: KEPT } },
      { t: "type", target: { vid: LOST }, text: "SAVE10" },
    ],
  });
  if (!flowId) throw new Error("flow not created");
  await render(
    <ThemeProvider>
      <OrphanWarnings project={project} boardId={BOARD} frameId={A} />
    </ThemeProvider>,
  );
  return { project, flowId };
}

afterEach(() => {
  resetLostVids();
});

describe("OrphanWarnings", () => {
  it("shows nothing while no vid of the page was lost", async () => {
    await setup();
    expect(page.getByRole("region", { name: "Health" }).query()).toBeNull();
  });

  it("lists the orphaned references with their kinds", async () => {
    await setup();
    reportPageVids(PAGE, [LOST], new Set([KEPT]));
    const list = page.getByRole("list", { name: "Orphaned references" });
    await expect.element(list).toBeVisible();
    const items = list.getByRole("listitem");
    await expect
      .poll(() => items.elements().map((item) => item.dataset.kind))
      .toEqual(["flow", "snapshot-action"]);
    await expect.element(page.getByText("Flow source removed")).toBeVisible();
    await expect.element(page.getByText("Flow to Payment")).toBeVisible();
    await expect.element(page.getByText("Snapshot target removed")).toBeVisible();
    await expect.element(page.getByText("Promo applied · step 2")).toBeVisible();
    await expect.element(items.first().getByText("vid a1b2c3d4")).toBeVisible();
  });

  it("follows the document: a deleted flow leaves the list", async () => {
    const { project, flowId } = await setup();
    reportPageVids(PAGE, [LOST], new Set([KEPT]));
    await expect.element(page.getByText("Flow to Payment")).toBeVisible();
    deleteFlow(project, BOARD, flowId);
    await expect.element(page.getByText("Flow to Payment")).not.toBeInTheDocument();
    await expect.element(page.getByText("Promo applied · step 2")).toBeVisible();
  });

  it("dismisses one row without changing the document", async () => {
    const { project } = await setup();
    reportPageVids(PAGE, [LOST], new Set([KEPT]));
    const before = JSON.stringify(project.doc.toJSON());
    await userEvent.click(
      page.getByRole("button", { name: "Dismiss Flow source removed (a1b2c3d4)" }),
    );
    await expect.element(page.getByText("Flow to Payment")).not.toBeInTheDocument();
    // The snapshot step points at the same vid: it is still listed.
    await expect.element(page.getByText("Promo applied · step 2")).toBeVisible();
    expect(JSON.stringify(project.doc.toJSON())).toBe(before);
  });

  it("refreshes when a registered provider reports a change", async () => {
    await setup();
    let anchors: string[] = [];
    let notify = () => undefined as void;
    const remove = orphanRegistry.register({
      kind: "comment-anchor",
      find: ({ lostVids }) =>
        anchors
          .filter((vid) => lostVids.has(vid))
          .map((vid) => ({ kind: "comment-anchor", id: "thread01", vid })),
      subscribe: (_project, onChange) => {
        notify = onChange;
        return () => {
          notify = () => undefined;
        };
      },
    });
    try {
      reportPageVids(PAGE, [LOST], new Set([KEPT]));
      await expect.element(page.getByText("Reference target removed")).not.toBeInTheDocument();
      anchors = [LOST];
      notify();
      await expect.element(page.getByText("Reference target removed")).toBeVisible();
    } finally {
      remove();
    }
  });

  it("clears a vid that came back", async () => {
    await setup();
    reportPageVids(PAGE, [LOST], new Set([KEPT]));
    await expect.element(page.getByRole("region", { name: "Health" })).toBeVisible();
    reportPageVids(PAGE, [], new Set([KEPT, LOST]));
    await expect.element(page.getByRole("region", { name: "Health" })).not.toBeInTheDocument();
  });
});
