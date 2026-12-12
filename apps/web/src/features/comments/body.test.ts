import { CommentBody } from "@virta/schema";
import { expect, it } from "vitest";
import { deserialize, serialize, edit, format, plain, textRun } from "./body";

it("round-trips marked text, link, mention and image without parsing labels as markup", () => {
  const body = CommentBody.parse({
    nodes: [
      { type: "text", marks: ["bold", "italic", "code"], href: "https://virta.test", text: "<hi>" },
      { type: "mention", userId: crypto.randomUUID() },
      { type: "image", assetId: crypto.randomUUID() },
    ],
  });
  const runs = deserialize(body, () => "Ada", "[image]");
  expect(plain(runs)).toBe("<hi>@Ada[image]");
  expect(serialize(runs)).toEqual(body);
  expect(serialize(edit(runs, "<hi>@Ana[image]", 7)).nodes.map((n) => n.type)).toEqual([
    "text",
    "text",
    "image",
  ]);
});
it("styles a selection, toggles it off and rejects invalid links", () => {
  const range = { start: 1, end: 3 };
  const bold = format([textRun("abcd")], range, "bold");
  expect(serialize(bold).nodes[1]).toEqual({ type: "text", text: "bc", marks: ["bold"] });
  expect(serialize(format(bold, range, "bold")).nodes[1]).toMatchObject({ marks: [] });
  expect(() => serialize(format(bold, range, "link", "javascript:void(0)"))).toThrow();
});
