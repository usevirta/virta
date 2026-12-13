import {
  UserId,
  type PageSource,
  type DocId,
  type ProjectDocAccessor,
  type BoardId,
  type CollectionId,
} from "@virta/schema";
import { exportRequest } from "@virta/schema/queues";
import { ApiTokensService } from "../api-tokens/api-tokens.service";
import { CommentsService } from "../comments/comments.service";
import { ExportService } from "../exports/export.service";
import { VersionsService } from "../versions/versions.service";
import { MembersService } from "../workspaces/members.service";
import { prints } from "./alto-boards";
import { buildAltoLife } from "./alto-life";
import { agentReviews, discuss, expandTeam, reviewNotes } from "./alto-life-review";
import type { INestApplication } from "@nestjs/common";

export type Proof = { user: string; versionId: string };

export async function seedAltoLife(
  app: INestApplication,
  context: {
    workspace: string;
    id: string;
    admin: string;
    editor: string;
    library: string;
    photo: string;
    mcp: string;
    site: { boardId: BoardId; collectionId: CollectionId };
    workshop: BoardId;
    options: { datasets: Record<string, string>; staticLinks: boolean };
    upload: (alias: string) => Promise<string>;
    page: (source: PageSource, actor: "agent" | "user") => Promise<DocId>;
    edit: <T>(
      user: string,
      actor: "user" | "agent",
      apply: (project: ProjectDocAccessor) => T,
    ) => Promise<T>;
    auto: () => Promise<unknown>;
    download: (run: () => Promise<{ id: string }>) => Promise<void>;
  },
) {
  const { workspace, id, admin, editor, site, workshop, options } = context;
  const { lea, nico, ines } = await expandTeam(app.get(MembersService), workspace, admin);
  const images = await Promise.all(prints.map(([name]) => context.upload(name)));
  const life = await buildAltoLife(
    {
      ...context,
      version: (user, actor, name, description) =>
        app.get(VersionsService).create(id, user, { name, description }, actor),
    },
    [UserId.parse(admin), UserId.parse(editor), UserId.parse(lea)],
    site,
    workshop,
    context.library,
    context.photo,
    images,
  );
  const proofs = [];
  for (const i of [0, 2]) {
    const { versionId, datasets } = life.proofs[i]!;
    const request = exportRequest.parse({
      target: "download",
      profile: "static",
      versionId,
      options: { ...options, datasets: { ...options.datasets, ...datasets } },
    });
    await context.download(() => app.get(ExportService).enqueue(id, lea, request));
    proofs.push({ user: nico, versionId });
  }
  Object.assign(options.datasets, life.datasets);
  const reviews = await discuss(
    app.get(CommentsService),
    id,
    [ines, lea, admin, nico, editor],
    reviewNotes(life, site.boardId, workshop),
  );
  await agentReviews(app.get(ApiTokensService), context.mcp, workspace, [editor, lea], reviews);
  return proofs;
}
