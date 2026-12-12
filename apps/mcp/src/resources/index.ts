import { registerBoardResources } from "./boards";
import { registerGuideResource } from "./guide";
import { registerLibraryResources } from "./libraries";
import { registerPageResources } from "./pages";
import { registerProjectResources } from "./projects";
import { registerTokenResources } from "./tokens";
import { registerWorkspaceResources } from "./workspaces";
import type { ToolRegistry } from "../tools/registry";
import type { Db } from "@virta/schema/db";

/**
 * Registers the resources of 12 · Resources. Templates
 * are matched in registration order, so the longer project templates come first.
 */
export function registerResources(registry: ToolRegistry, deps: { db: Db }): ToolRegistry {
  registerWorkspaceResources(registry, deps);
  registerBoardResources(registry);
  registerPageResources(registry, deps);
  registerGuideResource(registry, deps);
  registerTokenResources(registry);
  registerProjectResources(registry, deps);
  registerLibraryResources(registry, deps);
  return registry;
}
