const KEY = "virta.lastWorkspace";

/** Slug of the workspace opened last, or null when none is remembered or storage is unavailable. */
export function readLastWorkspace(): string | null {
  try {
    return globalThis.localStorage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeLastWorkspace(slug: string): void {
  try {
    globalThis.localStorage?.setItem(KEY, slug);
  } catch {
    // Storage can be blocked; the next visit then opens the first workspace.
  }
}
