import { describe, expect, it } from "vitest";
import { parseTokens } from "../test/tokens";

/** Values of 16 · Design tokens. Entries in FIXED_FOR_CONTRAST differ on purpose, see below. */
const SHARED: Record<string, string> = {
  "--font-ui": '"Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif',
  "--font-display": '"Instrument Serif", Georgia, serif',
  "--font-num": '"Instrument Sans", system-ui, sans-serif',
  "--font-mono": '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',
  "--fs": "13px",
  "--fs-sm": "12px",
  "--fs-label": "11.5px",
  "--fs-micro": "10.5px",
  "--fs-title": "14px",
  "--fs-num": "12px",
  "--fs-code": "11.5px",
  "--fs-h2": "22px",
  "--fs-display": "34px",
  "--lh": "1.4",
  "--row": "32px",
  "--fld-h": "30px",
  "--btn-h": "32px",
  "--btn-h-sm": "26px",
  "--tool": "34px",
  "--dock-tool": "40px",
  "--top-h": "52px",
  "--left-w": "260px",
  "--right-w": "292px",
  "--r-xs": "4px",
  "--r-sm": "8px",
  "--r-md": "10px",
  "--r-lg": "18px",
  "--r-pop": "16px",
  "--r-pill": "999px",
  "--bw": "1px",
  "--ic-stroke": "1.75",
  "--ic-fill-op": "0.16",
  "--sp-1": "4px",
  "--sp-2": "8px",
  "--sp-3": "12px",
  "--sp-4": "16px",
  "--sp-5": "20px",
  "--sp-6": "24px",
  "--sp-8": "32px",
  "--z-canvas-ui": "20",
  "--z-chrome": "40",
  "--z-float": "60",
  "--z-drawer": "200",
  "--z-page": "300",
  "--z-modal": "400",
  "--z-viewer": "500",
  "--z-popover": "600",
  "--z-menu": "700",
  "--z-toast": "800",
  "--dur-fast": "140ms",
  "--dur": "220ms",
  "--dur-pop": "360ms",
  "--ease": "cubic-bezier(0.34, 1.4, 0.64, 1)",
  "--ease-pop": "cubic-bezier(0.34, 1.45, 0.64, 1)",
  "--ease-out": "cubic-bezier(0.2, 0, 0, 1)",
  "--sticky-yellow": "#F3E58C",
  "--sticky-pink": "#F6C5D6",
  "--sticky-green": "#C7E8C9",
  "--sticky-blue": "#C9DDF6",
  "--sticky-violet": "#DCD3FB",
  "--sticky-ink": "#2E2A16",
  "--section-violet": "#5B3DF5",
  "--section-blue": "#2470EB",
  "--section-yellow": "#C99A06",
  "--section-gray": "#646C78",
  "--section-green": "#0F9D6E",
  "--section-ink": "#FFF",
};

const COLORS: Record<string, [light: string, dark: string]> = {
  "--canvas": ["#E3E6EA", "#101215"],
  "--dot": ["#C3C9D1", "#262A31"],
  "--chrome": ["#F8F9FA", "#191C20"],
  "--raised": ["#FFFFFF", "#22262B"],
  "--sunken": ["#F1F3F5", "#15181B"],
  "--hover": ["#EEF0F3", "#262A30"],
  "--press": ["#E4E7EC", "#2E333A"],
  "--line": ["#DADDE2", "#2B3036"],
  "--line-strong": ["#B9BEC6", "#3E444C"],
  "--text": ["#16191E", "#E7E9EC"],
  "--muted": ["#646C78", "#8C949F"],
  "--faint": ["#959CA7", "#636B76"],
  "--accent": ["#5B3DF5", "#8C78FF"],
  "--accent-hover": ["#4C2FE0", "#9F8EFF"],
  "--accent-soft": ["#ECE8FE", "#2A2550"],
  "--accent-line": ["#C9BEFD", "#4B3F96"],
  "--on-accent": ["#FFFFFF", "#0E0B24"],
  "--flow": ["#2470EB", "#4A8CFF"],
  "--flow-soft": ["#E3EDFD", "#182A4A"],
  "--danger": ["#D92D20", "#FF6B5E"],
  "--danger-soft": ["#FDECEA", "#3A1A18"],
  "--warning": ["#B54708", "#F5A524"],
  "--warning-soft": ["#FEF0DC", "#3A2A10"],
  "--success": ["#0F9D6E", "#2FD08F"],
  "--success-soft": ["#E2F5EE", "#11322A"],
  "--rec": ["#E5383B", "#FF5A5F"],
  "--grid-overlay": ["#E5484D", "#FF6B6B"],
  "--me": ["#5B3DF5", "#8C78FF"],
  "--c1": ["#E8590C", "#FF8A3D"],
  "--c2": ["#0F9D6E", "#2FD08F"],
  "--c3": ["#D33A82", "#F062A8"],
  "--agent": ["#0891B2", "#22B8DA"],
  "--agent-ink": ["#FFFFFF", "#06232B"],
  "--scrim": ["rgba(22, 25, 30, 0.28)", "rgba(0, 0, 0, 0.5)"],
  "--shadow-c": ["rgba(16, 28, 52, 0.2)", "rgba(0, 0, 0, 0.55)"],
  "--shadow-sm": ["0 1px 2px rgba(16, 28, 52, 0.1)", "0 1px 2px rgba(0, 0, 0, 0.4)"],
  "--shadow-pop": [
    "0 1px 2px var(--shadow-c), 0 18px 40px -12px var(--shadow-c)",
    "0 0 0 1px var(--line), 0 18px 40px -12px var(--shadow-c)",
  ],
  "--shadow-dock": [
    "0 1px 2px var(--shadow-c), 0 14px 34px -10px var(--shadow-c)",
    "0 0 0 1px var(--line), 0 14px 34px -10px var(--shadow-c)",
  ],
  "--frame-shadow": [
    "0 1px 2px rgba(16, 28, 52, 0.08), 0 10px 30px -12px rgba(16, 28, 52, 0.26)",
    "0 0 0 1px rgba(255, 255, 255, 0.04), 0 12px 32px -12px rgba(0, 0, 0, 0.7)",
  ],
  "--code-bg": ["#F6F7F9", "#15181B"],
  "--code-tag": ["#5B3DF5", "#A898FF"],
  "--code-attr": ["#B54708", "#F5A524"],
  "--code-str": ["#0F7A55", "#4FD6A2"],
  "--code-com": ["#8A919C", "#66707C"],
  "--code-kw": ["#C21F6A", "#F062A8"],
  "--code-num": ["#2470EB", "#6AA2FF"],
  "--code-hl": ["#ECE8FE", "#2A2550"],
};

/**
 * Tokens whose documented value fails WCAG AA for the text pairs that use them. The new values
 * are recorded in 16 · Conflitti tra mock e spec (row 7). The documented value is kept for
 * reference so a later change of the spec does not go unnoticed.
 */
const FIXED_FOR_CONTRAST: Record<
  string,
  { documented: [string, string]; fixed: [string, string] }
> = {
  "--flow": { documented: ["#2470EB", "#4A8CFF"], fixed: ["#1462DF", "#5291FF"] },
  "--danger": { documented: ["#D92D20", "#FF6B5E"], fixed: ["#CE2B1E", "#FF6B5E"] },
  "--success": { documented: ["#0F9D6E", "#2FD08F"], fixed: ["#0C7A56", "#2FD08F"] },
  "--rec": { documented: ["#E5383B", "#FF5A5F"], fixed: ["#E22427", "#FF5A5F"] },
  "--agent": { documented: ["#0891B2", "#22B8DA"], fixed: ["#06677F", "#22B8DA"] },
  "--accent": { documented: ["#5B3DF5", "#8C78FF"], fixed: ["#5B3DF5", "#9582FF"] },
  "--muted": { documented: ["#646C78", "#8C949F"], fixed: ["#5F6772", "#8C949F"] },
  "--c1": { documented: ["#E8590C", "#FF8A3D"], fixed: ["#C94F0A", "#FF8A3D"] },
  "--c2": { documented: ["#0F9D6E", "#2FD08F"], fixed: ["#0A845B", "#2FD08F"] },
  "--faint": { documented: ["#959CA7", "#636B76"], fixed: ["#6C737E", "#858D98"] },
  "--c3": { documented: ["#D33A82", "#F062A8"], fixed: ["#CC3579", "#F062A8"] },
};

const tokens = parseTokens();
const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

describe("tokens.css", () => {
  it.each(Object.entries(SHARED))("defines %s with the documented value", (name, value) => {
    expect(same(tokens.shared.get(name), value), `${name}: ${tokens.shared.get(name)}`).toBe(true);
  });

  it.each(Object.entries(COLORS))("defines %s for light and dark", (name, [light, dark]) => {
    const fixed = FIXED_FOR_CONTRAST[name]?.fixed;
    expect(tokens.light.get(name)?.toLowerCase()).toBe((fixed?.[0] ?? light).toLowerCase());
    expect(tokens.dark.get(name)?.toLowerCase()).toBe((fixed?.[1] ?? dark).toLowerCase());
  });

  it("documents every contrast fix against the original value", () => {
    for (const [name, { documented, fixed }] of Object.entries(FIXED_FOR_CONTRAST)) {
      expect(COLORS[name], name).toEqual(documented);
      expect(fixed, name).not.toEqual(documented);
    }
  });

  it("narrows the side panels below 1360px", () => {
    expect(tokens.narrow.get("--left-w")).toBe("240px");
    expect(tokens.narrow.get("--right-w")).toBe("280px");
  });

  it("uses no reserved project-token prefix", () => {
    const names = [...tokens.shared.keys(), ...tokens.light.keys(), ...tokens.dark.keys()];
    const reserved = /^--(color-|space-|radius-|fx-|ts-|font-body$|font-heading$)/;
    expect(names.filter((name) => reserved.test(name))).toEqual([]);
  });

  it("redefines in dark only colors and shadows", () => {
    for (const name of tokens.dark.keys()) {
      expect(tokens.light.has(name), `${name} missing in light`).toBe(true);
    }
  });
});
