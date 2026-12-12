import { fakeApi, jsonResponse, type FakeCall, type FakeResponse } from "../../../test/fake-fetch";
import { createProjectAssets } from "./assets-store";
import type { Asset, AssetAlias, AssetKind, AssetUsage } from "./assets-api";
import type { PutFile } from "./upload-files";

/* A project's assets over a fake API, for the panel and picker tests. */

export const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ME = "11111111-1111-4111-8111-111111111111";

/** A 1x1 transparent PNG, served as every signed URL. */
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export function assetFixture(patch: Partial<Asset> & { id: string }): Asset {
  return {
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    libraryId: null,
    kind: "image",
    name: "hero.png",
    mime: "image/png",
    size: 421_888,
    sha256: "a".repeat(64),
    width: 1520,
    height: 1920,
    createdBy: ME,
    createdAt: "2026-10-01T10:00:00.000Z",
    status: "ready",
    ...patch,
  };
}

/** Signs every requested id and alias with the same pixel. */
function signAll(call: FakeCall): Response {
  const body = call.body as { ids?: string[]; aliases?: string[] };
  const ready = (assetId: string) => ({
    status: "ready",
    assetId,
    mime: "image/png",
    url: PIXEL,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return jsonResponse({
    ids: Object.fromEntries((body.ids ?? []).map((id) => [id, ready(id)])),
    aliases: Object.fromEntries((body.aliases ?? []).map((alias) => [alias, ready(alias)])),
  });
}

const MiB = 1024 * 1024;

/** The API's default limits. */
export const LIMITS: Record<AssetKind, number> = {
  image: 20 * MiB,
  font: 10 * MiB,
  icon: MiB,
  video: 100 * MiB,
  file: 20 * MiB,
  script: 5 * MiB,
  style: 5 * MiB,
};

/** Every asset asked about is ready. */
function allReady(call: FakeCall): Response {
  const { ids } = call.body as { ids: string[] };
  return jsonResponse(ids.map((id) => ({ id, status: "ready" })));
}

export type RecordedPut = {
  url: string;
  headers: Readonly<Record<string, string>>;
  size: number;
  signal: AbortSignal | undefined;
};

export function fakeProjectAssets({
  assets = [],
  aliases = [],
  routes = {},
  canEdit = true,
  limits = LIMITS,
  usages = {},
  put: send,
}: {
  assets?: Asset[];
  aliases?: AssetAlias[];
  /** Where the assets are used, by asset id. */
  usages?: Record<string, AssetUsage[]>;
  routes?: Record<string, FakeResponse>;
  canEdit?: boolean;
  limits?: Record<AssetKind, number>;
  /** What a PUT does once recorded; it succeeds at once by default. */
  put?: PutFile;
} = {}) {
  const puts: RecordedPut[] = [];
  const put: PutFile = (url, headers, file, onProgress, signal) => {
    puts.push({ url, headers, size: file.size, signal });
    if (send) return send(url, headers, file, onProgress, signal);
    onProgress(0.5);
    onProgress(1);
    return Promise.resolve();
  };
  const aliasPath = `/projects/${PROJECT}/asset-aliases`;
  const { client, calls } = fakeApi({
    "GET /assets": jsonResponse(assets),
    [`GET ${aliasPath}`]: jsonResponse(aliases),
    [`POST /projects/${PROJECT}/asset-urls`]: signAll,
    "GET /assets/limits": jsonResponse({ maxBytes: limits }),
    "POST /assets/statuses": allReady,
    [`GET /projects/${PROJECT}/asset-usages`]: jsonResponse({ usages }),
    ...routes,
  });
  const store = createProjectAssets({ client, projectId: PROJECT, canEdit, put, pollMs: 50 });
  return { store, calls, puts };
}
