import { isInternalLink } from "@virta/runtime/protocol";
import { slugify } from "@virta/tokens";

type Destination = { id: string; pageId: string; pageName: string };

/** Only an unambiguous board frame can be converted without a destination choice. */
export function matchLink<T extends Destination>(href: string, frames: readonly T[]): T | null {
  if (!isInternalLink(href)) return null;
  let segment: string;
  try {
    const path = href.trim().split(/[?#]/, 1)[0] ?? "";
    segment = decodeURIComponent(path.split("/").filter(Boolean).at(-1) ?? "").replace(
      /\.html?$/i,
      "",
    );
  } catch {
    return null;
  }
  if (!segment || segment === "." || segment === "..") return null;
  const byId = frames.filter((f) => f.pageId === segment);
  const slug = slugify(segment);
  const candidates = byId.length
    ? byId
    : frames.filter((f) => slug && slugify(f.pageName.replace(/\.html?$/i, "")) === slug);
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}
