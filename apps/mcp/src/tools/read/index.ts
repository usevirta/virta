import { registerAssetReads } from "./asset";
import { registerBoardTools } from "./board";
import { registerCommentReads } from "./comment";
import { registerComponentTools } from "./component";
import { registerFlowTools } from "./flow";
import { registerLibraryReads } from "./library";
import { registerPageReads } from "./page";
import { registerProjectTools } from "./project";
import { registerRenderTools } from "./render";
import { registerSnapshotTools } from "./snapshot";
import { registerTokenTools } from "./tokens";
import { registerVersionReads } from "./version";
import { registerWireframeRead } from "./wireframe";
import { registerWorkspaceTools } from "./workspace";
import type { AgentApi } from "../../lib/agent-api";
import type { ToolRegistry } from "../registry";
import type { Db } from "@virta/schema/db";

/** Registers the read tools of 12 · Tools. */
export function registerReadTools(
  registry: ToolRegistry,
  deps: AgentApi & { db: Db },
): ToolRegistry {
  registerLibraryReads(registry, deps);
  registerWorkspaceTools(registry, deps);
  registerProjectTools(registry, deps);
  registerBoardTools(registry);
  registerFlowTools(registry);
  registerTokenTools(registry);
  registerComponentTools(registry, deps);
  registerSnapshotTools(registry);
  registerAssetReads(registry, deps);
  registerCommentReads(registry, deps);
  registerPageReads(registry, deps);
  registerRenderTools(registry, deps);
  registerVersionReads(registry, deps);
  registerWireframeRead(registry, deps);
  return registry;
}
