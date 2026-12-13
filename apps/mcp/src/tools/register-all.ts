import { registerResources } from "../resources";
import { registerReadTools } from "./read";
import { registerAssetTools } from "./write/asset";
import { registerBoardWrites } from "./write/board";
import { registerCommentWrites } from "./write/comment";
import { registerComponentWrites } from "./write/component";
import { registerExport } from "./write/export";
import { registerFlowWrites } from "./write/flow";
import { registerFrameWrites } from "./write/frame";
import { registerGit } from "./write/git";
import { registerLibraryWrites } from "./write/library";
import { registerNodeWrites } from "./write/node";
import { registerPageTools } from "./write/page";
import { registerPageStructure } from "./write/page-structure";
import { registerProjectWrites } from "./write/project";
import { registerSnapshotWrites } from "./write/snapshot";
import { registerTokenWrites } from "./write/tokens";
import { registerVersionWrites } from "./write/version";
import { registerWireframeWrites } from "./write/wireframe";
import type { ToolRegistry } from "./registry";
import type { AgentApi } from "../lib/agent-api";
import type { Db } from "@virta/schema/db";

/** Registers every tool and resource the server exposes. */
export function registerAll(registry: ToolRegistry, api: AgentApi & { db: Db }) {
  const { db } = api;
  registerReadTools(registry, api);
  registerBoardWrites(registry, { db });
  registerSnapshotWrites(registry, api);
  registerProjectWrites(registry, { db });
  registerNodeWrites(registry, { db });
  registerFrameWrites(registry, { db });
  registerFlowWrites(registry, { db });
  registerComponentWrites(registry, api);
  registerTokenWrites(registry, { db });
  registerAssetTools(registry, api);
  registerLibraryWrites(registry, api);
  registerExport(registry, api);
  registerGit(registry, api);
  registerVersionWrites(registry, api);
  registerWireframeWrites(registry, { db });
  registerCommentWrites(registry, api);
  registerPageStructure(registry, db);
  registerPageTools(registry, { db });
  registerResources(registry, { db });
}
