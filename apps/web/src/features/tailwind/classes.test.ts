import { expect, it } from "vitest";
import { extractClasses } from "./classes";

it("unions page and nested component template classes using HTML attribute semantics", () => {
  expect(
    extractClasses([
      '<p CLASS="p-4 bg-blue-500">class="ignored"</p><!-- class="comment" -->',
      "<template><i class='p-4&#32;hover:text-[red]'></i></template><b class=flex></b>",
    ]),
  ).toEqual(["bg-blue-500", "flex", "hover:text-[red]", "p-4"]);
});
