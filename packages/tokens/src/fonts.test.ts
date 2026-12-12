import { expect, it } from "vitest";
import { generateFontFaces } from "./fonts";

it("resolves each weight in a family to its own font file", () => {
  const faces = [400, 700].map((weight) => ({
    id: String(weight),
    family: "Tide",
    style: "normal" as const,
    weight,
  }));
  const css = generateFontFaces(faces, (ref) => ref.replace("asset://", "/signed/"));
  expect(css.match(/@font-face/g)).toHaveLength(2);
  for (const { weight } of faces)
    expect(css).toContain(
      `font-family: "Tide"; src: url("/signed/${weight}"); font-weight: ${weight}`,
    );
});
