import { ManagedCssError, readDeclarations, type ManagedBreakpoints } from "./read";
import { setDeclarations } from "./write";
import type { TextEdit } from "@virta/schema/vid";
/** Managed declarations in a master's CSS; none when it does not parse (written by hand). */
function masterDeclarations(
  css: string,
  vid: string,
  breakpoint: string,
  breakpoints: ManagedBreakpoints,
): Record<string, string> {
  try {
    return readDeclarations(css, vid, breakpoint, breakpoints);
  } catch (error) {
    if (error instanceof ManagedCssError) return {};
    throw error;
  }
}

export function copyDetachedStyles(
  css: string,
  masterCss: string,
  managed: readonly { from: string; to: string }[],
  hostVid: string,
  breakpoints: ManagedBreakpoints,
) {
  const edits: TextEdit[][] = [];
  for (const { from, to } of managed) {
    for (const breakpoint of breakpoints.breakpoints) {
      const master = masterDeclarations(masterCss, from, breakpoint.id, breakpoints);
      const own = to === hostVid ? readDeclarations(css, to, breakpoint.id, breakpoints) : {};
      const decls = Object.fromEntries(
        Object.entries(master).filter(([property]) => own[property] === undefined),
      );
      if (Object.keys(decls).length === 0) continue;
      const cloned = setDeclarations(
        css,
        { vid: to, breakpoint: breakpoint.id, decls },
        breakpoints,
      );
      edits.push(cloned.edits);
      css = cloned.css;
    }
  }
  return { css, edits };
}
