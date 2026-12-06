/*
 * Conversion between CSS color strings (what variables store) and DTCG 2025.10 color values
 * (`{ colorSpace, components, alpha?, hex? }`). Components are read first; `hex` is only a
 * fallback for spaces Virta cannot express.
 */

export type DtcgColor = {
  colorSpace: string;
  components: (number | "none")[];
  alpha?: number;
  hex?: string;
};

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const HEX6 = /^#[0-9a-f]{6}$/i;
const FUNCTION = /^([a-z-]+)\(\s*([^()]*?)\s*\)$/i;
/** Predefined spaces of CSS `color()` that DTCG names the same way. */
const PREDEFINED = new Set([
  "srgb",
  "srgb-linear",
  "display-p3",
  "a98-rgb",
  "prophoto-rgb",
  "rec2020",
  "xyz-d50",
  "xyz-d65",
]);
const FUNCTIONAL = new Set(["lab", "lch", "oklab", "oklch"]);

function hex2(value: number): string {
  return Math.round(Math.min(1, Math.max(0, value)) * 255)
    .toString(16)
    .padStart(2, "0");
}

function round(value: number): number {
  return Number(value.toFixed(6));
}

/** A number, or a percentage scaled by `scale` per 100%; undefined for anything else (`none`, units). */
function amount(text: string, scale: number): number | undefined {
  if (NUM.test(text)) return Number(text);
  if (text.endsWith("%") && NUM.test(text.slice(0, -1)))
    return (Number(text.slice(0, -1)) / 100) * scale;
  return undefined;
}

/** Hue brought into 0 <= h < 360. */
function normalizeHue(value: number): number {
  return round(((value % 360) + 360) % 360);
}

function hue(text: string): number | undefined {
  const value = amount(text.replace(/deg$/i, ""), 360);
  return value === undefined ? undefined : normalizeHue(value);
}

function alphaOf(text: string | undefined): number | undefined {
  if (text === undefined) return 1;
  const value = amount(text, 1);
  return value === undefined ? undefined : Math.min(1, Math.max(0, value));
}

function withAlpha(color: Omit<DtcgColor, "alpha">, alpha: number): DtcgColor {
  return alpha < 1 ? { ...color, alpha: round(alpha) } : color;
}

function fromHex(text: string): DtcgColor | undefined {
  const digits = text.slice(1);
  if (![3, 4, 6, 8].includes(digits.length) || !/^[0-9a-f]+$/i.test(digits)) return undefined;
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join("") : digits;
  const bytes = [0, 2, 4, 6].map((i) =>
    full.length > i ? parseInt(full.slice(i, i + 2), 16) : 255,
  );
  const [r, g, b, a] = bytes as [number, number, number, number];
  return withAlpha(
    {
      colorSpace: "srgb",
      components: [r / 255, g / 255, b / 255].map(round),
      hex: `#${full.slice(0, 6).toLowerCase()}`,
    },
    a / 255,
  );
}

/** DTCG color of a CSS color string (hex, `rgb()`, `hsl()`, `lab()`, `lch()`, `oklab()`, `oklch()`, `color()`); undefined for named colors and anything else. */
export function cssToDtcgColor(css: string): DtcgColor | undefined {
  const text = css.trim();
  if (text.startsWith("#")) return fromHex(text);
  const match = FUNCTION.exec(text);
  if (!match) return undefined;
  const name = match[1]!.toLowerCase();
  let main = match[2]!;
  let alphaText: string | undefined;
  if (main.includes("/")) {
    const [head, tail, extra] = main.split("/").map((p) => p.trim());
    if (extra !== undefined || head === undefined) return undefined;
    main = head;
    alphaText = tail;
  }
  const parts = main.split(/[\s,]+/).filter(Boolean);
  if (alphaText === undefined && parts.length === 4 && name !== "color") alphaText = parts.pop();
  const alpha = alphaOf(alphaText);
  if (alpha === undefined) return undefined;
  if (name === "color") {
    const space = parts.shift()?.toLowerCase();
    if (space === undefined || parts.length !== 3) return undefined;
    const mapped = space === "xyz" ? "xyz-d65" : space;
    if (!PREDEFINED.has(mapped)) return undefined;
    const components = parts.map((p) => amount(p, 1));
    if (components.some((c) => c === undefined)) return undefined;
    return withAlpha({ colorSpace: mapped, components: components as number[] }, alpha);
  }
  if (parts.length !== 3) return undefined;
  const [a, b, c] = parts as [string, string, string];
  if (name === "rgb" || name === "rgba") {
    const rgb = [a, b, c].map((p) => amount(p, 255));
    if (rgb.some((v) => v === undefined)) return undefined;
    const components = (rgb as number[]).map((v) => round(v / 255));
    const hex = `#${components.map(hex2).join("")}`;
    return withAlpha({ colorSpace: "srgb", components, hex }, alpha);
  }
  if (name === "hsl" || name === "hsla") {
    const h = hue(a);
    const s = amount(b, 100);
    const l = amount(c, 100);
    if (h === undefined || s === undefined || l === undefined) return undefined;
    return withAlpha({ colorSpace: "hsl", components: [h, s, l] }, alpha);
  }
  if (FUNCTIONAL.has(name)) {
    const lightness = amount(a, name.startsWith("ok") ? 1 : 100);
    const second = NUM.test(b) ? Number(b) : undefined;
    const third = name.endsWith("ch") ? hue(c) : NUM.test(c) ? Number(c) : undefined;
    if (lightness === undefined || second === undefined || third === undefined) return undefined;
    return withAlpha({ colorSpace: name, components: [lightness, second, third] }, alpha);
  }
  return undefined;
}

function channel(value: unknown): string | undefined {
  if (value === "none") return "none";
  return typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function hwbToRgb(h: number, w: number, b: number): [number, number, number] {
  if (w + b >= 1) {
    const gray = w / (w + b);
    return [gray, gray, gray];
  }
  return hslToRgb(((h % 360) + 360) % 360, 1, 0.5).map((c) => c * (1 - w - b) + w) as [
    number,
    number,
    number,
  ];
}

function fromComponents(space: string, components: unknown[], alpha: number): string | undefined {
  const tail = alpha < 1 ? ` / ${alpha}` : "";
  // `none` is a missing component, which CSS Color 4 treats as 0 when the color is converted.
  const numbers = components.map((c) =>
    c === "none" ? 0 : typeof c === "number" && Number.isFinite(c) ? c : undefined,
  );
  if (space === "srgb") {
    if (numbers.some((n) => n === undefined)) return undefined;
    return `#${(numbers as number[]).map(hex2).join("")}${alpha < 1 ? hex2(alpha) : ""}`;
  }
  if (space === "hsl") {
    if (numbers.some((n) => n === undefined)) return undefined;
    const [h, s, l] = numbers as [number, number, number];
    return `hsl(${normalizeHue(h)} ${s}% ${l}%${tail})`;
  }
  if (space === "hwb") {
    if (numbers.some((n) => n === undefined)) return undefined;
    const [h, w, b] = numbers as [number, number, number];
    return `#${hwbToRgb(h, w / 100, b / 100)
      .map(hex2)
      .join("")}${alpha < 1 ? hex2(alpha) : ""}`;
  }
  const parts = components.map(channel);
  if (parts.some((p) => p === undefined)) return undefined;
  if (space === "lch" || space === "oklch") {
    const raw = components[2];
    if (typeof raw === "number") parts[2] = String(normalizeHue(raw));
  }
  if (PREDEFINED.has(space)) return `color(${space} ${parts.join(" ")}${tail})`;
  if (FUNCTIONAL.has(space)) return `${space}(${parts.join(" ")}${tail})`;
  return undefined;
}

/** CSS color of a DTCG color value (an object); undefined when it is malformed or its space is unsupported without a usable `hex`. */
export function dtcgColorToCss(value: Record<string, unknown>): string | undefined {
  const alpha = value.alpha === undefined ? 1 : value.alpha;
  if (typeof alpha !== "number" || !Number.isFinite(alpha)) return undefined;
  const clamped = Math.min(1, Math.max(0, alpha));
  const { colorSpace, components, hex } = value;
  if (typeof colorSpace === "string" && Array.isArray(components) && components.length === 3) {
    const css = fromComponents(colorSpace, components as unknown[], clamped);
    if (css !== undefined) return css;
  }
  if (typeof hex === "string" && HEX6.test(hex))
    return clamped < 1 ? `${hex}${hex2(clamped)}` : hex;
  return undefined;
}
