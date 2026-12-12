import { createHash } from "node:crypto";
import { NodeId } from "@virta/schema";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import {
  adoptWireframeProposal,
  locateWireframe,
  proposalDeletionReview,
  ProposalInput,
} from "@virta/schema/ops";
import * as Y from "yjs";
import { z } from "zod";
import { createWireframeProposal } from "../../lib/wireframe-proposal";
import { jsonResult, ProjectIdInput } from "../read/common";
import { assertSourceSize, ownsSource } from "../read/sources";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, writeHints } from "./common";
import { inSequence, whileLocked } from "./page";
import { registerWireframeEdits } from "./wireframe-edit";
import type { AgentSession } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";

export function registerWireframeWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registerWireframeEdits(registry, db);
  registry.register(
    defineTool({
      name: "wireframe.adopt",
      title: "Adopt a wireframe proposal",
      description:
        "Choose the active proposal to keep. Adopt archives alternatives. Discard deletes the other active proposals and their pages. With multiple choices, review the returned alternatives with the user before retrying with confirm=true and reviewId. This requires lock.",
      permission: ["wireframe", "write"],
      annotations: writeHints(true),
      input: adoption,
      handler: async (input, { session }) => {
        const agent = await session(input.projectId);
        return inSequence(agent, () => adopt(db, agent, input));
      },
    }),
  );
  registry.register(
    defineTool({
      name: "wireframe.generate",
      title: "Generate a wireframe proposal",
      description:
        "Supply one HTML/CSS page per wireframe.read screen key. Use side-by-side to add a proposal or replace with proposalId to overwrite it. Confirm detached edits before setting force=true. Review unlinkedConnectorIds for missing data-wf markers.",
      permission: ["wireframe", "write", "lock"],
      annotations: writeHints(true),
      input: ProposalInput.extend({ projectId: ProjectIdInput }).refine(
        ({ pages }) => pages.every((page) => page.html.trim().length > 0),
        { path: ["pages"], message: "Supply HTML for each screen" },
      ),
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

const adoption = z.strictObject({
  projectId: ProjectIdInput,
  sectionId: NodeId,
  proposalId: z.string(),
  action: z.enum(["adopt", "discard"]),
  confirm: z.boolean().optional(),
  reviewId: z.string().optional(),
});

async function adopt(
  db: Db,
  agent: AgentSession,
  { sectionId, proposalId, action, confirm, reviewId }: z.output<typeof adoption>,
) {
  const live = await assertWrite(db, agent);
  if (!live.scopes.includes("wireframe")) throw new ForbiddenError();
  const root = await agent.project();
  const {
    boardId,
    meta: { proposals },
  } = locateWireframe(root, sectionId);
  const active = proposals.filter((p) => p.status === "active");
  if (!active.some((p) => p.id === proposalId))
    throw new ConflictError("Proposal is no longer active");
  const deleting = action === "discard";
  if (deleting && active.length === 1) throw new ConflictError("No active alternatives to discard");
  const review = deleting ? proposalDeletionReview(root, proposals, proposalId) : undefined;
  const apply = async (assertLock?: () => Promise<void>) => {
    const sources: Y.Doc[] = [];
    if (review) {
      for (const id of review.sources) {
        if (!(await ownsSource(db, agent, "page", id)))
          throw new NotFoundError("Page source not found");
        await assertSourceSize(db, "page", id);
        sources.push(await agent.doc(id));
      }
    }
    return changeProject(
      db,
      agent,
      (project, role) => {
        if (active.length > 1) {
          const hash = createHash("sha256").update(
            JSON.stringify([sectionId, proposalId, action, proposals, review?.revision]),
          );
          for (const source of sources) hash.update(Y.encodeSnapshot(Y.snapshot(source)));
          const current = hash.digest("hex");
          if (!confirm || reviewId !== current)
            throw new ConflictError(
              deleting
                ? "Review and confirm deletion of the other active proposals"
                : "Confirm archiving the other active proposals",
              {
                reviewId: current,
                pages: active
                  .filter((p) => p.id !== proposalId)
                  .flatMap((p) =>
                    p.pages.map(({ pageId }) => ({
                      pageId,
                      detached: project.pages.get(pageId)?.origin?.detached,
                    })),
                  ),
              },
            );
        }
        adoptWireframeProposal(
          { project, role },
          boardId,
          sectionId,
          proposalId,
          proposals,
          deleting ? "delete" : "archive",
          review?.revision,
        );
        return jsonResult({ proposalId, status: "adopted" });
      },
      assertLock,
    );
  };
  if (active.length === 1) return apply();
  const shared = active
    .flatMap((p) => p.pages)
    .map(({ pageId }) => root.pages.get(pageId)?.sourceDocId)
    .find(Boolean);
  if (!shared || !(await ownsSource(db, agent, "page", shared)))
    throw new NotFoundError("Page source not found");
  return whileLocked(agent, shared, apply);
}
