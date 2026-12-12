import { BoardId, NodeId, projectDoc, StartId } from "@virta/schema";
import { createStartingPoint } from "@virta/schema/ops";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { flowFixture } from "../flows.fixture";
import { ExportManifest } from "../manifest";
import { runExport } from "../pipeline";
import { compileUtilities, emailFixture } from "../test/email-fixture";

it("packages the complete static tree by default", async () => {
  const { tree } = await runExport(emailFixture(), {}, compileUtilities);
  expect([...tree.keys()].sort()).toMatchInlineSnapshot(`
    [
      "_pages.html",
      "assets/brand.svg",
      "assets/vendor.js",
      "components/engine.js",
      "components/index.js",
      "components/lib-badge.css",
      "components/lib-badge.js",
      "components/shop-card.css",
      "components/shop-card.js",
      "emails/welcome.html",
      "flows.json",
      "index.html",
      "pages/home.html",
      "styles/tailwind.css",
      "tokens/tailwind.theme.css",
      "tokens/tokens.css",
      "tokens/tokens.json",
      "virta.json",
    ]
  `);
  expect(tree.get("index.html")).toContain(
    '<meta http-equiv="refresh" content="0; url=pages/home.html">',
  );
  expect(tree.get("index.html")).toContain('<a href="pages/home.html">');
  expect(tree.get("index.html")).not.toContain("<base");
  expect(tree.get("_pages.html")).toContain('<a href="pages/home.html">Home</a>');
});

it("uses the ordered first start or the requested main flow and falls back for stale choices", async () => {
  const input = flowFixture();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, input.root.state);
  const project = projectDoc(doc);
  const boardId = BoardId.parse("board0000001");
  createStartingPoint(project, boardId, { frameId: NodeId.parse("frame0000002") });
  const startId = createStartingPoint(project, boardId, { frameId: NodeId.parse("frame0000001") })!;
  input.root.state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const result = await runExport(input);
  expect(result.tree.get("index.html")).toContain('url=pages/cafe-2.html"');
  const { tree } = await runExport(input, {
    profile: "static",
    mainFlow: { boardId, startId },
    staticLinks: true,
  });
  expect(tree.get("index.html")).toContain('url=pages/cafe.html"');
  expect(tree.get("pages/cafe.html")).toContain('href="cafe-2.html"');
  expect(tree.get("_pages.html")).toContain('href="pages/cafe-2.html"');
  expect(ExportManifest.parse(JSON.parse(String(tree.get("virta.json")))).warnings).toBeUndefined();
  for (const mainFlow of [
    { boardId, startId: StartId.parse("missing00001") },
    { boardId: BoardId.parse("missing00001"), startId },
  ]) {
    const stale = await runExport(input, { mainFlow });
    expect(stale.tree.get("index.html")).toBe(result.tree.get("index.html"));
    expect(ExportManifest.parse(JSON.parse(String(stale.tree.get("virta.json")))).warnings).toEqual(
      [{ kind: "stale-main-flow" }],
    );
  }
});

it("falls back to the first screen when no valid start remains", async () => {
  const mainFlow = {
    boardId: BoardId.parse("missing00001"),
    startId: StartId.parse("missing00001"),
  };
  const screen = await runExport(flowFixture(), { mainFlow });
  expect(screen.tree.get("index.html")).toContain('url=pages/cafe.html"');
});

it.each(["vite", "agent"] as const)("leaves static entry points out of %s", async (profile) => {
  const { tree } = await runExport(
    { ...flowFixture(), renderFrame: () => Promise.resolve(new Uint8Array()) },
    { profile, staticLinks: true },
  );
  expect(tree.get("src/pages/cafe.html")).not.toContain('href="cafe-2.html"');
  expect(tree.has("index.html")).toBe(false);
  expect(tree.has("_pages.html")).toBe(false);
});
