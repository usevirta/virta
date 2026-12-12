import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { isApiError, type ApiClient, type ApiErrorCode } from "../../../app/api-client";
import {
  AssetUrlsResponse,
  createAssetUrlStore,
  type AssetUrlStore,
} from "../../../canvas/frame/useAssetResolver";
import {
  projectAssetsApi,
  type Asset,
  type AssetAlias,
  type AssetKind,
  type AssetUsage,
  type ProjectAssetsApi,
} from "./assets-api";
import { putFile, type PutFile } from "./upload-files";
import type { ProjectClientEvent } from "../../../collab/provider";

export type AssetsSnapshot = {
  status: "loading" | "ready" | "error";
  /** Newest first, as the API lists them; rejected assets are never listed. */
  assets: readonly Asset[];
  /** Sorted by name. */
  aliases: readonly AssetAlias[];
  /** Largest upload per kind, in bytes; null until known (the API checks again anyway). */
  limits: Readonly<Record<AssetKind, number>> | null;
  /** Where each asset is used, by asset id (absent: unused); null until read. */
  usages: Readonly<Record<string, readonly AssetUsage[]>> | null;
  /** The last read of the usages failed (they keep their previous value). */
  usagesFailed: boolean;
};

/** How a pending upload ended: usable, or refused by the checks (an SVG that cannot be sanitized). */
export type CheckOutcome = "ready" | "rejected";

/** The assets of the open project, shared by the Assets tab, the drawer and the asset picker. */
export type ProjectAssets = {
  readonly projectId: string;
  /** Uploads and alias changes need edit rights on the project. */
  readonly canEdit: boolean;
  readonly api: ProjectAssetsApi;
  /** Sends a file to a presigned URL (XMLHttpRequest, for progress). */
  readonly put: PutFile;
  /** Signed URLs of the 256px variant (the original for non-raster files), for thumbnails. */
  readonly thumbs: AssetUrlStore;
  /** Signed URLs of the 1024px variant, for the details preview. */
  readonly previews: AssetUrlStore;
  getSnapshot(): AssetsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Lists assets and aliases again. */
  reload(): Promise<void>;
  /** Adds (or replaces) an asset the caller just created. */
  add(asset: Asset): void;
  /** The size limits, read once; null when they cannot be read. */
  limits(): Promise<Readonly<Record<AssetKind, number>> | null>;
  /**
   * Follows a pending asset the caller uploaded until it is ready or rejected. The list leaves
   * rejected assets out, so this asks for the uploader's own statuses.
   */
  settled(assetId: string): Promise<CheckOutcome>;
  /**
   * Reads where the assets are used again (the server scans the project's documents): once per
   * opening of the assets drawer. A read already running is shared, never doubled.
   */
  refreshUsages(): Promise<void>;
  /** Deletes an asset and its aliases; resolves to the error code of a refusal, or null. */
  remove(assetId: string): Promise<ApiErrorCode | null>;
  /**
   * Gives `assetId` the alias `next` (empty: none): creates, renames or deletes its alias
   * `current`. Resolves to the error code of a refusal, or null.
   */
  setAlias(assetId: string, current: string | null, next: string): Promise<ApiErrorCode | null>;
  /** A project event: aliases changed by anyone, or a reconnection that may have missed some. */
  handleEvent(event: ProjectClientEvent): void;
  /** Points every alias of `from` at `to` ("replace file"). */
  repoint(from: string, to: string): Promise<ApiErrorCode | null>;
  start(): void;
  stop(): void;
};

/** While an asset is pending (an SVG being sanitized), the list is read again this often. */
const PENDING_POLL_MS = 3000;

const codeOf = (error: unknown): ApiErrorCode => (isApiError(error) ? error.code : "internal");

const byAlias = (a: AssetAlias, b: AssetAlias) =>
  a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0;

export function createProjectAssets(options: {
  client: ApiClient;
  projectId: string;
  canEdit: boolean;
  pollMs?: number;
  put?: PutFile;
}): ProjectAssets {
  const { client, projectId, canEdit } = options;
  const api = projectAssetsApi(client, projectId);
  const signed = (variant: "256" | "1024") =>
    createAssetUrlStore({
      fetchUrls: (request) =>
        client.json("POST", `/projects/${projectId}/asset-urls`, AssetUrlsResponse, {
          ...request,
          variant,
        }),
    });
  const thumbs = signed("256");
  const previews = signed("1024");
  const listeners = new Set<() => void>();
  let snapshot: AssetsSnapshot = {
    status: "loading",
    assets: [],
    aliases: [],
    limits: null,
    usages: null,
    usagesFailed: false,
  };
  let generation = 0;
  let usagesRequest: Promise<void> | null = null;
  let limitsRequest: Promise<Readonly<Record<AssetKind, number>> | null> | null = null;
  /** Pending uploads someone waits on, with their waiters. */
  const watched = new Map<string, ((outcome: CheckOutcome) => void)[]>();
  let poll: ReturnType<typeof setTimeout> | null = null;
  let started = false;

  const set = (next: Partial<AssetsSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) listener();
  };

  const schedulePoll = () => {
    if (poll !== null) clearTimeout(poll);
    poll = null;
    const pending = snapshot.assets.some((asset) => asset.status === "pending");
    if (!started || (!pending && watched.size === 0)) return;
    poll = setTimeout(() => {
      poll = null;
      void store.reload();
    }, options.pollMs ?? PENDING_POLL_MS);
  };

  const refreshAliases = async () => {
    const run = generation;
    try {
      const aliases = await api.aliases();
      if (run === generation) set({ aliases: [...aliases].sort(byAlias) });
    } catch {
      // The next reload or event reads them again.
    }
  };

  const settleWatched = async () => {
    if (watched.size === 0) return;
    try {
      const statuses = new Map(
        (await api.statuses([...watched.keys()])).map((entry) => [entry.id, entry.status]),
      );
      for (const [id, waiters] of [...watched]) {
        // Not reported any more: gone, so it will never be served either.
        const status = statuses.get(id) ?? "rejected";
        if (status === "pending") continue;
        watched.delete(id);
        for (const resolve of waiters) resolve(status);
      }
    } catch {
      // Asked again on the next poll.
    }
  };

  const store: ProjectAssets = {
    projectId,
    canEdit,
    api,
    put: options.put ?? putFile,
    thumbs,
    previews,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async reload() {
      generation += 1;
      const run = generation;
      try {
        const [assets, aliases] = await Promise.all([api.list(), api.aliases()]);
        if (run !== generation) return;
        set({ status: "ready", assets, aliases: [...aliases].sort(byAlias) });
      } catch {
        if (run === generation && snapshot.status !== "ready") set({ status: "error" });
      }
      await settleWatched();
      schedulePoll();
    },
    add(asset) {
      set({ assets: [asset, ...snapshot.assets.filter((other) => other.id !== asset.id)] });
      schedulePoll();
    },
    limits() {
      limitsRequest ??= api.limits().then(
        ({ maxBytes }) => {
          set({ limits: maxBytes });
          return maxBytes;
        },
        () => {
          // Read again next time; the API refuses an oversized file anyway.
          limitsRequest = null;
          return null;
        },
      );
      return limitsRequest;
    },
    settled(assetId) {
      return new Promise((resolve) => {
        watched.set(assetId, [...(watched.get(assetId) ?? []), resolve]);
        schedulePoll();
      });
    },
    refreshUsages() {
      usagesRequest ??= api
        .usages()
        .then(
          ({ usages }) => {
            set({ usages, usagesFailed: false });
          },
          () => {
            // Kept as they were; the next opening (or a retry) reads them again.
            set({ usagesFailed: true });
          },
        )
        .finally(() => {
          usagesRequest = null;
        });
      return usagesRequest;
    },
    async remove(assetId) {
      generation += 1;
      try {
        await api.remove(assetId);
      } catch (error) {
        return codeOf(error);
      }
      set({ assets: snapshot.assets.filter((asset) => asset.id !== assetId) });
      await refreshAliases();
      return null;
    },
    async setAlias(assetId, current, next) {
      const name = next.trim();
      if (name === (current ?? "")) return null;
      generation += 1;
      try {
        if (current === null) await api.createAlias(name, assetId);
        else if (name === "") await api.deleteAlias(current);
        else await api.updateAlias(current, { alias: name });
      } catch (error) {
        return codeOf(error);
      } finally {
        await refreshAliases();
      }
      return null;
    },
    handleEvent(event) {
      if (!started) return;
      if (event.type === "asset_aliases") void refreshAliases();
      else void store.reload();
    },
    async repoint(from, to) {
      generation += 1;
      try {
        for (const { alias } of snapshot.aliases.filter((entry) => entry.assetId === from)) {
          await api.updateAlias(alias, { assetId: to });
        }
      } catch (error) {
        return codeOf(error);
      } finally {
        await refreshAliases();
      }
      return null;
    },
    start() {
      if (started) return;
      started = true;
      thumbs.start();
      previews.start();
      void store.reload();
      void store.limits();
    },
    stop() {
      started = false;
      generation += 1;
      if (poll !== null) clearTimeout(poll);
      poll = null;
      thumbs.stop();
      previews.stop();
    },
  };
  return store;
}

export const ProjectAssetsContext = createContext<ProjectAssets | null>(null);

/** The open project's assets; null outside an editor. */
export function useProjectAssets(): ProjectAssets | null {
  return useContext(ProjectAssetsContext);
}

const LOADING: AssetsSnapshot = {
  status: "loading",
  assets: [],
  aliases: [],
  limits: null,
  usages: null,
  usagesFailed: false,
};
const noop = () => () => undefined;

export function useAssetsSnapshot(assets: ProjectAssets | null): AssetsSnapshot {
  const subscribe = useCallback(
    (listener: () => void) => (assets ? assets.subscribe(listener) : noop()),
    [assets],
  );
  return useSyncExternalStore(subscribe, () => (assets ? assets.getSnapshot() : LOADING));
}

/** How many places use an asset; null while the usages are unknown. */
export function usesOf(snapshot: AssetsSnapshot, assetId: string): number | null {
  return snapshot.usages === null ? null : (snapshot.usages[assetId]?.length ?? 0);
}

/** The aliases of one asset, in name order. */
export function aliasesOf(snapshot: AssetsSnapshot, assetId: string): string[] {
  return snapshot.aliases.filter((entry) => entry.assetId === assetId).map((entry) => entry.alias);
}

/** The reference pages use for an asset: its first alias, or its id. */
export function referenceOf(snapshot: AssetsSnapshot, assetId: string): string {
  const alias = aliasesOf(snapshot, assetId)[0];
  return alias === undefined ? `asset://${assetId}` : `asset://@${alias}`;
}
