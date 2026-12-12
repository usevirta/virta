import { AssetId } from "../doc/ids";
import { byOrderThenId, FontFace } from "../doc/library";
import { keysBetween, zTag } from "./z-order";
import type { DocOrigin, ProjectDocAccessor } from "../ydoc";

export function readFontFaces(project: ProjectDocAccessor) {
  const fonts = project.library.record("fonts");
  return (fonts?.ids() ?? [])
    .flatMap((id) => {
      const face = FontFace.safeParse(fonts?.get(id));
      return face.success && AssetId.safeParse(id).success ? [{ id, ...face.data }] : [];
    })
    .sort(byOrderThenId);
}

export function editFontFace(
  project: ProjectDocAccessor,
  assetId: string,
  initialFamily: string,
  patch: Partial<Omit<FontFace, "order">>,
  origin: DocOrigin,
) {
  const id = AssetId.parse(assetId);
  const fonts = project.library.record("fonts");
  if (!fonts) return;
  const entry = fonts.at(id);
  if (entry) {
    entry.update(FontFace.omit({ order: true }).partial().parse(patch), origin);
  } else {
    const last = readFontFaces(project).at(-1)?.order ?? "";
    fonts.set(
      id,
      FontFace.parse({
        family: initialFamily,
        weight: 400,
        style: "normal",
        order: keysBetween(last, null, 1, zTag(project.doc))[0],
        ...patch,
      }),
      origin,
    );
  }
}

export function defaultFontFamily(filename: string): string {
  return (
    filename
      .replace(/\.[^.]*$/, "")
      .replace(/[^\p{L}\p{N} _.-]/gu, " ")
      .trim()
      .slice(0, 128) || "Font"
  );
}

export function setDefaultFont(
  project: ProjectDocAccessor,
  family: string | null,
  origin: DocOrigin,
) {
  const settings = project.meta.object("settings");
  if (!settings) return false;
  settings.set(
    "defaultFont",
    family === null ? undefined : FontFace.shape.family.parse(family),
    origin,
  );
  return true;
}
