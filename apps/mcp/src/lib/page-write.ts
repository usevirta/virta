import { createHash } from "node:crypto";
import { Anchor, pageSourceDoc, type PageId, type PageSource } from "@virta/schema";
import { commentThreads, type Db } from "@virta/schema/db";
import { ConflictError, OrphanedRefsError, ValidationError } from "@virta/schema/errors";
import { flowOrphanProvider, snapshotOrphanProvider } from "@virta/schema/ops";
import {
  createOrphanRegistry,
  findOrphanedRefs,
  applyEdits,
  collectVidElements,
  reconcileVids,
  setVidEdit,
} from "@virta/schema/vid";
import { and, eq, sql } from "drizzle-orm";
import { found, MAX_SOURCE_CHARS } from "../tools/read/common";
import type { AgentSession } from "../session/agent-session";

export function versionHash(source: PageSource): string {
  return createHash("sha256")
    .update(JSON.stringify([source.html, source.css, source.js, source.managedCss]))
    .digest("hex");
}

export function invalidSource(message: string): ValidationError {
  return new ValidationError([{ path: ["sources"], code: "invalid_source", message }], message);
}

/** A rewrite can reuse a previous element's vid. Only the server assigns new ones. */
export function reconcilePageHtml(
  previous: string,
  next: string,
  generated: readonly string[] = [],
) {
  const oldElements = collectVidElements(previous);
  const elements = collectVidElements(next);
  // Reconciliation compares ancestry paths. Bound their combined size on both versions.
  for (const tree of [oldElements, elements]) {
    if (tree.reduce((count, element) => count + element.depth + 1, 0) > MAX_SOURCE_CHARS)
      throw invalidSource("HTML structure too large to reconcile");
  }
  const known = new Set(oldElements.map((element) => element.attribute?.value));
  for (const vid of generated) known.add(vid);
  const edits = elements.flatMap((element) => {
    if (!element.attribute || known.has(element.attribute.value)) return [];
    if (!element.editable) throw invalidSource("Cannot replace a vid on a malformed tag");
    const edit = setVidEdit(element, "invalid");
    return edit ? [edit] : [];
  });
  return reconcileVids(
    previous,
    applyEdits(
      next,
      edits.sort((a, b) => a.index - b.index),
    ),
    { keepValidVids: generated.length > 0 },
  );
}

/** Applies a single unified diff at its declared offsets, including end-of-file newline markers. */
export function applyUnifiedPatch(source: string, patch: string): string {
  const original = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let i = lines[0]?.startsWith("--- ") && lines[1]?.startsWith("+++ ") ? 2 : 0;
  let cursor = 0;
  const output: string[] = [];
  if (i === lines.length) throw invalidSource("Expected a patch hunk");
  while (i < lines.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]!);
    if (!header) throw invalidSource("Invalid unified diff header");
    const removed = Number(header[2] ?? 1);
    const added = Number(header[4] ?? 1);
    const start = Number(header[1]) - Number(removed !== 0);
    if (start < cursor || start > original.length)
      throw new ConflictError("Patch offset does not match");
    while (cursor < start) output.push(original[cursor++]!);
    const begin = output.length;
    if (begin !== Number(header[3]) - Number(added !== 0))
      throw invalidSource("Invalid output offset");
    while (i < lines.length && !lines[i]!.startsWith("@@ ")) {
      const line = lines[i++]!;
      const op = line[0];
      if (op !== " " && op !== "-" && op !== "+") throw invalidSource("Invalid patch line");
      const noNewline = lines[i] === "\\ No newline at end of file";
      if (noNewline) i++;
      const value = line.slice(1) + (noNewline ? "" : "\n");
      if (op !== "+" && original[cursor++] !== value)
        throw new ConflictError("Patch context does not match");
      if (op !== "-") output.push(value);
    }
    if (cursor - start !== removed || output.length - begin !== added)
      throw invalidSource("Invalid patch line count");
  }
  return output.join("") + original.slice(cursor).join("");
}

const fields = ["html", "css", "js"] as const;
export async function writeSource(
  db: Db,
  agent: AgentSession,
  id: string,
  pageId: PageId,
  sources: Partial<Record<"html" | "css" | "js", string | undefined>>,
  mode: "patch" | "replace",
  base: string | undefined,
  force: boolean,
  detached?: { generated: readonly string[]; managedCss: string },
) {
  const project = await agent.project();
  const registry = createOrphanRegistry();
  registry.register(flowOrphanProvider);
  registry.register(snapshotOrphanProvider);
  if (!force && sources.html !== undefined && project.pages.has(pageId)) {
    const threads = await db
      .select({ id: commentThreads.id, anchor: commentThreads.anchor })
      .from(commentThreads)
      .where(
        and(
          eq(commentThreads.projectId, agent.projectId),
          sql`${commentThreads.anchor}->>'kind' = 'element'`,
        ),
      );
    registry.register({
      kind: "comment",
      find: ({ lostVids }) =>
        threads.flatMap((thread) => {
          const parsed = Anchor.safeParse(thread.anchor);
          if (!parsed.success || parsed.data.kind !== "element") return [];
          const { boardId, frameId, vid } = parsed.data;
          if (!lostVids.has(vid)) return [];
          const node = project.boards.at(boardId)?.record("nodes")?.get(frameId);
          return node?.type === "frame" && node.pageId === pageId
            ? [{ kind: "comment", boardId, vid, id: thread.id }]
            : [];
        }),
    });
  }
  const prepare = (current: PageSource): PageSource => {
    if (base !== undefined && versionHash(current) !== base)
      throw new ConflictError("Page source version changed");
    const next: PageSource = { ...current };
    for (const field of fields) {
      const input = sources[field];
      if (input === undefined) continue;
      const value = mode === "patch" ? applyUnifiedPatch(current[field], input) : input;
      if (value.length > MAX_SOURCE_CHARS) throw invalidSource("Source field too large");
      if (field === "html") {
        const reconciled = reconcilePageHtml(current.html, value, detached?.generated);
        if (!force) {
          const refs = findOrphanedRefs(pageId, new Set(reconciled.unmatchedOldVids), {
            project,
            registry,
          });
          if (refs.length)
            throw new OrphanedRefsError(
              refs.map((ref) =>
                [ref.kind, ref.id, ref.actionIndex].filter((part) => part !== undefined).join(":"),
              ),
            );
        }
        next.html = reconciled.html;
        if (next.html.length > MAX_SOURCE_CHARS) throw invalidSource("Normalized HTML too large");
      } else next[field] = value;
    }
    if (detached) {
      if (detached.managedCss.length > MAX_SOURCE_CHARS)
        throw invalidSource("Managed CSS too large");
      next.managedCss = detached.managedCss;
    }
    return next;
  };

  let prepared: { base: string; next: PageSource } | undefined;
  const origin = project.pages.get(pageId)?.origin;
  if (origin && !origin.detached) {
    prepared = await agent.read(id, (doc) => {
      const current = pageSourceDoc(doc).toJSON();
      return { base: versionHash(current), next: prepare(current) };
    });
    await agent.transact(agent.rootDocId, () => {
      const page = found(project.pages.at(pageId), "Page");
      const liveOrigin = page.get("origin");
      if (liveOrigin && !liveOrigin.detached)
        page.set("origin", { ...liveOrigin, detached: true }, "agent");
    });
  }

  let hash = "";
  await agent.transact(
    id,
    (doc) => {
      const source = pageSourceDoc(doc);
      const current = source.toJSON();
      if (prepared && versionHash(current) !== prepared.base)
        throw new ConflictError("Page source version changed");
      const next = prepared?.next ?? prepare(current);
      for (const field of source.fields)
        if (next[field] !== current[field]) source.replace(field, next[field], "agent");
      hash = versionHash(next);
    },
    { objectId: id },
  );
  return hash;
}
