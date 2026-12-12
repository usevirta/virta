import { addPage, DocId, NodeId, PageId, createPageSourceDoc, pageSourceDoc } from "@virta/schema";
import { emptyProject } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { applyUnifiedPatch, reconcilePageHtml, versionHash, writeSource } from "./page-write";
import type { AgentSession } from "../session/agent-session";
import type { Db } from "@virta/schema/db";
import type * as Y from "yjs";

describe("page source edits", () => {
  it("applies multiple hunks and preserves the final newline marker", () => {
    const patch =
      "--- old\n+++ new\n@@ -1 +1 @@\n-a\n+A\n@@ -3 +3,2 @@\n-c\n\\ No newline at end of file\n+C\n+d\n\\ No newline at end of file\n";
    expect(applyUnifiedPatch("a\nb\nc", patch)).toBe("A\nb\nC\nd");
    expect(applyUnifiedPatch("", "@@ -0,0 +1 @@\n+a\n")).toBe("a\n");
    expect(applyUnifiedPatch("a\n", "@@ -1 +0,0 @@\n-a\n")).toBe("");
  });
  it("refuses mismatched context, invalid offsets and incorrect hunk lengths", () => {
    expect(() => applyUnifiedPatch("a\n", "@@ -1 +1 @@\n-b\n+c")).toThrow("context");
    expect(() => applyUnifiedPatch("a\n", "@@ -2 +1 @@\n-a\n+c")).toThrow();
    expect(() => applyUnifiedPatch("a\n", "@@ -1 +1,2 @@\n-a\n+c")).toThrow("count");
  });
  it("preserves established vids and assigns a new vid to an introduced element", () => {
    const result = reconcilePageHtml(
      '<main data-vid="abcdefgh">Home</main>',
      '<main>Home</main><img data-vid="invented">',
    );
    expect(result.html).toMatch(
      /^<main data-vid="abcdefgh">Home<\/main><img data-vid="[0-9a-z]{8}">$/,
    );
    expect(result.html).not.toContain("invented");
    expect(result.unmatchedOldVids).toEqual([]);
  });
  it("hashes every source field independently of object key order", () => {
    const source = { html: "a", css: "bc", js: "", managedCss: "" };
    expect(versionHash(source)).not.toBe(versionHash({ ...source, html: "ab", css: "c" }));
    expect(versionHash(source)).toBe(versionHash({ js: "", managedCss: "", css: "bc", html: "a" }));
  });
});

it("detaches only after a changed source write succeeds and skips identical updates", async () => {
  const project = emptyProject();
  const id = DocId.parse(crypto.randomUUID());
  const page = addPage(
    project,
    {
      id: PageId.parse("page00000001"),
      sourceDocId: id,
      name: "Home",
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
      origin: {
        wireframeSectionId: NodeId.parse("section00001"),
        proposalId: "first",
        screenKey: "home",
        generatedAt: new Date().toISOString(),
        detached: false,
      },
    },
    "system",
  );
  const detached = () => project.pages.at(page.id)?.get("origin")?.detached;
  const source = createPageSourceDoc({ css: "a{}" }, "system");
  const writes: string[] = [];
  let refuse = false;
  const agent = {
    project: () => Promise.resolve(project),
    rootDocId: "root",
    transact: (key: string, change: (doc: Y.Doc) => void) => {
      writes.push(key);
      change(key === id ? source : project.doc);
      if (key === id && refuse) return Promise.reject(new Error("refused"));
      return Promise.resolve();
    },
  } as unknown as AgentSession;
  const write = (css: string) =>
    writeSource({} as Db, agent, id, page.id, { css }, "replace", undefined, false);
  expect(await write("a{}")).toBe(versionHash(pageSourceDoc(source).toJSON()));
  expect(writes).toEqual([id]);
  expect(detached()).toBe(false);
  refuse = true;
  await expect(write("b{}")).rejects.toThrow("refused");
  expect(detached()).toBe(false);
  refuse = false;
  await write("c{}");
  expect(writes).toEqual([id, id, id, "root"]);
  expect(detached()).toBe(true);
  await write("c{}");
  expect(writes).toEqual([id, id, id, "root", id]);
});
