import { describe, expect, it } from "vitest";
import { prettyHtml } from "./instance-edit";

describe("prettyHtml", () => {
  it("puts one element per line, indented, keeping text-only elements whole", () => {
    expect(
      prettyHtml(
        '<button class="btn" data-vid="a1b2c3d4"><span data-vid="b1b2c3d4">Place order</span><img src="x.png"><i></i>Go</button>',
      ),
    ).toBe(
      [
        '<button class="btn" data-vid="a1b2c3d4">',
        '  <span data-vid="b1b2c3d4">Place order</span>',
        '  <img src="x.png">',
        "  <i></i>",
        "  Go",
        "</button>",
      ].join("\n"),
    );
  });
});
