import { describe, expect, it } from "vitest";
import { parseTokens, resolveToken, type TokenMap } from "../test/tokens";

type Rgb = [number, number, number];

function toRgb(hex: string): Rgb {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((index) => Number.parseInt(value.slice(index, index + 2), 16)) as Rgb;
}

function mix(foreground: Rgb, background: Rgb, alpha: number): Rgb {
  return foreground.map((channel, index) =>
    Math.round(channel * alpha + (background[index] ?? 0) * (1 - alpha)),
  ) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** A color, or a token blended over another token (the translucent agent badge). */
type Color = string | { token: string; alpha: number; over: string };

function resolve(map: TokenMap, color: Color): Rgb {
  if (typeof color === "string") return toRgb(resolveToken(map, color));
  return mix(
    toRgb(resolveToken(map, color.token)),
    toRgb(resolveToken(map, color.over)),
    color.alpha,
  );
}

const AGENT_BADGE = (over: string): Color => ({ token: "--agent", alpha: 0.16, over });

/** [foreground, background, where it is used] for text (4.5:1). */
const TEXT_PAIRS: [Color, Color, string][] = [
  ["--text", "--chrome", "body on panels"],
  ["--text", "--raised", "body on cards"],
  ["--text", "--sunken", "input text"],
  ["--text", "--hover", "active tab and segmented"],
  ["--text", "--accent-soft", "selected row"],
  ["--muted", "--chrome", "labels on panels"],
  ["--muted", "--raised", "labels on cards"],
  ["--muted", "--sunken", "labels on fields"],
  ["--muted", "--hover", "neutral badge, inactive tab"],
  ["--accent", "--chrome", "links"],
  ["--accent", "--raised", "soft button on cards, active tool"],
  ["--accent", "--accent-soft", "accent badge, soft button, selected icon"],
  ["--on-accent", "--accent", "primary button, solid badge, count"],
  ["--on-accent", "--accent-hover", "primary button hover"],
  ["--flow", "--flow-soft", "flow badge"],
  ["--danger", "--danger-soft", "danger badge"],
  ["--danger", "--raised", "danger menu item"],
  ["--danger", "--hover", "danger menu item hover"],
  ["--warning", "--warning-soft", "warning badge"],
  ["--success", "--success-soft", "success badge"],
  ["--agent", AGENT_BADGE("--raised"), "agent badge on cards"],
  ["--agent", AGENT_BADGE("--chrome"), "agent badge on panels"],
  ["--agent-ink", "--agent", "agent avatar"],
  ["--on-solid", "--danger", "danger button"],
  ["--on-solid", "--flow", "flow button"],
  ["--on-solid", "--rec", "record button"],
  ["--chrome", "--text", "toast and tooltip"],
  ["--accent-soft", "--text", "toast action"],
  ["--code-str", "--code-bg", "code strings"],
];

/** Non-text parts that carry meaning (3:1). */
const COMPONENT_PAIRS: [Color, Color, string][] = [
  ["--accent", "--chrome", "focus outline"],
  ["--accent", "--raised", "focus outline on cards"],
  ["--muted", "--raised", "checkbox border"],
  ["--accent", "--sunken", "focused input border"],
];

const tokens = parseTokens();
const themes = {
  light: { ...Object.fromEntries(tokens.shared), ...Object.fromEntries(tokens.light) },
  dark: {
    ...Object.fromEntries(tokens.shared),
    ...Object.fromEntries(tokens.light),
    ...Object.fromEntries(tokens.dark),
  },
} as const;

function check(theme: "light" | "dark", pairs: [Color, Color, string][], minimum: number) {
  const map: TokenMap = new Map(Object.entries(themes[theme]));
  const failures = pairs
    .map(([foreground, background, use]) => ({
      use,
      ratio: contrast(resolve(map, foreground), resolve(map, background)),
    }))
    .filter(({ ratio }) => ratio < minimum)
    .map(({ use, ratio }) => `${use}: ${ratio.toFixed(2)}`);
  return failures;
}

describe("WCAG AA contrast of token pairs", () => {
  it.each(["light", "dark"] as const)("text pairs reach 4.5:1 in %s", (theme) => {
    expect(check(theme, TEXT_PAIRS, 4.5)).toEqual([]);
  });

  it.each(["light", "dark"] as const)("component parts reach 3:1 in %s", (theme) => {
    expect(check(theme, COMPONENT_PAIRS, 3)).toEqual([]);
  });

  it("matches the reference ratios", () => {
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
  });
});
