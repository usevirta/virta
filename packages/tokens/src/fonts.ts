import type { FontFace } from "@virta/schema";

type Face = Pick<FontFace, "family" | "weight" | "style"> & { id: string };

export function generateFontFaces(
  families: readonly Face[],
  resolver: (reference: string) => string | undefined,
): string {
  return families
    .flatMap(({ id, family, weight, style }) => {
      const url = resolver(`asset://${id}`);
      if (!url) return [];
      return [
        `@font-face { font-family: ${JSON.stringify(family)}; src: url(${JSON.stringify(url)}); font-weight: ${weight}; font-style: ${style}; font-display: swap; }`,
      ];
    })
    .join("\n");
}
