import { NodeId, FlowId, PageId } from "@virta/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { startReadHarness, TOKENS, type ReadHarness } from "../../testing/read-harness";
import type { Client } from "@modelcontextprotocol/client";

describe("board writes", () => {
  let h: ReadHarness;
  let editor: Client;
  let reader: Client;
  beforeAll(async () => {
    h = await startReadHarness(5);
    editor = await h.connect(TOKENS.editor);
    reader = await h.connect(TOKENS.reader);
  }, 120000);
  beforeEach(async () => {
    await h.endSessions();
  });
  afterAll(async () => {
    await h.close();
  });
  const call = async (name: string, args: Record<string, unknown>, client = editor) =>
    (
      await client.callTool({
        name,
        arguments: { projectId: h.seeded.project, boardId: h.seeded.board, ...args },
      })
    ).structuredContent;
  const sticky = {
    type: "sticky",
    x: 0,
    y: 0,
    w: 40,
    h: 40,
    rotation: 0,
    locked: false,
    text: "First",
    color: "yellow",
  };
  const flow = () => ({
    from: { frameId: h.seeded.frames.left, vid: "abcd1234" },
    to: { frameId: h.seeded.frames.right },
  });
  it("applies node and flow changes to the board seen by another client", async () => {
    const { nodeId } = z
      .object({ nodeId: NodeId })
      .parse(await call("node.create", { node: sticky }));
    expect(await call("node.update", { nodeId, node: { text: "Changed" } })).toEqual({ nodeId });
    expect(await call("node.move", { nodeId, x: 16, y: 24 })).toEqual({ nodeId });
    await expect
      .poll(() => call("board.get", {}, reader))
      .toMatchObject({
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: nodeId, x: 16, y: 24, text: "Changed" }),
        ]) as unknown[],
      });
    expect(await call("node.update", { nodeId, node: { locked: true } })).toEqual({ nodeId });
    expect(await call("node.move", { nodeId, x: 20, y: 10 })).toMatchObject({ code: "conflict" });
    expect(await call("node.delete", { nodeId })).toMatchObject({ code: "conflict" });
    await call("node.update", { nodeId, node: { locked: false } });
    expect(await call("node.delete", { nodeId })).toEqual({ nodeId });
    const { flowId } = z
      .object({ flowId: FlowId })
      .parse(await call("flow.create", { flow: flow() }));
    expect(await call("flow.update", { flowId, flow: { trigger: "hover" } })).toEqual({ flowId });
    await expect
      .poll(() => call("flow.list", {}, reader))
      .toMatchObject({
        flows: expect.arrayContaining([
          expect.objectContaining({ id: flowId, trigger: "hover" }),
        ]) as unknown[],
      });
    expect(await call("flow.delete", { flowId })).toEqual({ flowId });
    const copy = z
      .object({ pageId: PageId, frameIds: z.tuple([NodeId]) })
      .parse(await call("frame.duplicateAs", { frameId: h.seeded.frames.left, as: "page" }));
    const contents = await reader.readResource({
      uri: `virta://projects/${h.seeded.project}/pages/${copy.pageId}`,
    });
    const [content] = contents.contents;
    if (!content || !("text" in content)) throw new Error("Missing copied source");
    expect(z.object({ html: z.string() }).parse(JSON.parse(content.text)).html).toBe(
      h.seeded.pageHtml,
    );
    const copiedFlow = z
      .object({ flowId: FlowId })
      .parse(await call("flow.create", { flow: { ...flow(), to: { frameId: copy.frameIds[0] } } }));
    expect(await call("node.delete", { nodeId: copy.frameIds[0] })).toEqual({
      nodeId: copy.frameIds[0],
    });
    await expect
      .poll(async () =>
        z
          .object({ flows: z.array(z.object({ id: FlowId })) })
          .parse(await call("flow.list", {}, reader))
          .flows.map((entry) => entry.id),
      )
      .not.toContain(copiedFlow.flowId);
    expect(
      await call("frame.duplicateAs", { frameId: h.seeded.frames.left, as: "breakpoint" }),
    ).toMatchObject({ frameIds: expect.any(Array) as string[] });
  });
  it("places a block of a project component that is referenced by the project id", async () => {
    const block = {
      type: "shape",
      shape: "rect",
      x: 0,
      y: 0,
      w: 80,
      h: 40,
      rotation: 0,
      locked: false,
      fill: "#ffffff",
      stroke: "#000000",
      strokeWidth: 1,
      text: "",
    };
    const component = (componentId: string) => ({
      node: { ...block, component: { libraryId: h.seeded.project, componentId } },
    });
    expect(await call("node.create", component(h.seeded.component))).toMatchObject({
      nodeId: expect.any(String) as string,
    });
    expect(await call("node.create", component("missingcomp1"))).toMatchObject({
      code: "not_found",
    });
  });
  it("enforces tool scopes, typed inputs and board boundaries", async () => {
    const nodeId = h.seeded.frames.left;
    for (const [name, args] of Object.entries({
      "node.create": { node: sticky },
      "node.update": { nodeId, node: { name: "Other" } },
      "node.move": { nodeId, x: 0, y: 0 },
      "node.delete": { nodeId },
      "flow.create": { flow: flow() },
      "flow.update": { flowId: h.seeded.flow, flow: { trigger: "click" } },
      "flow.delete": { flowId: h.seeded.flow },
      "frame.duplicateAs": { frameId: nodeId, as: "breakpoint" },
    })) {
      expect(await call(name, args, reader)).toMatchObject({ code: "forbidden" });
      expect(await call(name, { ...args, boardId: h.seeded.otherBoard })).toMatchObject({
        code: "not_found",
      });
      expect(await call(name, { ...args, unexpected: true })).toMatchObject({ code: "validation" });
    }
    expect(await call("node.create", { node: { ...sticky, color: 123 } })).toMatchObject({
      code: "validation",
    });
  });
});
