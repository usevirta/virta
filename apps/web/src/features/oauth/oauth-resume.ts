const KEY = "virta.oauthResume";
/** A consent left for signing in is resumed only while its request can still be approved. */
const TTL_MS = 10 * 60 * 1000;

/**
 * The consent screen of an MCP client authorization, remembered while the user signs in (the
 * sign-in link may open in another tab). Holds only the opaque request id: it grants nothing.
 */
export function rememberOAuthResume(path: string, now = Date.now()): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ path, until: now + TTL_MS }));
  } catch {
    // Storage can be blocked: the user then starts the connection again from the agent.
  }
}

export function readOAuthResume(now = Date.now()): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { path?: unknown; until?: unknown };
    if (
      typeof value.path !== "string" ||
      !value.path.startsWith("/oauth/consent?") ||
      typeof value.until !== "number" ||
      value.until <= now
    ) {
      return null;
    }
    return value.path;
  } catch {
    return null;
  }
}

export function clearOAuthResume(): void {
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}
