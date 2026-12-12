import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { can, resolveProjectRole } from "@virta/schema";
import {
  assetAliases,
  assetKind,
  assets,
  assetStatus,
  assetUploads,
  libraries,
  type Db,
} from "@virta/schema/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@virta/schema/errors";
import { publishProjectEvent } from "@virta/schema/project-events";
import {
  assetStorageKey,
  assetUploadKey,
  type ObjectStorage,
  type PresignedPut,
} from "@virta/schema/storage";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { STORAGE } from "../storage/storage.module";
import { memberRole } from "../workspaces/access";
import { AssetJobsService } from "./asset-jobs.service";
import { SVG_MIME, isAllowedMime, maxAssetBytes, type AssetKind } from "./mime";
import { SNIFF_BYTES, SNIFF_MAX_BYTES, TEXT_MIMES, sniffMime } from "./sniff";
import type { Redis } from "ioredis";

/** Where an asset belongs: exactly one of project and library. */
export type AssetOwner =
  { projectId: string; libraryId?: undefined } | { projectId?: undefined; libraryId: string };

export type UploadInput = AssetOwner & {
  name: string;
  mime: string;
  size: number;
  sha256: string;
  kind: AssetKind;
};

export type ConfirmInput = { uploadId: string; width?: number; height?: number };

export type UploadTicket =
  /** The caller can already read these bytes in the workspace: no upload, confirm right away. */
  | { uploadId: string; status: "exists" }
  /** PUT the file to `upload.url` with `upload.headers`, then confirm. */
  | { uploadId: string; status: "upload"; upload: PresignedPut };

export type AssetDto = {
  id: string;
  workspaceId: string;
  projectId: string | null;
  libraryId: string | null;
  kind: AssetKind;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
  createdBy: string;
  createdAt: string;
  /** `pending` until an SVG is sanitized; only `ready` assets are served (render origin). */
  status: AssetStatus;
};

export type AssetStatus = (typeof assetStatus.enumValues)[number];

/** Largest accepted upload per kind, in bytes, so clients can refuse a file before sending it. */
export type AssetLimits = { maxBytes: Record<AssetKind, number> };

export type AssetStatusDto = { id: string; status: AssetStatus };

type AssetRow = typeof assets.$inferSelect;
type UploadRow = typeof assetUploads.$inferSelect;
type Access = "edit" | "view";
type Scope = { workspaceId: string; projectId: string | null; libraryId: string | null };
type StoredSource = Pick<AssetRow, "id" | "storageKey" | "mime" | "size" | "sha256">;

/** Rows of one hash considered when looking for bytes the caller may reuse. */
const REUSE_CANDIDATES = 50;

function toDto(row: AssetRow): AssetDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    libraryId: row.libraryId,
    kind: row.kind,
    name: row.name,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
  };
}

function invalid(path: string, message: string): ValidationError {
  return new ValidationError([{ path: [path], code: "custom", message }], message);
}

function ownerOf(row: Pick<UploadRow, "projectId" | "libraryId">): AssetOwner {
  if (row.projectId !== null) return { projectId: row.projectId };
  if (row.libraryId !== null) return { libraryId: row.libraryId };
  throw new ForbiddenError("No access to this upload");
}

/**
 * Asset uploads (09 · Storage). An upload request is recorded and confirmed at most once: a retried
 * confirmation returns the asset it created (`assets.upload_id` is unique).
 *
 * Integrity and confidentiality, since stored objects are content addressed and deduplicated per
 * workspace (`ws/<workspaceId>/<sha256>`):
 * - The client-sent sha256 is never trusted. The browser PUTs to a staging key of its own request,
 *   signed with `x-amz-checksum-sha256` (Garage v2 and S3 reject other bytes). On confirm the API
 *   checks size and hash again (the store's checksum, or a streamed re-hash for stores that keep
 *   none), and only then copies the bytes to the content-addressed key. A failed check deletes
 *   only the staging object, never bytes another upload stored.
 * - The media type is detected from the bytes (`sniffMime`), not taken from the client; it decides
 *   the stored type and the post-processing jobs (SVG sanitization, image variants).
 * - Reusing stored bytes without an upload requires read access to an existing asset holding them
 *   whose object is still present; otherwise the caller proves possession by uploading.
 */
@Injectable()
export class AssetsService {
  private readonly logger = new Logger(AssetsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(STORAGE) private readonly storage: ObjectStorage,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AssetJobsService) private readonly jobs: AssetJobsService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async requestUpload(input: UploadInput, userId: string, internal = false): Promise<UploadTicket> {
    if (!isAllowedMime(input.kind, input.mime)) {
      throw invalid("mime", `Type ${input.mime} is not allowed for ${input.kind} assets`);
    }
    const max = maxAssetBytes(this.config, input.kind);
    if (input.size > max) {
      throw invalid("size", `File too large: ${input.kind} assets are limited to ${max} bytes`);
    }
    const scope = await this.resolveScope(input, userId, "edit");
    const source = await this.reusableSource(scope.workspaceId, input.sha256, input.size, userId);
    const uploadId = randomUUID();
    const stagingKey = source ? null : assetUploadKey(scope.workspaceId, uploadId);
    await this.db.insert(assetUploads).values({
      id: uploadId,
      ...scope,
      kind: input.kind,
      name: input.name,
      mime: input.mime,
      size: input.size,
      sha256: input.sha256,
      stagingKey,
      sourceAssetId: source?.id ?? null,
      createdBy: userId,
    });
    if (stagingKey === null) return { uploadId, status: "exists" };
    const upload = await this.storage.presignPut(stagingKey, input.mime, input.size, {
      internal,
      sha256: input.sha256,
      ttlSeconds: this.config.ASSET_UPLOAD_URL_TTL_SECONDS,
    });
    return { uploadId, status: "upload", upload };
  }

  async confirm(input: ConfirmInput, userId: string): Promise<AssetDto> {
    const [upload] = await this.db
      .select()
      .from(assetUploads)
      .where(eq(assetUploads.id, input.uploadId));
    if (!upload || upload.createdBy !== userId) throw new NotFoundError("Upload not found");
    // Current rights first: a replay must not disclose the asset to someone who lost access.
    await this.resolveScope(ownerOf(upload), userId, "edit");
    const confirmed = await this.confirmedAsset(upload.id);
    if (confirmed) return toDto(confirmed);

    let stored: { storageKey: string; mime: string };
    try {
      stored =
        upload.stagingKey === null
          ? await this.reuse(upload, userId)
          : await this.promote(upload, upload.stagingKey);
    } catch (error) {
      // A concurrent confirmation of the same upload may have finished (and removed the staging
      // object) meanwhile: its asset is the answer to this one too.
      const done = await this.confirmedAsset(upload.id);
      if (done) return toDto(done);
      throw error;
    }

    const image = upload.kind === "image";
    const row = await this.db.transaction(async (tx) => {
      if (upload.stagingKey === null && upload.sourceAssetId !== null) {
        // The source may have been rejected since it was checked: lock it until the copy commits.
        const [source] = await tx
          .select({ status: assets.status })
          .from(assets)
          .where(eq(assets.id, upload.sourceAssetId))
          .for("share");
        if (!source || source.status === "rejected") {
          throw new ConflictError("The stored file is no longer available, request a new upload");
        }
      }
      const [inserted] = await tx
        .insert(assets)
        .values({
          workspaceId: upload.workspaceId,
          projectId: upload.projectId,
          libraryId: upload.libraryId,
          kind: upload.kind,
          name: upload.name,
          mime: stored.mime,
          // SVG is held back until the worker has sanitized it (M4-03).
          status: stored.mime === SVG_MIME ? "pending" : "ready",
          size: upload.size,
          sha256: upload.sha256,
          storageKey: stored.storageKey,
          width: image ? (input.width ?? null) : null,
          height: image ? (input.height ?? null) : null,
          createdBy: userId,
          uploadId: upload.id,
        })
        .onConflictDoNothing({ target: assets.uploadId })
        .returning();
      if (inserted) await this.jobs.record(tx, inserted.id, inserted.mime);
      return inserted;
    });
    if (!row) {
      const done = await this.confirmedAsset(upload.id);
      if (!done) throw new Error(`Upload ${upload.id} conflicted without an asset`);
      return toDto(done);
    }

    if (upload.stagingKey !== null) await this.discardStaging(upload.stagingKey);
    try {
      await this.jobs.dispatch(row.id);
    } catch (error) {
      // The outbox keeps the jobs; the periodic sweep sends them once the queue is back.
      this.logger.warn(`Dispatching jobs of asset ${row.id} deferred: ${String(error)}`);
    }
    return toDto(row);
  }

  /**
   * Deletes a project asset (09 · References): with edit rights on its project. Its aliases go
   * with it, so their references show a missing asset like any other dangling reference; open
   * editors are told to resolve those aliases again. The stored bytes stay for the
   * reference-based collection (M0-10): other assets of the workspace may share them. Library
   * assets are shared with other projects and answer 409 (`asset_shared`): their removal belongs
   * to library management. Unknown ids and assets the caller cannot see answer 404 alike.
   */
  async remove(assetId: string, userId: string): Promise<void> {
    const [row] = await this.db.select().from(assets).where(eq(assets.id, assetId));
    if (!row || (row.projectId === null && row.libraryId === null)) {
      throw new NotFoundError("Asset not found");
    }
    if (!(await this.canView(row, userId))) throw new NotFoundError("Asset not found");
    if (row.projectId === null) {
      throw new ConflictError("Library assets are shared with other projects", {
        reason: "asset_shared",
      });
    }
    await this.resolveScope(ownerOf(row), userId, "edit");
    const removed = await this.db.transaction(async (tx) => {
      const aliases = await tx
        .select({ projectId: assetAliases.projectId, alias: assetAliases.alias })
        .from(assetAliases)
        .where(eq(assetAliases.assetId, row.id));
      await tx.delete(assets).where(eq(assets.id, row.id));
      return aliases;
    });
    const byProject = new Map<string, string[]>();
    for (const { projectId, alias } of removed) {
      byProject.set(projectId, [...(byProject.get(projectId) ?? []), alias]);
    }
    for (const [projectId, aliases] of byProject) {
      try {
        await publishProjectEvent(this.redis, {
          projectId,
          event: { type: "asset_aliases", aliases: aliases.slice(0, 100) },
        });
      } catch (error) {
        this.logger.warn(
          `Publishing the aliases of deleted asset ${row.id} failed: ${String(error)}`,
        );
      }
    }
  }

  limits(): AssetLimits {
    return {
      maxBytes: Object.fromEntries(
        assetKind.enumValues.map((kind) => [kind, maxAssetBytes(this.config, kind)]),
      ) as Record<AssetKind, number>,
    };
  }

  /**
   * Status of assets the caller uploaded, rejected ones included: the uploader follows a pending
   * SVG until it is ready or rejected, and the list leaves rejected assets out. Ids of other
   * users' assets, or unknown ones, are simply not in the answer.
   */
  async statuses(ids: readonly string[], userId: string): Promise<AssetStatusDto[]> {
    if (ids.length === 0) return [];
    return this.db
      .select({ id: assets.id, status: assets.status })
      .from(assets)
      .where(and(inArray(assets.id, [...ids]), eq(assets.createdBy, userId)));
  }

  /**
   * Assets of a project or library, newest first. Rejected SVGs are left out (they can never be
   * served); pending ones are listed with their status so the editor can show them as processing.
   */
  async list(owner: AssetOwner, userId: string): Promise<AssetDto[]> {
    await this.resolveScope(owner, userId, "view");
    const rows = await this.db
      .select()
      .from(assets)
      .where(
        and(
          owner.projectId === undefined
            ? eq(assets.libraryId, owner.libraryId)
            : eq(assets.projectId, owner.projectId),
          ne(assets.status, "rejected"),
        ),
      )
      .orderBy(desc(assets.createdAt), desc(assets.id));
    return rows.map(toDto);
  }

  private async confirmedAsset(uploadId: string): Promise<AssetRow | undefined> {
    const [row] = await this.db.select().from(assets).where(eq(assets.uploadId, uploadId));
    return row;
  }

  /**
   * Verifies the staged upload (size, hash, detected type) and copies it to its
   * content-addressed key. A failed check deletes the staging object only.
   */
  private async promote(
    upload: UploadRow,
    stagingKey: string,
  ): Promise<{ storageKey: string; mime: string }> {
    const head = await this.storage.head(stagingKey);
    if (!head) throw new NotFoundError("Uploaded file not found, upload it first");
    const reject = async (path: string, message: string) => {
      await this.discardStaging(stagingKey);
      return invalid(path, message);
    };
    if (head.size !== upload.size) {
      throw await reject("size", "Size does not match the uploaded file");
    }
    const sha256 = head.sha256 ?? (await this.storage.computeSha256(stagingKey));
    if (sha256 !== upload.sha256) {
      throw await reject("sha256", "SHA-256 does not match the uploaded file");
    }
    const mime = await this.detectMime(stagingKey, upload);
    if (mime === undefined || !isAllowedMime(upload.kind, mime)) {
      throw await reject(
        "mime",
        `The file content (${mime ?? "unknown type"}) is not allowed for ${upload.kind} assets`,
      );
    }
    const storageKey = assetStorageKey(upload.workspaceId, upload.sha256);
    await this.storage.copy(stagingKey, storageKey, mime);
    return { storageKey, mime };
  }

  /**
   * Type of the staged bytes. Reads more than the first `SNIFF_BYTES` only while the bytes could
   * still be SVG (e.g. a long license comment before the document element), up to
   * `SNIFF_MAX_BYTES`; past it the upload is refused instead of guessed.
   */
  private async detectMime(stagingKey: string, upload: UploadRow): Promise<string | undefined> {
    let length = SNIFF_BYTES;
    for (;;) {
      const sample = (await this.storage.readStart(stagingKey, length)) ?? Buffer.alloc(0);
      const result = sniffMime(sample, upload.mime, upload.size);
      if (!("incomplete" in result)) return result.mime;
      if (length >= SNIFF_MAX_BYTES) {
        await this.discardStaging(stagingKey);
        throw invalid(
          "mime",
          `The file type could not be determined within its first ${SNIFF_MAX_BYTES} bytes`,
        );
      }
      length = Math.min(length * 4, SNIFF_MAX_BYTES);
    }
  }

  /** Bytes of a readable asset with the same content; their detected type is kept. */
  private async reuse(
    upload: UploadRow,
    userId: string,
  ): Promise<{ storageKey: string; mime: string }> {
    const [source] =
      upload.sourceAssetId === null
        ? []
        : await this.db.select().from(assets).where(eq(assets.id, upload.sourceAssetId));
    if (
      !source ||
      source.workspaceId !== upload.workspaceId ||
      !(await this.isReusable(source, upload.sha256, upload.size, userId))
    ) {
      throw new ConflictError("The stored file is no longer available, request a new upload");
    }
    // Text types have no signature: the same bytes may be stored as another text type.
    const mime =
      TEXT_MIMES.includes(source.mime) && TEXT_MIMES.includes(upload.mime)
        ? upload.mime
        : source.mime;
    if (!isAllowedMime(upload.kind, mime)) {
      throw invalid("mime", `The file content (${mime}) is not allowed for ${upload.kind} assets`);
    }
    return { storageKey: source.storageKey, mime };
  }

  /** An asset of the workspace holding these bytes that the caller may read, if any. */
  private async reusableSource(
    workspaceId: string,
    sha256: string,
    size: number,
    userId: string,
  ): Promise<StoredSource | undefined> {
    const candidates = await this.db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, workspaceId), eq(assets.sha256, sha256)))
      .orderBy(desc(assets.createdAt))
      .limit(REUSE_CANDIDATES);
    for (const candidate of candidates) {
      if (await this.isReusable(candidate, sha256, size, userId)) return candidate;
    }
    return undefined;
  }

  /** Readable by the caller, and its object is still stored with the expected bytes. */
  private async isReusable(
    row: AssetRow,
    sha256: string,
    size: number,
    userId: string,
  ): Promise<boolean> {
    if (row.sha256 !== sha256 || row.size !== size || row.status === "rejected") return false;
    if (!(await this.canView(row, userId))) return false;
    const head = await this.storage.head(row.storageKey);
    return head !== undefined && head.size === size && (head.sha256 ?? sha256) === sha256;
  }

  private async discardStaging(stagingKey: string): Promise<void> {
    try {
      await this.storage.delete(stagingKey);
    } catch (error) {
      this.logger.warn(`Deleting staging object ${stagingKey} failed: ${String(error)}`);
    }
  }

  /**
   * Workspace and owner of an asset operation. `edit` needs `editProject` on the project (or the
   * project of a project library) and `editGlobalLibrary` for a workspace library; `view` needs
   * `view`. A missing project or library is `forbidden`, so existence is never revealed.
   */
  /** Whether `userId` may view the project or library an asset row belongs to. */
  async canView(row: Pick<AssetRow, "projectId" | "libraryId">, userId: string): Promise<boolean> {
    try {
      await this.resolveScope(ownerOf(row), userId, "view");
      return true;
    } catch (error) {
      if (error instanceof ForbiddenError) return false;
      throw error;
    }
  }
  private async resolveScope(owner: AssetOwner, userId: string, access: Access): Promise<Scope> {
    if (owner.projectId !== undefined) {
      const { project } = await this.projectAccess(owner.projectId, userId, access);
      return { workspaceId: project.workspaceId, projectId: project.id, libraryId: null };
    }
    const [library] = await this.db
      .select({
        id: libraries.id,
        workspaceId: libraries.workspaceId,
        projectId: libraries.projectId,
      })
      .from(libraries)
      .where(eq(libraries.id, owner.libraryId));
    if (!library) throw new ForbiddenError("No access to this library");
    if (library.projectId !== null) {
      await this.projectAccess(library.projectId, userId, access);
    } else {
      const role = resolveProjectRole(
        await memberRole(this.db, library.workspaceId, userId),
        null,
        null,
      );
      if (role === null) throw new ForbiddenError("No access to this library");
      if (access === "edit" && !can(role, "editGlobalLibrary")) {
        throw new ForbiddenError("Edit rights on workspace libraries required");
      }
    }
    return { workspaceId: library.workspaceId, projectId: null, libraryId: library.id };
  }

  private async projectAccess(projectId: string, userId: string, access: Access) {
    const resolved = await this.projects.resolve(this.db, projectId, userId);
    if (access === "edit" && !can(resolved.role, "editProject")) {
      throw new ForbiddenError("Edit rights on the project required");
    }
    if (!can(resolved.role, "view")) throw new ForbiddenError("No access to this project");
    return resolved;
  }
}
