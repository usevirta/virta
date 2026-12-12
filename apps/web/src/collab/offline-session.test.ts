import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { clearOffline } from "./offline";
import { changeOfflineAccount, recall, remember } from "./offline-session";

vi.mock("./offline", () => ({ clearOffline: vi.fn() }));

function storage() {
  const values: Record<string, string> = {};
  return Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => {
      values[key] = value;
    },
    removeItem: (key: string) => {
      delete values[key];
    },
  });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("location", { pathname: "/login" });
});

afterEach(async () => {
  await changeOfflineAccount(null);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("clears the last user's replicas on an expired session outside the editor", async () => {
  remember("account", { id: "alice" });
  await changeOfflineAccount(null);
  expect(clearOffline).toHaveBeenCalledExactlyOnceWith("alice");
  expect(sessionStorage.getItem("virta:offline:account")).toBeNull();
});

it("preserves drafts on reauthentication and clears only the previous account on switch", async () => {
  await changeOfflineAccount({ id: "alice" });
  remember("project", "private");
  await changeOfflineAccount({ id: "alice" });
  expect(clearOffline).not.toHaveBeenCalled();
  await changeOfflineAccount({ id: "bob" });
  expect(clearOffline).toHaveBeenCalledExactlyOnceWith("alice");
  expect(recall("account", z.object({ id: z.string() }))).toBeUndefined();
  location.pathname = "/p/cart";
  expect(recall("account", z.object({ id: z.string() }))).toEqual({ id: "bob" });
  expect(recall("project", z.string())).toBeUndefined();
});
