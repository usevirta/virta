import { ConflictError } from "@virta/schema/errors";
import { ProposalInput } from "@virta/schema/ops";
import { createWireframeProposal } from "../../lib/wireframe-proposal";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";
import type { Db } from "@virta/schema/db";

export function registerWireframeWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "wireframe.generate",
      title: "Generate a wireframe proposal",
      description:
        "Supply one HTML/CSS page per wireframe.read screen key. Use side-by-side to add a proposal or replace with proposalId to overwrite it. Review unlinkedConnectorIds for missing data-wf markers.",
      permission: ["wireframe", "write", "lock"],
      annotations: writeHints(true),
      input: ProposalInput.extend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session }) => {
        const result = await createWireframeProposal(db, await session(projectId), input);
        if (result.status === "confirmation-required")
          throw new ConflictError(
            "This proposal contains detached pages. Use side-by-side to preserve edits or force: true to overwrite them.",
          );
        const { proposalId, label, pages, flowIds, unlinkedConnectorIds } = result;
        return jsonResult({ proposalId, label, pages, flowIds, unlinkedConnectorIds });
      },
    }),
  );
}
