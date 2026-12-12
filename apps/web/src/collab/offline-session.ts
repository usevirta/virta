import { clearOffline } from "./offline";
import type { z } from "zod";

// Only the editor's bootstrap metadata, in this tab, for network failures on reload.
// Never cache credentials or use this fallback on an HTTP error.
const prefix = "virta:offline:";
export function remember(key: string, value: unknown) {
  try {
    if (value === undefined) sessionStorage.removeItem(prefix + key);
    else sessionStorage.setItem(prefix + key, JSON.stringify(value));
  } catch {
    // Private browsing can disable storage.
  }
}

export function recall<T>(key: string, schema: z.ZodType<T>) {
  try {
    if (!location.pathname.startsWith("/p/")) return;
    return schema.safeParse(JSON.parse(sessionStorage.getItem(prefix + key) ?? "null")).data;
  } catch {
    return undefined;
  }
}

export function forgetSession() {
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {
    // Storage unavailable.
  }
}

// IndexedDB outlives a tab. Keep only the owner id across browser sessions.
const ownerKey = prefix + "owner";
let owner: string | null = null;

export async function changeOfflineAccount(account: { id: string } | null) {
  let previous = owner;
  try {
    previous ??= localStorage.getItem(ownerKey);
    if (account) localStorage.setItem(ownerKey, account.id);
    else localStorage.removeItem(ownerKey);
  } catch {
    // The in-memory owner still covers account changes in this window.
  }
  try {
    // Also cover sessions saved before the persistent owner was introduced.
    const cached: unknown = JSON.parse(sessionStorage.getItem(prefix + "account") ?? "null");
    if (cached && typeof cached === "object" && "id" in cached && typeof cached.id === "string")
      previous ??= cached.id;
  } catch {
    // Session storage is optional.
  }
  owner = account?.id ?? null;
  if (!account || previous !== account.id) forgetSession();
  if (account) remember("account", account);
  if (previous && previous !== owner) await clearOffline(previous);
}
