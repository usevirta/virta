import { composeFrameDocument } from "@virta/render";
import { addPage, DocId, PageId, type ProjectDocAccessor } from "@virta/schema";
import {
  addPageMetaTag,
  setPageAllowFrames,
  setPageTitle,
  type PageOpsContext,
} from "@virta/schema/ops";
import { emptyProject } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { readFramePage, sameFramePage } from "../../canvas/frame/frame-props";

const PAGE = PageId.parse("page00000001");

function setup(): { project: ProjectDocAccessor; ops: PageOpsContext } {
  const project = emptyProject();
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      sourceDocId: DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  const api = {
    create: () => Promise.reject(new Error()),
    duplicate: () => Promise.reject(new Error()),
  };
  return { project, ops: { projectId: "p", role: "editor", project, api } };
}

/** The head the frame composes from what it reads of its page. */
function composedHead(project: ProjectDocAccessor): string {
  const page = readFramePage(project, PAGE);
  const html = composeFrameDocument({
    mode: "export",
    source: { html: "<p>Hi</p>", css: "", js: "", managedCss: "" },
    ...(page ? { meta: page.meta } : {}),
  });
  return html.slice(0, html.indexOf("</head>"));
}

describe("page properties in the composed document", () => {
  it("updates the frame when the page starts or stops allowing embedded frames", () => {
    const { project, ops } = setup();
    const initial = readFramePage(project, PAGE);
    expect(initial?.allowFrames).toBeUndefined();
    setPageAllowFrames(ops, PAGE, true);
    const allowed = readFramePage(project, PAGE);
    expect(allowed?.allowFrames).toBe(true);
    expect(sameFramePage(initial, allowed)).toBe(false);
    setPageAllowFrames(ops, PAGE, false);
    const blocked = readFramePage(project, PAGE);
    expect(sameFramePage(allowed, blocked)).toBe(false);
    expect(sameFramePage(initial, blocked)).toBe(true);
  });

  it("puts the page title and meta tags in the frame head", () => {
    const { project, ops } = setup();
    expect(composedHead(project)).not.toContain("<title>");
    setPageTitle(ops, PAGE, "Cart · Acme");
    addPageMetaTag(ops, PAGE, { name: "description", content: "Your cart" });
    const head = composedHead(project);
    expect(head).toContain("<title>Cart · Acme</title>");
    expect(head).toContain('<meta name="description" content="Your cart">');
    setPageTitle(ops, PAGE, "");
    expect(composedHead(project)).not.toContain("<title>");
  });

  it("escapes the title and meta tags it composes", () => {
    const { project, ops } = setup();
    setPageTitle(ops, PAGE, "</title><script>alert(1)</script>");
    addPageMetaTag(ops, PAGE, {
      name: 'x" onload="alert(1)',
      content: '"><script>alert(2)</script>',
    });
    const head = composedHead(project);
    expect(head).not.toContain("<script>alert");
    expect(head).not.toContain('" onload="');
    expect(head).toContain("<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>");
    expect(head).toContain("&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt;");
  });
});
