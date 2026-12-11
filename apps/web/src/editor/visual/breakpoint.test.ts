import { describe, expect, it } from "vitest";
import { activeBreakpoint } from "./breakpoint";

const SETTINGS = {
  breakpoints: [
    { id: "desktop", name: "Desktop", width: 1280 },
    { id: "tablet", name: "Tablet", width: 768 },
    { id: "mobile", name: "Mobile", width: 390 },
    { id: "wide", name: "Wide", width: 1920 },
  ],
  defaultBreakpointId: "desktop",
};

const idOf = (viewport: { breakpointId?: string; width: number }) =>
  activeBreakpoint(viewport, SETTINGS)?.breakpoint.id;

describe("activeBreakpoint", () => {
  it("uses the breakpoint a frame is bound to, with its media query", () => {
    expect(activeBreakpoint({ breakpointId: "tablet", width: 768 }, SETTINGS)).toEqual({
      breakpoint: SETTINGS.breakpoints[1],
      base: false,
      media: "(max-width: 768px)",
    });
    expect(activeBreakpoint({ breakpointId: "desktop", width: 1280 }, SETTINGS)).toMatchObject({
      base: true,
      media: null,
    });
    expect(activeBreakpoint({ breakpointId: "wide", width: 1920 }, SETTINGS)?.media).toBe(
      "(min-width: 1920px)",
    );
  });

  it.each([
    [1280, "desktop"],
    [1000, "desktop"],
    [768, "tablet"],
    [500, "tablet"],
    [390, "mobile"],
    [320, "mobile"],
    [1600, "desktop"],
    [1920, "wide"],
    [2560, "wide"],
  ])("gives a custom width of %ipx the breakpoint whose rules it shows: %s", (width, id) => {
    expect(idOf({ width })).toBe(id);
  });

  it("falls back to the default for an unknown breakpoint id", () => {
    expect(idOf({ breakpointId: "gone", width: 1280 })).toBe("desktop");
  });

  it("writes base rules for a breakpoint with the default's width", () => {
    const settings = {
      ...SETTINGS,
      breakpoints: [...SETTINGS.breakpoints, { id: "laptop", name: "Laptop", width: 1280 }],
    };
    expect(activeBreakpoint({ breakpointId: "laptop", width: 1280 }, settings)).toMatchObject({
      breakpoint: { id: "desktop" },
      base: true,
    });
  });

  it("is null without breakpoints", () => {
    expect(activeBreakpoint({ width: 800 }, { breakpoints: [], defaultBreakpointId: "" })).toBe(
      null,
    );
  });
});
