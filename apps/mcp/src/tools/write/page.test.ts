import { expect, it } from "vitest";
import { ToolRegistry } from "../registry";
import { registerPageTools } from "./page";
import { registerPageStructure } from "./page-structure";
import type { Db } from "@virta/schema/db";

it("accepts an optional boolean allowFrames with the existing metadata write scope", () => {
  const registry = new ToolRegistry();
  registerPageStructure(registry, {} as Db);
  const name = "page.updateMeta";
  const update = { method: "tools/call", params: { name } };
  expect(registry.missingScope(update, ["read"])).toBe("write");
  expect(registry.missingScope(update, ["read", "write"])).toBeNull();
  const input = registry.list().find((tool) => tool.name === name)!.input;
  const target = { projectId: "00000000-0000-4000-8000-000000000001", pageId: "page00000001" };
  expect(input.parse(target)).toEqual(target);
  for (const allowFrames of [true, false])
    expect(input.parse({ ...target, allowFrames })).toEqual({ ...target, allowFrames });
  expect(input.safeParse({ ...target, allowFrames: "true" }).success).toBe(false);
});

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
