import { BoardId, NodeId, PageId, projectDoc } from "@virta/schema";
import { buildWireframeReadModel, insertWireframeTemplate, readFlows } from "@virta/schema/ops";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { startReadHarness, TOKENS, type ReadHarness } from "../../testing/read-harness";

let harness: ReadHarness;
beforeAll(async () => {
  harness = await startReadHarness(5);
}, 120_000);
afterAll(async () => {
  await harness.close();
});

it("generates linked screens, replaces in place and requires force after detachment", async () => {
  const agent = await harness.wireframeSession();
  const client = await harness.connect(TOKENS.wireframe);
  const board = BoardId.parse(harness.seeded.emptyBoard);
  let sectionId!: NodeId;
  await agent.transact(agent.rootDocId, (doc) => {
    sectionId = insertWireframeTemplate(
      projectDoc(doc),
      board,
      "listDetail",
      { x: 0, y: 0 },
      (key) => key,
    )!;
  });
  const root = await agent.project();
  const model = buildWireframeReadModel(root, sectionId);
  const input = {
    projectId: harness.seeded.project,
    sectionId,
    mode: "side-by-side",
    pages: model.links.map(({ from }) => ({
      screenKey: from.screenKey,
      html: `<button data-wf="${from.blockId}">Go</button>`,
      css: "",
    })),
  };
  const name = "wireframe.generate";
  expect((await harness.callAsEditor(name, input)).structuredContent).toMatchObject({
    code: "forbidden",
  });
  const call = async (args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: { ...input, ...args } })).structuredContent;
  const proposal = z.strictObject({
    proposalId: z.string(),
    label: z.literal("A"),
    pages: z
      .array(
        z.object({ screenKey: z.string(), pageId: PageId, frameIds: z.array(NodeId).length(1) }),
      )
      .length(2),
    flowIds: z.array(z.string()).length(2),
    unlinkedConnectorIds: z.array(NodeId).length(0),
  });
  const reader = await harness.connect(TOKENS.reader);
  const read = async (tool: string) =>
    (
      await reader.callTool({
        name: tool,
        arguments: { projectId: input.projectId, boardId: board },
      })
    ).structuredContent;
  await read("board.get");
  const first = proposal.parse(await call({}));
  await expect
    .poll(() => read("board.get"))
    .toMatchObject({
      nodes: expect.arrayContaining(
        first.pages.map(
          (page) =>
            expect.objectContaining({
              id: page.frameIds[0],
              pageId: page.pageId,
            }) as unknown,
        ),
      ) as unknown[],
    });
  await expect
    .poll(() => read("flow.list"))
    .toMatchObject({
      flows: expect.arrayContaining(
        first.flowIds.map((id) => expect.objectContaining({ id }) as unknown),
      ) as unknown[],
    });
  const replace = { mode: "replace", proposalId: first.proposalId };
  const next = proposal.parse(await call(replace));
  expect(next.pages).toEqual(first.pages);
  await expect
    .poll(() =>
      readFlows(root, board)
        .map((f) => f.id)
        .sort(),
    )
    .toEqual([...next.flowIds].sort());
  const id = first.pages[1]!.pageId;
  expect(root.pages.get(id)?.origin?.detached).toBe(false);
  const edit = await client.callTool({
    name: "page.update",
    arguments: {
      projectId: input.projectId,
      pageId: id,
      mode: "replace",
      sources: { css: "button{margin:0}" },
    },
  });
  expect(edit.structuredContent).toMatchObject({ pageId: id });
  await expect.poll(() => root.pages.get(id)?.origin?.detached).toBe(true);
  expect(await call(replace)).toMatchObject({
    code: "conflict",
    message: expect.stringContaining("side-by-side") as string,
  });
  expect(root.pages.get(id)?.origin?.detached).toBe(true);
  expect(await call({ ...replace, force: true })).toMatchObject({
    proposalId: first.proposalId,
    pages: first.pages,
  });
  await expect.poll(() => root.pages.get(id)?.origin?.detached).toBe(false);
});
