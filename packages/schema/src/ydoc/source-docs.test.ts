import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentSourceFixture, pageSourceFixture } from "../doc/fixtures";
import { transactionOrigin } from "./accessors";
import {
  COMPONENT_SOURCE_FIELDS,
  componentSourceDoc,
  componentSourceToJSON,
  createComponentSourceDoc,
} from "./component-doc";
import {
  createPageSourceDoc,
  PAGE_SOURCE_FIELDS,
  pageSourceDoc,
  pageSourceToJSON,
} from "./page-doc";

describe("page source doc", () => {
  it("stores every field as a top-level Y.Text and validates", () => {
    const doc = createPageSourceDoc(pageSourceFixture, "user");
    for (const field of PAGE_SOURCE_FIELDS) expect(doc.share.get(field)).toBeInstanceOf(Y.Text);
    expect(pageSourceToJSON(doc)).toEqual(pageSourceFixture);
  });

  it("starts missing fields empty", () => {
    expect(pageSourceToJSON(createPageSourceDoc({ html: "<p></p>" }, "system"))).toEqual({
      html: "<p></p>",
      css: "",
      js: "",
      managedCss: "",
    });
  });

  it("replaces a field with the given origin", () => {
    const doc = createPageSourceDoc(pageSourceFixture, "user");
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    pageSourceDoc(doc).replace("css", "p{margin:0}", "normalizer");
    expect(pageSourceDoc(doc).get("css")).toBe("p{margin:0}");
    expect(origins).toEqual(["normalizer"]);
  });
});

describe("component source doc", () => {
  it("stores template, css and js as Y.Text and validates", () => {
    const doc = createComponentSourceDoc(componentSourceFixture, "user");
    for (const field of COMPONENT_SOURCE_FIELDS) {
      expect(doc.share.get(field)).toBeInstanceOf(Y.Text);
    }
    expect(componentSourceToJSON(doc)).toEqual(componentSourceFixture);
  });

  it("converges after concurrent edits", () => {
    const a = createComponentSourceDoc(componentSourceFixture, "user");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    componentSourceDoc(a).text("js").insert(0, "export {};");
    componentSourceDoc(b).text("css").insert(0, ":host{}");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
    expect(componentSourceToJSON(a)).toEqual(componentSourceToJSON(b));
    expect(componentSourceToJSON(a)).toMatchObject({ js: "export {};" });
  });
});
