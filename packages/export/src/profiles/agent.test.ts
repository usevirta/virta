import { addNode, Anchor, CommentBody, ConflictError, PageId, projectDoc } from "@virta/schema";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { flowFixture } from "../flows.fixture";
import { ExportManifest, runExport, type ExportFrame } from "../index";

function fixture(count = 2, missing = false) {
  const input = flowFixture();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, input.root.state);
  for (let i = 3; i <= count; i++) {
    const id = "frame" + String(i).padStart(7, "0");
    const patch = missing ? { pageId: PageId.parse("page00000099") } : {};
    addNode(projectDoc(doc), BOARD, frame(id, patch), "system");
  }
  input.root.state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const renderFrame = vi.fn(({ frame }: ExportFrame) =>
    Promise.resolve(Uint8Array.of(frame.snapshotId ? 2 : 1)),
  );
  const anchor = Anchor.parse({ kind: "board", boardId: BOARD, x: 40, y: 70 });
  const body = (text: string) => CommentBody.parse({ nodes: [{ type: "text", text }] });
  return {
    ...input,
    renderFrame,
    threads: [
      { status: "open" as const, anchor, comments: [body("Move this"), body("By 10px")] },
      { status: "resolved" as const, anchor, comments: [body("Old note")] },
    ],
  };
}

it("adds one guide, readable interactions and private-value-free steps to Vite", async () => {
  const input = fixture();
  const { tree } = await runExport(input, { profile: "agent" });
  expect([...tree.keys()].filter((path) => /^[^/]+\.md$/.test(path))).toEqual(["AGENTS.md"]);
  expect(tree.get("AGENTS.md")).toContain("src/tokens/tokens.css");
  expect(tree.get("AGENTS.md")).toContain("src/pages/cafe.html");
  expect(tree.has("vite.config.js")).toBe(true);
  expect(tree.get("design/flows.md")).toContain("From Café, click Pay → Café (Paid)");
  expect(tree.get("design/flows.md")).toContain("hover over Hover");
  expect(tree.get("design/flows.md")).toContain("Go back");
  expect(tree.get("design/states.md")).toContain("### Paid");
  expect(tree.get("design/states.md")).toContain("2. Set the value of element abcdefgh");
  expect(tree.get("design/states.md")).not.toContain("private value");
  expect(tree.has("design/comments.md")).toBe(false);
  expect(tree.get("design/screens/cafe__default__400px.png")).toEqual(Uint8Array.of(1));
  expect(tree.get("design/screens/cafe-2__paid__400px.png")).toEqual(Uint8Array.of(2));
  expect(input.renderFrame).toHaveBeenCalledTimes(2);
});

it("includes only open, positioned threads on request", async () => {
  const { tree } = await runExport(fixture(), { profile: "agent", includeComments: true });
  expect(tree.get("design/comments.md")).toContain("Board · (40, 70)");
  expect(tree.get("design/comments.md")).toContain("> Move this\n> By 10px");
  expect(tree.get("design/comments.md")).not.toContain("Old note");
  const vite = await runExport(fixture(), { profile: "vite", includeComments: true });
  expect(vite.tree.has("design/comments.md")).toBe(false);
});

it("disambiguates repeated frames and fails if captures are unavailable", async () => {
  const input = fixture(3);
  const { tree } = await runExport(input, { profile: "agent" });
  expect(tree.has("design/screens/cafe__default__400px-2.png")).toBe(true);
  expect(input.renderFrame).toHaveBeenCalledTimes(3);
  await expect(runExport(flowFixture(), { profile: "agent" })).rejects.toThrow("renderer");
});

it("counts failed attempts toward the frame limit", async () => {
  const input = fixture(101);
  input.renderFrame.mockRejectedValue(new Error("capture failed"));
  await expect(runExport(input, { profile: "agent" })).rejects.toMatchObject({
    code: "conflict",
    message: "Agent export exceeds the limit of 100 frames",
  });
  expect(input.renderFrame).toHaveBeenCalledTimes(100);
});

it("allows 64 MiB of PNGs and rejects the next byte", async () => {
  const input = fixture(33);
  const png = new Uint8Array(2 * 1024 * 1024);
  for (let i = 0; i < 32; i++) input.renderFrame.mockResolvedValueOnce(png);
  await expect(runExport(input, { profile: "agent" })).rejects.toMatchObject({
    code: "conflict",
    message: "Agent export exceeds the 64 MiB total PNG limit",
  });
  expect(input.renderFrame).toHaveBeenCalledTimes(33);
});

it("aborts a stalled capture when the shared deadline expires", async () => {
  const input = fixture();
  vi.useFakeTimers();
  try {
    input.renderFrame
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(Uint8Array.of(1)), 90_000);
          }),
      )
      .mockImplementationOnce(() => new Promise(() => {}));
    const result = expect(runExport(input, { profile: "agent" })).rejects.toMatchObject({
      code: "conflict",
      message: "Agent frame capture exceeded the 120 second deadline",
    });
    await vi.advanceTimersByTimeAsync(120_000);
    await result;
    expect(input.renderFrame.mock.calls[1]?.[0].signal.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("skips missing pages and failed captures without leaking errors or broken links", async () => {
  const input = fixture(3, true);
  input.renderFrame.mockRejectedValueOnce(new ConflictError("private details"));
  const { tree } = await runExport(input, { profile: "agent" });
  expect(input.renderFrame).toHaveBeenCalledTimes(2);
  expect(tree.has("design/screens/cafe__default__400px.png")).toBe(false);
  expect(tree.get("design/states.md")).not.toContain("frame0000001");
  expect(tree.get("design/states.md")).toContain("cafe-2__paid__400px.png");
  expect(ExportManifest.parse(JSON.parse(String(tree.get("virta.json")))).warnings).toEqual([
    { kind: "frame-capture-failed", frameId: "frame0000001" },
    { kind: "missing-frame", frameId: "frame0000003" },
  ]);
});

it("caps the manifest at 50 frame warnings", async () => {
  const { tree } = await runExport(fixture(53, true), { profile: "agent" });
  expect(ExportManifest.parse(JSON.parse(String(tree.get("virta.json")))).warnings).toHaveLength(
    50,
  );
});
