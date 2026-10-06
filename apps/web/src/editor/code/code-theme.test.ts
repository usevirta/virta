import { describe, expect, it } from "vitest";
import { buildCodeTheme, codeThemeName, normalizeHex } from "./code-theme";

const LIGHT = {
  "--code-bg": "#F6F7F9",
  "--code-tag": "#5b3df5",
  "--code-attr": "#b54708",
  "--code-str": "#0f7a55",
  "--code-com": "#8a919c",
  "--code-kw": "#c21f6a",
  "--code-num": "#2470eb",
  "--code-hl": "#ece8fe",
  "--text": " #16191e",
  "--faint": "#959ca7",
  "--line": "rgba(0, 0, 0, 0.1)",
};

describe("code theme", () => {
  it("normalizes hex colors and rejects anything else", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex(" #5b3df5 ")).toBe("#5b3df5");
    expect(normalizeHex("rgba(0, 0, 0, 0.1)")).toBeNull();
    expect(normalizeHex(undefined)).toBeNull();
  });

  it("maps the --code-* tokens to syntax colors and the surfaces to editor colors", () => {
    const theme = buildCodeTheme(LIGHT, "light");
    expect(theme.base).toBe("vs");
    const color = (token: string) => theme.rules.find((rule) => rule.token === token)?.foreground;
    expect(color("tag")).toBe("5b3df5");
    expect(color("attribute.name")).toBe("b54708");
    expect(color("attribute.value")).toBe("0f7a55");
    expect(color("comment")).toBe("8a919c");
    expect(color("keyword")).toBe("c21f6a");
    expect(color("number")).toBe("2470eb");
    expect(theme.colors["editor.background"]).toBe("#f6f7f9");
    expect(theme.colors["editor.foreground"]).toBe("#16191e");
    expect(theme.colors["editor.lineHighlightBackground"]).toBe("#ece8fe66");
    // Non-hex tokens are left to the base theme.
    expect(theme.colors["editorIndentGuide.background1"]).toBeUndefined();
  });

  it("builds a dark theme on the dark base", () => {
    expect(buildCodeTheme({ "--code-bg": "#15181b" }, "dark")).toMatchObject({
      base: "vs-dark",
      colors: { "editor.background": "#15181b" },
    });
    expect(codeThemeName("dark")).toBe("virta-dark");
  });
});
