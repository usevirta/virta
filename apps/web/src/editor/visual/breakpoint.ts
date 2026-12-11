import { breakpointMedia, mediaParams } from "@virta/render/managed-css";
import { defaultBreakpointOf, type BreakpointSettings } from "@virta/schema/ops";
import type { Breakpoint } from "@virta/schema";

/** The breakpoint visual edits write to, and how the Design tab names it. */
export type ActiveBreakpoint = {
  breakpoint: Breakpoint;
  /** The default breakpoint: edits write base rules, applying to every size. */
  base: boolean;
  /** `@media` params the edits go into (`(max-width: 768px)`); null for base rules. */
  media: string | null;
};

/**
 * The breakpoint whose styles a frame shows, which visual edits write to (04 · Visual editor:
 * active breakpoint = the frame's breakpoint). A frame bound to a breakpoint uses it. A frame with
 * a custom width uses the breakpoint whose `@media` block wins at that width (see
 * `breakpointMedia`): the narrowest narrower breakpoint at least as wide as the frame, else the
 * widest wider breakpoint at most as wide as it, else the default. Breakpoints sharing the
 * default's width have no media query of their own: they show, and write, the base rules.
 * Null only when the project has no breakpoint.
 */
export function activeBreakpoint(
  viewport: { breakpointId?: string | undefined; width: number },
  settings: BreakpointSettings,
): ActiveBreakpoint | null {
  const base = defaultBreakpointOf(settings);
  if (!base) return null;
  const managed = { ...settings, defaultBreakpointId: base.id };
  const baseline: ActiveBreakpoint = { breakpoint: base, base: true, media: null };
  const describe = (breakpoint: Breakpoint): ActiveBreakpoint => {
    if (breakpoint.id === base.id) return baseline;
    try {
      const condition = breakpointMedia(breakpoint.id, managed);
      return condition ? { breakpoint, base: false, media: mediaParams(condition) } : baseline;
    } catch {
      // No media query tells it from the default (same width): it shows the base rules.
      return baseline;
    }
  };
  const bound = settings.breakpoints.find((entry) => entry.id === viewport.breakpointId);
  if (bound) return describe(bound);

  const width = viewport.width;
  const others = settings.breakpoints.filter((entry) => entry.width !== base.width);
  const narrower = others
    .filter((entry) => entry.width < base.width && entry.width >= width)
    .sort((a, b) => a.width - b.width)[0];
  const wider = others
    .filter((entry) => entry.width > base.width && entry.width <= width)
    .sort((a, b) => b.width - a.width)[0];
  return describe(narrower ?? wider ?? base);
}
