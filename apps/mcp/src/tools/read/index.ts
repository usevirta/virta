import { registerBoardTools } from "./board";
import { registerComponentTools } from "./component";
import { registerFlowTools } from "./flow";
import { registerProjectTools } from "./project";
import { registerSnapshotTools } from "./snapshot";
import { registerTokenTools } from "./tokens";
import type { ToolRegistry } from "../registry";
import type { Db } from "@virta/schema/db";

/** Registers the read tools of 12 · Tools: project, board, flows, tokens, components, snapshots. */
export function registerReadTools(registry: ToolRegistry, deps: { db: Db }): ToolRegistry {
  registerProjectTools(registry, deps);
  registerBoardTools(registry);
  registerFlowTools(registry);
  registerTokenTools(registry);
  registerComponentTools(registry, deps);
  registerSnapshotTools(registry);
  return registry;
}
