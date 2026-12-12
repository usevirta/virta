import { expect, it } from "vitest";
import * as Y from "yjs";
import { projectDoc } from "../ydoc";
import { editFontFace, readFontFaces } from "./font-ops";
import { emptyProject } from "./node-test-utils";

it("merges independent face edits and concurrent additions in a stable order", () => {
  const a = emptyProject();
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  editFontFace(a, id, "Tide", {}, "user");
  const b = projectDoc(new Y.Doc());
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  editFontFace(a, id, "Tide", { weight: 700 }, "user");
  editFontFace(b, id, "Tide", { style: "italic" }, "user");
  for (const peer of [a, b]) editFontFace(peer, crypto.randomUUID(), "Tide", {}, "user");
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const faces = readFontFaces(a);
  expect(faces).toEqual(readFontFaces(b));
  expect(faces[0]).toMatchObject({ id, weight: 700, style: "italic" });
  expect(new Set(faces.map((face) => face.order)).size).toBe(3);
});
