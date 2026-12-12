import { randomUUID } from "node:crypto";
import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import {
  AssetId,
  CURRENT_SCHEMA_VERSION,
  migrateDoc,
  addComponent,
  can,
  ComponentTag,
  componentSourceDocId,
  createComponentSourceDoc,
  instanceTagEdits,
  MAX_INITIAL_SOURCE,
  newId,
  projectDoc,
  readComponents,
  rewriteInstanceTags,
  type VarId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  applyStoredDoc,
  assetAliases,
  docCheckpoints,
  docs,
  users,
  docUpdates,
  libraries,
  libraryVersions,
  loadDocState,
  lockDocUpdates,
  storedBytes,
  MAX_SOURCE_DOC_BYTES,
  projectAssetReferences,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { LockRegistry } from "@virta/schema/lock-registry";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { AssetUrlsService } from "../assets/asset-urls.service";
import { AuditService } from "../audit/audit.service";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { lockWorkspaceAsMember, type Tx } from "../workspaces/access";
import { rewriteComponentCss } from "./copy-css";
import { copyTokens } from "./copy-tokens";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService, type VersionContent } from "./library-content";
import { LinksService } from "./links.service";
import type { Redis } from "ioredis";

export type CopyOptions = { versionId: string; prefix: string; name: string; replace: boolean };

@Injectable()
export class CopyService {
  private readonly locks: LockRegistry;
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AssetUrlsService) private readonly urls: AssetUrlsService,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(LibrariesService) private readonly librariesService: LibrariesService,
    @Inject(LibraryContentService) private readonly content: LibraryContentService,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(REDIS) redis: Redis,
  ) {
    this.locks = new LockRegistry(redis);
  }

  private async live(tx: Tx, docId: string) {
    try {
      await this.flush.flush(docId);
    } catch (error) {
      throw new ServiceUnavailableException("Live document state unavailable", { cause: error });
    }
    if ((await storedBytes(tx, docId)) > MAX_SOURCE_DOC_BYTES)
      throw new ConflictError("Project document exceeds the source size limit");
    const stored = await loadDocState(tx, docId);
    if (!stored) throw new ConflictError("Project document unavailable");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return { doc, version: stored.schemaVersion };
  }

  private async persist(tx: Tx, docId: string, actorId: string, update: Uint8Array) {
    await lockDocUpdates(tx, docId);
    await tx
      .insert(docUpdates)
      .values({ docId, actorKind: "user", actorId, update: Buffer.from(update) });
    // NOTIFY is delivered on commit. A collab holder merges the durable update into its live doc.
    await tx.execute(sql`select pg_notify('virta_library_copy', ${docId})`);
  }

  private async assetReferences(
    db: Pick<Db, "select">,
    projectId: string,
    snapshot: VersionContent,
  ) {
    const assetIds = new Set<string>();
    const aliases = new Set<string>();
    function scan(value: unknown) {
      for (const [, ref] of JSON.stringify(value).matchAll(/asset:\/\/(@?[A-Za-z0-9_-]+)/g)) {
        if (!ref) continue;
        if (ref.startsWith("@")) aliases.add(ref.slice(1));
        else if (AssetId.safeParse(ref).success) assetIds.add(ref.toLowerCase());
      }
    }
    scan(snapshot.tokens);
    for (const set of Object.values(snapshot.iconSets)) {
      for (const id of Object.values(set.icons)) assetIds.add(AssetId.parse(id));
    }
    for (const entry of snapshot.components.values()) {
      scan(entry);
      for (const prop of entry.component.props) {
        if (prop.type === "asset" && AssetId.safeParse(prop.default).success)
          assetIds.add(AssetId.parse(prop.default));
      }
    }
    const referenced = new Set(assetIds);
    if (aliases.size) {
      const resolved = await db
        .select({ assetId: assetAliases.assetId })
        .from(assetAliases)
        .where(
          and(eq(assetAliases.projectId, projectId), inArray(assetAliases.alias, [...aliases])),
        );
      if (resolved.length !== aliases.size)
        throw new ConflictError("A required project asset alias is missing");
      for (const { assetId } of resolved) referenced.add(assetId);
    }
    return { assetIds, count: referenced.size };
  }

  private async copyAssetReferences(
    tx: Tx,
    project: { id: string; workspaceId: string },
    userId: string,
    snapshot: VersionContent,
  ) {
    const { assetIds } = await this.assetReferences(tx, project.id, snapshot);
    for (const assetId of assetIds) {
      if (!(await this.urls.usableAsset(project, assetId, userId, tx)))
        throw new ForbiddenError("No access to a referenced asset");
      await tx
        .insert(projectAssetReferences)
        .values({ projectId: project.id, assetId })
        .onConflictDoNothing();
    }
  }

  async preview(projectId: string, libraryId: string, versionId: string, userId: string) {
    const { library } = await this.librariesService.resolve(this.db, libraryId, userId);
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "editProject") || project.workspaceId !== library.workspaceId)
      throw new ForbiddenError("Project edit and library workspace access required");
    const [version] = await this.db
      .select({ id: libraryVersions.id })
      .from(libraryVersions)
      .where(and(eq(libraryVersions.id, versionId), eq(libraryVersions.libraryId, libraryId)));
    if (!version) throw new NotFoundError("Library version not found");
    const snapshot = await this.content.load(version.id, this.db, MAX_SOURCE_DOC_BYTES);
    const assets = await this.assetReferences(this.db, projectId, snapshot);
    const [link] = await this.db
      .select({ id: projectLibraryLinks.libraryId })
      .from(projectLibraryLinks)
      .where(
        and(
          eq(projectLibraryLinks.projectId, projectId),
          eq(projectLibraryLinks.libraryId, libraryId),
        ),
      );
    const instances = link ? (await this.links.usage(projectId, userId, libraryId)).instances : 0;
    return {
      components: snapshot.components.size,
      tokens: snapshot.state.tokens.size,
      assets: assets.count,
      instances,
    };
  }

  private async replaceInstances(
    tx: Tx,
    projectId: string,
    rootDocId: string,
    userId: string,
    libraryId: string,
    target: ProjectDocAccessor,
    snapshot: VersionContent,
    tags: ReadonlyMap<string, string>,
    operationId: string,
    held: Map<string, string>,
  ) {
    const effective = await this.links.tagsForReplacement(
      tx,
      projectId,
      libraryId,
      MAX_SOURCE_DOC_BYTES,
    );
    const instanceTags = new Map(tags);
    const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    for (const [componentId, oldTag] of effective) {
      const selected = snapshot.components.get(componentId);
      const replacement = selected && tags.get(selected.component.tag);
      if (replacement) instanceTags.set(oldTag, replacement);
      else {
        instanceTags.set(oldTag, "");
      }
    }
    const sources = await tx
      .select({ id: docs.id, kind: docs.kind })
      .from(docs)
      .where(
        and(
          eq(docs.ownerId, projectId),
          eq(docs.parentDocId, rootDocId),
          inArray(docs.kind, ["page", "component"]),
        ),
      )
      .orderBy(docs.id);
    const known = new Map(sources.map((source) => [source.id, source.kind]));
    for (const page of Object.values(target.pages.toJSON()))
      if (known.get(page.sourceDocId) !== "page")
        throw new ConflictError("Page source unavailable");
    for (const component of readComponents(target))
      if (known.get(componentSourceDocId(rootDocId, component.id)) !== "component")
        throw new ConflictError("Component source unavailable");
    for (const { id, kind } of sources) {
      const grant = await this.locks.acquire(projectId, id, {
        actorId: operationId,
        actorKind: "user",
        actorName: actor?.name ?? userId,
      });
      held.set(id, grant.token);
      const { doc } = await this.live(tx, id);
      const html = doc.getText(kind === "component" ? "template" : "html");
      const edits = instanceTagEdits(html.toJSON(), instanceTags);
      if (edits.some((edit) => edit.tag === ""))
        throw new ConflictError("The chosen version lacks a component used in the project");
      if (!edits.length) continue;
      const vector = Y.encodeStateVector(doc);
      doc.transact(() => {
        for (const edit of edits) {
          html.delete(edit.offset, edit.length);
          html.insert(edit.offset, edit.tag);
        }
      }, "user");
      await this.persist(tx, id, userId, Y.encodeStateAsUpdate(doc, vector));
    }
    const removed = await tx
      .delete(projectLibraryLinks)
      .where(
        and(
          eq(projectLibraryLinks.libraryId, libraryId),
          eq(projectLibraryLinks.projectId, projectId),
        ),
      )
      .returning();
    if (!removed.length) throw new ConflictError("Library is not linked");
  }

  async copy(projectId: string, libraryId: string, userId: string, input: CopyOptions) {
    const operationId = randomUUID();
    const held = new Map<string, string>();
    try {
      return await this.db.transaction(async (tx) => {
        const { library } = await this.librariesService.resolve(tx, libraryId, userId);
        await lockWorkspaceAsMember(tx, library.workspaceId, userId);
        const { project, role, rootDocId } = await this.projects.resolve(
          tx,
          projectId,
          userId,
          true,
        );
        if (!can(role, "editProject") || project.workspaceId !== library.workspaceId)
          throw new ForbiddenError("Project edit and library workspace access required");
        const [version] = await tx
          .select({ id: libraryVersions.id })
          .from(libraryVersions)
          .where(
            and(eq(libraryVersions.id, input.versionId), eq(libraryVersions.libraryId, libraryId)),
          )
          .for("share");
        if (!version) throw new NotFoundError("Library version not found");
        const [row] = await tx
          .insert(libraries)
          .values({
            scope: "project",
            workspaceId: project.workspaceId,
            projectId,
            prefix: input.prefix,
            name: input.name,
            docId: rootDocId,
            copiedFromLibraryId: libraryId,
            copiedFromVersionId: version.id,
          })
          .onConflictDoNothing()
          .returning({ id: libraries.id });
        if (!row) throw new ConflictError("Prefix already in use", { field: "prefix" });
        const snapshot = await this.content.load(version.id, tx, MAX_SOURCE_DOC_BYTES);
        const { doc: root, version: rootVersion } = await this.live(tx, rootDocId);
        const before = Y.encodeStateVector(root);
        migrateDoc(root, rootVersion);
        if (rootVersion < CURRENT_SCHEMA_VERSION)
          await tx
            .update(docs)
            .set({ schemaVersion: CURRENT_SCHEMA_VERSION })
            .where(eq(docs.id, rootDocId));
        const target = projectDoc(root);
        if (input.prefix === target.library.get("prefix"))
          throw new ConflictError("Project uses this prefix", { field: "prefix" });
        const tags = new Map<string, string>();
        const taken = new Set(readComponents(target).map((c) => c.tag));
        for (const { component } of snapshot.components.values()) {
          const tag = input.prefix + component.tag.slice(library.prefix.length);
          if (
            !component.tag.startsWith(library.prefix + "-") ||
            !ComponentTag.safeParse(tag).success ||
            taken.has(tag)
          )
            throw new ConflictError("Invalid or conflicting copied tag");
          tags.set(component.tag, tag);
        }
        await this.copyAssetReferences(tx, project, userId, snapshot);
        if (input.replace)
          await this.replaceInstances(
            tx,
            projectId,
            rootDocId,
            userId,
            libraryId,
            target,
            snapshot,
            tags,
            operationId,
            held,
          );
        const tokens = copyTokens(target, snapshot.tokens, input.prefix, input.replace);
        const rewrite = (html: string) => tokens.rewriteCss(rewriteInstanceTags(html, tags));
        for (const iconSet of Object.values(snapshot.iconSets)) {
          const sets = target.library.record("iconSets")!;
          if (
            sets.has(iconSet.id) &&
            JSON.stringify(sets.get(iconSet.id)) !== JSON.stringify(iconSet)
          )
            throw new ConflictError("Icon set id collision");
          sets.set(iconSet.id, iconSet, "user");
        }
        for (const { component, source } of snapshot.components.values()) {
          const id = newId<"ComponentId">();
          const sourceDocId = componentSourceDocId(rootDocId, id);
          if (Object.values(source).some((text) => text.length > MAX_INITIAL_SOURCE))
            throw new ConflictError("Component source exceeds the size limit");
          const copy = {
            template: rewrite(source.template),
            css: rewriteComponentCss(source.css, tags, tokens.names),
            js: source.js.replace(
              /(["'`])(--[a-zA-Z0-9_-]+)\1/g,
              (literal: string, quote: string, name: string) =>
                tokens.names.has(name) ? quote + tokens.names.get(name)! + quote : literal,
            ),
          };
          if (Buffer.byteLength(JSON.stringify(copy)) > MAX_INITIAL_SOURCE)
            throw new ConflictError("Component source exceeds the size limit");
          addComponent(
            target,
            {
              ...component,
              id,
              tag: tags.get(component.tag)!,
              copiedPrefix: input.prefix,
              slots: component.slots.map((slot) =>
                slot.default ? { ...slot, default: rewrite(slot.default) } : slot,
              ),
              props: component.props.map((prop) =>
                prop.type === "token" && typeof prop.default === "string"
                  ? {
                      ...prop,
                      default:
                        tokens.ids.get(prop.default as VarId) ?? tokens.rewriteCss(prop.default),
                    }
                  : prop,
              ),
            },
            "user",
          );
          await tx.insert(docs).values({
            id: sourceDocId,
            kind: "component",
            ownerId: projectId,
            parentDocId: rootDocId,
          });
          await tx.insert(docCheckpoints).values({
            docId: sourceDocId,
            uptoUpdateId: 0n,
            state: Buffer.from(Y.encodeStateAsUpdate(createComponentSourceDoc(copy, "user"))),
          });
        }
        await this.persist(tx, rootDocId, userId, Y.encodeStateAsUpdate(root, before));
        await this.audit.record(
          {
            workspaceId: project.workspaceId,
            actorId: userId,
            actorKind: "user",
            action: "library.copy",
            target: projectId,
            meta: { libraryId, copyId: row.id, ...input },
          },
          tx,
        );
        await Promise.all(
          [...held].map(([id, token]) => this.locks.heartbeat(projectId, id, operationId, token)),
        );
        return row;
      });
    } finally {
      await Promise.allSettled(
        [...held].map(([id, token]) => this.locks.release(projectId, id, operationId, token)),
      );
    }
  }
}
