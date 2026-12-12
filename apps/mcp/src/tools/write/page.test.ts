import { expect, it } from "vitest";
import { ToolRegistry } from "../registry";
import { registerPageTools } from "./page";
import type { Db } from "@virta/schema/db";

it("challenges for both page.update scopes before dispatch", () => {
  const registry = new ToolRegistry();
  registerPageTools(registry, { db: {} as Db });
  const update = { method: "tools/call", params: { name: "page.update" } };
  expect(registry.missingScope(update, ["read", "write"])).toBe("lock");
  expect(registry.missingScope(update, ["read", "lock"])).toBe("write");
  expect(registry.missingScope(update, ["read", "write", "lock"])).toBeNull();
  const create = { method: "tools/call", params: { name: "page.create" } };
  expect(registry.missingScope(create, ["read", "write"])).toBeNull();
});
