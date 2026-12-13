import { z } from "zod";

export const UI_MODES = ["classic", "focus"] as const;
export type UiMode = (typeof UI_MODES)[number];

export const UI_THEMES = ["light", "dark", "system"] as const;
export type UiTheme = (typeof UI_THEMES)[number];

/** Interface preferences saved per user in `users.ui_prefs` (16 · Classic and Focus modes). */
export const UiPrefs = z.object({
  projectSort: z.enum(["edited", "name", "created"]).optional(),
  projectView: z.enum(["grid", "list"]).optional(),
  mode: z.enum(UI_MODES),
  theme: z.enum(UI_THEMES),
});
export type UiPrefs = z.infer<typeof UiPrefs>;

/** What a new user starts with: Classic, theme following the operating system. */
export const DEFAULT_UI_PREFS: UiPrefs = { mode: "classic", theme: "system" };

/** Body of `PATCH /me/preferences`: any subset of the preferences, at least one field. */
export const UiPrefsPatch = UiPrefs.partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "At least one preference is required",
  });
export type UiPrefsPatch = z.infer<typeof UiPrefsPatch>;

/**
 * Reads a stored value leniently: unknown keys are dropped, and a value with an invalid or
 * missing field (written by a newer or older release) falls back to the default for that field.
 */
export function readUiPrefs(value: unknown): UiPrefs | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const mode = z.enum(UI_MODES).safeParse(record["mode"]);
  const theme = z.enum(UI_THEMES).safeParse(record["theme"]);
  const sort = UiPrefs.shape.projectSort.safeParse(record["projectSort"]);
  const view = UiPrefs.shape.projectView.safeParse(record["projectView"]);
  return {
    ...(sort.success && sort.data ? { projectSort: sort.data } : {}),
    ...(view.success && view.data ? { projectView: view.data } : {}),
    mode: mode.success ? mode.data : DEFAULT_UI_PREFS.mode,
    theme: theme.success ? theme.data : DEFAULT_UI_PREFS.theme,
  };
}
