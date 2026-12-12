import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ForbiddenError, NotFoundError, ValidationError } from "@virta/schema/errors";
import { z } from "zod";
import type { AgentSession } from "../../session/agent-session";
import type { ResourceContents } from "../registry";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Db } from "@virta/schema/db";

/*
 * Bounds of what one read returns, so a large project never produces an unbounded response:
 * long lists are paged with a cursor, long texts are clipped and flagged.
 */

/** Longest text of one board node (sticky, text, shape, connector label) returned as is. */
export const MAX_NODE_TEXT = 2_000;
/** Longest field of a page or component source returned as is. */
export { MAX_SOURCE_CHARS } from "@virta/schema/vid";
/** Most entries of one list in a structure read (`project.get`, a board resource). */
export const MAX_STRUCTURE_ITEMS = 500;
/** Most linked libraries a structure read lists. */
export const MAX_LINKED_LIBRARIES = 100;
/** Most token collections, and modes of one collection, a read lists. */
export const MAX_COLLECTIONS = 200;
export const MAX_MODES = 50;
/** Longest serialized result of one read, whatever its lists and texts. */
export const MAX_RESPONSE_CHARS = 4 * 1024 * 1024;
/** Most actions of one snapshot returned. */
export const MAX_SNAPSHOT_ACTIONS = 1_000;

/** A page size argument: `fallback` when omitted, never above `max`. */
export function limitInput(fallback: number, max: number) {
  return z
    .number()
    .int()
    .min(1)
    .max(max)
    .default(fallback)
    .describe(`Most items to return (default ${String(fallback)}, at most ${String(max)})`);
}

export const ProjectIdInput = z.uuid().describe("Project id");
export const CursorInput = z
  .string()
  .min(1)
  .max(512)
  .describe("Cursor from the previous page's nextCursor");

/** Longest item key a cursor carries; keys are ids or a few joined ids. */
const MAX_CURSOR_KEY = 128;

let cursorKey: Buffer = randomBytes(32);

/**
 * Sets the key cursors are authenticated with, derived from a server secret so every instance
 * accepts the cursors of the others. Without it each process uses a random key of its own.
 */
export function configureCursorKey(secret: string): void {
  cursorKey = Buffer.from(hkdfSync("sha256", secret, "", "virta-mcp-cursor", 32));
}

/**
 * Where a cursor belongs: the list, and the scope its keys are valid in (workspace, project or
 * board, and the normalized filters). A cursor only reads back under the same list and scope.
 */
export type Paging = {
  list: string;
  scope: readonly unknown[];
  /** Key of the last item of the previous page; null on the first page. */
  after: string | null;
  limit: number;
};

function cursorMac(list: string, scope: readonly unknown[], key: string): string {
  return createHmac("sha256", cursorKey)
    .update(JSON.stringify([list, scope, key]))
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

const invalidCursor = () =>
  new ValidationError([
    { path: ["cursor"], code: "invalid_cursor", message: "Invalid or foreign cursor" },
  ]);

/** An opaque cursor: the last item's key, authenticated together with its list and scope. */
export function encodeCursor(list: string, scope: readonly unknown[], key: string): string {
  if (key.length > MAX_CURSOR_KEY) throw new Error(`Cursor key of ${list} too long`);
  return `${Buffer.from(key, "utf8").toString("base64url")}.${cursorMac(list, scope, key)}`;
}

/**
 * The key a cursor carries. A cursor that was altered, or issued for another list, scope or set
 * of filters, is a validation error on `cursor`. Call it before reading anything.
 */
export function decodeCursor(list: string, scope: readonly unknown[], cursor: string): string {
  const [payload, mac, ...rest] = cursor.split(".");
  if (payload === undefined || mac === undefined || rest.length > 0) throw invalidCursor();
  const key = Buffer.from(payload, "base64url").toString("utf8");
  const expected = Buffer.from(cursorMac(list, scope, key), "utf8");
  const given = Buffer.from(mac, "utf8");
  if (
    key.length === 0 ||
    key.length > MAX_CURSOR_KEY ||
    given.length !== expected.length ||
    !timingSafeEqual(given, expected)
  ) {
    throw invalidCursor();
  }
  return key;
}

/** Paging of one list in one scope, its cursor checked up front. */
export function paging(
  list: string,
  scope: readonly unknown[],
  options: { cursor?: string | undefined; limit: number },
): Paging {
  return {
    list,
    scope,
    after: options.cursor === undefined ? null : decodeCursor(list, scope, options.cursor),
    limit: options.limit,
  };
}

export type Page<T> = { items: T[]; nextCursor: string | null };

/**
 * One page of `items` sorted by `keyOf` (ascending, unique keys): the items after the cursor's
 * key, up to `limit`. Keyset paging stays correct when items are added or removed between pages.
 */
export function pageOf<T>(page: Paging, items: readonly T[], keyOf: (item: T) => string): Page<T> {
  const sorted = [...items].sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
  const { after, limit } = page;
  const start = after === null ? 0 : sorted.findIndex((item) => keyOf(item) > after);
  const rest = start === -1 ? [] : sorted.slice(start);
  const selected = rest.slice(0, limit);
  const last = selected.at(-1);
  return {
    items: selected,
    nextCursor:
      rest.length > limit && last !== undefined
        ? encodeCursor(page.list, page.scope, keyOf(last))
        : null,
  };
}

/** Plain code unit order, the same as the `>` comparison of `pageOf`. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A text clipped to `max` characters, and whether it was. */
export function clip(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max
    ? { text: text.slice(0, max), truncated: true }
    : { text, truncated: false };
}

/** The first `max` items, and whether some were left out. */
export function capped<T>(items: readonly T[], max: number): { items: T[]; truncated: boolean } {
  return { items: items.slice(0, max), truncated: items.length > max };
}

/**
 * `data` as JSON, within the overall response budget: a read whose result would exceed it fails
 * with `validation` (narrow the filters or lower the limit) instead of sending it.
 */
export function budgeted(data: unknown): string {
  const text = JSON.stringify(data);
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new ValidationError(
      [
        {
          path: [],
          code: "response_too_large",
          message: `The result exceeds ${String(MAX_RESPONSE_CHARS)} characters; narrow the filters or lower the limit`,
        },
      ],
      "Response too large",
    );
  }
  return text;
}

/** A tool result carrying `data` as structured content and, for text-only clients, as JSON. */
export function jsonResult(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: budgeted(data) }], structuredContent: data };
}

/** The contents of a JSON resource. */
export function jsonContents(uri: URL, data: unknown): ResourceContents {
  return [{ uri: uri.href, mimeType: "application/json", text: budgeted(data) }];
}

/** Fails with `not_found` when `value` is missing. */
export function found<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new NotFoundError(`${what} not found`);
  return value;
}

/** A cached session can outlive a role change. Check current access before querying project data. */
export async function assertRead(db: Db, agent: AgentSession) {
  const live = await findLiveAgentSession(db, agent.id);
  if (
    !live?.scopes.includes("read") ||
    live.projectId !== agent.projectId ||
    live.workspaceId !== agent.workspaceId
  )
    throw new ForbiddenError();
}
