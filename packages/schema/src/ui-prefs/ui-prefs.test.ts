import { describe, expect, it } from "vitest";
import { DEFAULT_UI_PREFS, readUiPrefs, UiPrefs, UiPrefsPatch } from "./index";

describe("UiPrefs", () => {
  it("accepts the documented values only", () => {
    expect(UiPrefs.safeParse({ mode: "focus", theme: "dark" }).success).toBe(true);
    expect(UiPrefs.safeParse({ mode: "zen", theme: "dark" }).success).toBe(false);
    expect(UiPrefs.safeParse({ mode: "classic", theme: "sepia" }).success).toBe(false);
  });

  it("patch needs at least one known field and rejects extra keys", () => {
    expect(UiPrefsPatch.safeParse({ mode: "focus" }).success).toBe(true);
    expect(UiPrefsPatch.safeParse({ theme: "system" }).success).toBe(true);
    expect(UiPrefsPatch.safeParse({}).success).toBe(false);
    expect(UiPrefsPatch.safeParse({ mode: "focus", extra: 1 }).success).toBe(false);
  });

  it("keeps home choices independently of invalid fields", () => {
    expect(UiPrefsPatch.safeParse({ projectSort: "created", projectView: "list" }).success).toBe(
      true,
    );
    expect(UiPrefsPatch.safeParse({ projectSort: "updated" }).success).toBe(false);
    expect(readUiPrefs({ projectView: "grid", projectSort: "bad" })).toEqual({
      ...DEFAULT_UI_PREFS,
      projectView: "grid",
    });
  });

  it("reads stored values leniently", () => {
    expect(readUiPrefs(null)).toBeNull();
    expect(readUiPrefs("focus")).toBeNull();
    expect(readUiPrefs({ mode: "focus", theme: "dark", later: true })).toEqual({
      mode: "focus",
      theme: "dark",
    });
    expect(readUiPrefs({ mode: "zen" })).toEqual(DEFAULT_UI_PREFS);
  });
});
