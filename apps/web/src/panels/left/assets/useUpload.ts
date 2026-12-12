import { defaultFontFamily, editFontFace } from "@virta/schema/ops";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError, type ApiErrorCode } from "../../../app/api-client";
import { useLeftPanel } from "../left-context";
import { describeFile, hashFile, imageSize, isAbort, isRaster } from "./upload-files";
import type { Asset } from "./assets-api";
import type { ProjectAssets } from "./assets-store";

export type UploadStage =
  "hashing" | "requesting" | "uploading" | "confirming" | "checking" | "done" | "error";

/**
 * Why an upload failed: an API error code, `unsupported` (a type assets cannot have), `tooLarge`
 * (past the kind's limit), `mime` (the content is not what the type says, or not recognised) or
 * `rejected` (an SVG the checks refused after the upload).
 */
export type UploadFailure = ApiErrorCode | "unsupported" | "tooLarge" | "mime" | "rejected";

export type UploadRow = {
  id: string;
  name: string;
  size: number;
  stage: UploadStage;
  /** Share of the current stage done, 0 to 1 (bytes hashed, then bytes sent). */
  progress: number;
  error: UploadFailure | null;
  /** The kind's size limit, when known, for a `tooLarge` failure. */
  limit: number | null;
};

/** Stages an upload can still be cancelled in: nothing is created before the confirmation. */
export function cancellable(stage: UploadStage): boolean {
  return stage === "hashing" || stage === "requesting" || stage === "uploading";
}

/** How long a finished upload stays in the list before the asset itself shows it. */
export const DONE_LINGER_MS = 1200;

/** The field a validation refusal is about (`mime`, `size`...), if any. */
function refusedField(error: unknown): unknown {
  if (!isApiError(error) || error.code !== "validation") return undefined;
  const issues = (error.details as { issues?: { path?: unknown[] }[] } | undefined)?.issues;
  return issues?.[0]?.path?.[0];
}

function failureOf(error: unknown, stage: UploadStage): UploadFailure {
  const field = refusedField(error);
  if (field === "mime") return "mime";
  if (field === "size" && stage === "requesting") return "tooLarge";
  return isApiError(error) ? error.code : "network";
}

/**
 * Uploads files as assets of the open project (09 · Storage): a worker hashes each file chunk by
 * chunk, then the upload is requested, the bytes are PUT to the presigned URL and the upload is
 * confirmed. A file past its kind's limit is refused before anything is read. Until the
 * confirmation an upload can be cancelled (`cancel`). When the workspace already holds the same
 * bytes and the user may read them, the API answers `exists`: nothing is sent and the existing
 * bytes are reused (`deduplicated`). A pending SVG is followed until it is ready, or rejected.
 */
export function useUpload(assets: ProjectAssets | null, kindOverride?: "icon") {
  const project = useLeftPanel()?.project;
  const [uploads, setUploads] = useState<readonly UploadRow[]>([]);
  const [deduplicated, setDeduplicated] = useState<Asset | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const controllers = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const pending = timers.current;
    return () => {
      mounted.current = false;
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const update = useCallback((id: string, patch: Partial<UploadRow>) => {
    if (!mounted.current) return;
    setUploads((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }, []);

  const dismiss = useCallback((id: string) => {
    setUploads((rows) => rows.filter((row) => row.id !== id));
  }, []);

  /** Stops an upload before its confirmation and removes its row. */
  const cancel = useCallback(
    (id: string) => {
      controllers.current.get(id)?.abort();
      controllers.current.delete(id);
      dismiss(id);
    },
    [dismiss],
  );

  const uploadOne = useCallback(
    async (file: File, id: string): Promise<Asset | null> => {
      if (!assets) return null;
      const type = describeFile(file.name);
      if (!type || (kindOverride === "icon" && type.mime !== "image/svg+xml")) {
        update(id, { stage: "error", error: "unsupported" });
        return null;
      }
      const kind = kindOverride ?? type.kind;
      const limits = await assets.limits();
      const limit = limits?.[kind] ?? null;
      if (limit !== null && file.size > limit) {
        update(id, { stage: "error", error: "tooLarge", limit });
        return null;
      }
      const controller = new AbortController();
      const { signal } = controller;
      controllers.current.set(id, controller);
      let stage: UploadStage = "hashing";
      try {
        const sha256 = await hashFile(
          file,
          (progress) => {
            update(id, { progress });
          },
          signal,
        );
        stage = "requesting";
        update(id, { stage, progress: 0 });
        const ticket = await assets.api.requestUpload({
          name: file.name,
          mime: type.mime,
          size: file.size,
          sha256,
          kind,
        });
        signal.throwIfAborted();
        if (ticket.status === "upload") {
          stage = "uploading";
          update(id, { stage });
          await assets.put(
            ticket.upload.url,
            ticket.upload.headers,
            file,
            (progress) => {
              update(id, { progress });
            },
            signal,
          );
        }
        // Past this point the upload is confirmed: it can no longer be cancelled.
        controllers.current.delete(id);
        stage = "confirming";
        update(id, { stage, progress: 1 });
        const size = isRaster(type.mime) ? await imageSize(file) : undefined;
        const asset = await assets.api.confirm(ticket.uploadId, size);
        assets.add(asset);
        if (project && asset.kind === "font") {
          editFontFace(project, asset.id, defaultFontFamily(file.name), {}, "user");
        }
        if (mounted.current && ticket.status === "exists") setDeduplicated(asset);
        if (asset.status === "pending") {
          stage = "checking";
          update(id, { stage });
          if ((await assets.settled(asset.id)) === "rejected") {
            update(id, { stage: "error", error: "rejected" });
            return null;
          }
        }
        update(id, { stage: "done" });
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          if (mounted.current) dismiss(id);
        }, DONE_LINGER_MS);
        timers.current.add(timer);
        return asset;
      } catch (error) {
        // A cancelled upload's row is already gone.
        if (isAbort(error) || signal.aborted) return null;
        const failure = failureOf(error, stage);
        update(id, {
          stage: "error",
          error: failure,
          limit: failure === "tooLarge" ? limit : null,
        });
        return null;
      } finally {
        controllers.current.delete(id);
      }
    },
    [assets, project, update, dismiss, kindOverride],
  );

  /** Uploads the files side by side; resolves to the assets created, in order (null: failed). */
  const upload = useCallback(
    (files: readonly File[]): Promise<(Asset | null)[]> => {
      const rows: UploadRow[] = files.map((file) => ({
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        stage: "hashing",
        progress: 0,
        error: null,
        limit: null,
      }));
      setDeduplicated(null);
      setUploads((current) => [...current, ...rows]);
      return Promise.all(files.map((file, index) => uploadOne(file, rows[index]?.id ?? "")));
    },
    [uploadOne],
  );

  const clearDeduplicated = useCallback(() => {
    setDeduplicated(null);
  }, []);

  return { uploads, upload, dismiss, cancel, deduplicated, clearDeduplicated };
}
