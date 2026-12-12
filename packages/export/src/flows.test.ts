import { expect, it } from "vitest";
import { flowFixture } from "./flows.fixture";
import { ExportManifest, runExport } from "./index";

it("maps frame links to exported pages and emits only snapshot metadata", async () => {
  const input = flowFixture();
  const { tree } = await runExport(input);
  const manifest = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
  expect(manifest).toMatchObject({
    version: input.versionId,
    pages: [
      { id: "page00000001", slug: "cafe" },
      { id: "page00000002", slug: "cafe-2" },
    ],
    pageFiles: { page00000001: "pages/cafe.html", page00000002: "pages/cafe-2.html" },
    breakpoints: [{ id: "desktop", width: 1280 }],
    defaultBreakpointId: "desktop",
    snapshots: [{ pageId: "page00000002", name: "Paid" }],
  });
  expect(tree.get("virta.json")).not.toContain("private value");
  expect(ExportManifest.safeParse({ ...manifest, pageFiles: {} }).success).toBe(false);
  const flows: unknown = JSON.parse(String(tree.get("flows.json")));
  expect(flows).toHaveLength(6);
  expect(flows).toContainEqual(
    expect.objectContaining({
      from: { frameId: "frame0000001", pageId: "page00000001", vid: "aaaaaaaa", snapshotId: null },
      trigger: "click",
      presentation: "navigate",
      to: {
        frameId: "frame0000002",
        pageId: "page00000002",
        snapshotId: manifest.snapshots[0]!.id,
      },
    }),
  );
  expect(tree.get("pages/cafe.html")).toContain('href="old.html"');
  expect(tree.get("pages/cafe.html")).not.toContain("window.location.assign");
});

it("links only navigate clicks, independently of retaining vids", async () => {
  const input = flowFixture();
  for (const keepVids of [false, true]) {
    const { tree } = await runExport(input, { staticLinks: true, keepVids });
    const html = String(tree.get("pages/cafe.html"));
    expect(html).toContain('href="cafe-2.html"');
    expect(html).toContain('href="old.html"');
    expect(html).toContain('onclick="save()"');
    expect(html).toContain("window.location.assign('cafe-2.html')");
    expect(html.match(/onclick=/g)).toHaveLength(2);
    expect(html.includes("data-vid")).toBe(keepVids);
  }
});

it("keeps ambiguous destinations in the flow file without picking a winner", async () => {
  const { tree } = await runExport(flowFixture(true), { staticLinks: true });
  expect(tree.get("pages/cafe.html")).toContain('href="old.html"');
  expect(tree.get("pages/cafe.html")).not.toContain('href="cafe-2.html"');
  expect(JSON.parse(String(tree.get("flows.json")))).toHaveLength(7);
});
