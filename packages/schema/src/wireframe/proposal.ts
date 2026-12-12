import { ErrorCodes, parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import * as Y from "yjs";
import { z } from "zod";
import {
  addNode,
  addPage,
  ConflictError,
  FrameNode,
  newId,
  NodeId,
  OrphanedRefsError,
  Page,
  transact,
  ValidationError,
  Vid,
  type BoardId,
  type DocId,
  type DocOrigin,
  type FlowId,
  type PageSource,
  type ProjectDocAccessor,
  type WireframeProposal,
} from "../index";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { createConnector } from "../ops/connector-ops";
import { baseFrame, frameSizeFor } from "../ops/create-frame";
import { createFlow, deleteFlow, flowOrphanProvider, readFlows } from "../ops/flow-ops";
import { boundsOf, readNodeBox, MAX_COORD, type NodeBox, type HitBox } from "../ops/geometry";
import { snapshotOrphanProvider } from "../ops/snapshot-ops";
import { readZOrder } from "../ops/z-order";
import {
  applyEdits,
  createOrphanRegistry,
  findOrphanedRefs,
  invalidSource,
  MAX_SOURCE_CHARS,
  reconcilePageHtml,
  type TextEdit,
} from "../vid";
import { buildWireframeReadModel, locateWireframe } from "./read-model";

const field = z.string().max(MAX_SOURCE_CHARS);
export const ProposalInput = z.strictObject({
  sectionId: NodeId,
  mode: z.enum(["side-by-side", "replace"]),
  proposalId: z.string().min(1).optional(),
  force: z.boolean().optional(),
  pages: z.array(
    z.strictObject({ screenKey: z.string(), html: field, css: field, js: field.optional() }),
  ),
});
export type ProposalInput = z.infer<typeof ProposalInput>;

function invalid(message: string): never {
  throw new ValidationError([{ path: ["pages"], code: "invalid_proposal", message }], message);
}

/** Resolve every target before allocating sources or acquiring locks. */
export function prepareProposal(project: ProjectDocAccessor, request: ProposalInput) {
  const parsed = ProposalInput.safeParse(request);
  if (!parsed.success) invalid("Invalid proposal input");
  const input = parsed.data;
  const model = buildWireframeReadModel(project, input.sectionId);
  const keys = new Set(model.screens.map((s) => s.key));
  if (input.pages.length !== keys.size || input.pages.some((p) => !keys.delete(p.screenKey)))
    invalid("Supply exactly one page per screen key");
  const breakpoints = readBreakpointSettings(project).breakpoints;
  if (
    model.screens.some((s) =>
      s.sketches.some((k) => !breakpoints.some((b) => b.id === k.breakpointId)),
    )
  )
    invalid("Unknown screen breakpoint");
  const previous =
    input.mode === "replace" ? model.proposals.find((p) => p.id === input.proposalId) : undefined;
  if (input.mode === "replace" && !previous) invalid("Select a proposal to replace");
  const existing = new Map<string, Page>();
  if (previous) {
    for (const { screenKey, pageId } of previous.pages) {
      const page = Page.safeParse(project.pages.get(pageId)).data;
      if (
        !page ||
        page.id !== pageId ||
        page.origin?.wireframeSectionId !== input.sectionId ||
        page.origin.proposalId !== previous.id ||
        page.origin.screenKey !== screenKey ||
        existing.has(screenKey)
      )
        throw new ConflictError("Proposal page changed");
      existing.set(screenKey, page);
    }
    if (existing.size !== model.screens.length || model.screens.some((s) => !existing.has(s.key)))
      throw new ConflictError("Screen keys changed. Create a side-by-side proposal");
    if (new Set([...existing.values()].map((p) => p.sourceDocId)).size !== existing.size)
      throw new ConflictError("Proposal pages share a source");
    if (!input.force && [...existing.values()].some((p) => p.origin?.detached))
      return { status: "confirmation-required" as const, proposalId: previous.id };
  }
  return { status: "ready" as const, input, model, previous, existing };
}
type Ready = Extract<ReturnType<typeof prepareProposal>, { status: "ready" }>;

// Read decoded attributes after reconciliation. Offset edits preserve formatting, scripts and comments.
function extractMarkers(html: string) {
  const markers = new Map<string, Vid>();
  const edits: TextEdit[] = [];
  const seen = new Set<number>();
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError(error) {
      if (error.code === ErrorCodes.duplicateAttribute)
        throw invalidSource("Duplicate HTML attribute");
    },
  });
  const stack: DefaultTreeAdapterTypes.ChildNode[] = [...fragment.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    const children = "content" in node ? node.content.childNodes : node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
    const marker = node.attrs.find((a) => a.name === "data-wf");
    if (!marker) continue;
    const loc = node.sourceCodeLocation?.attrs?.["data-wf"];
    if (!loc) throw invalidSource("Invalid wireframe marker");
    if (seen.has(loc.startOffset)) continue;
    seen.add(loc.startOffset);
    edits.push({
      index: loc.startOffset,
      deleteCount: loc.endOffset - loc.startOffset,
      insert: "",
    });
    const vid = Vid.safeParse(node.attrs.find((a) => a.name === "data-vid")?.value).data;
    if (vid && !markers.has(marker.value)) markers.set(marker.value, vid);
  }
  return {
    html: applyEdits(
      html,
      edits.sort((a, b) => a.index - b.index),
    ),
    markers,
  };
}

export function planProposalSources(ready: Ready, current: ReadonlyMap<DocId, PageSource>) {
  return ready.input.pages.map(({ screenKey, html, css, js }) => {
    const page = ready.existing.get(screenKey);
    const before = page && current.get(page.sourceDocId);
    if (page && !before) throw new ConflictError("Missing proposal source");
    const reconciled = reconcilePageHtml(before?.html ?? "", html);
    const result = extractMarkers(reconciled.html);
    if (result.html.length > MAX_SOURCE_CHARS) throw invalidSource("Normalized HTML too large");
    return {
      screenKey,
      markers: result.markers,
      lostVids: reconciled.unmatchedOldVids,
      source: { html: result.html, css, js: js ?? "", managedCss: before?.managedCss ?? "" },
    };
  });
}

/**
 * Throws when a replace drops vids that manual flows or snapshot actions still point at. Flows
 * generated from wireframe links are rebuilt by the proposal, so they do not count. `force` skips
 * the check, like `page.update`.
 */
export function assertNoProposalOrphans(
  project: ProjectDocAccessor,
  ready: Ready,
  sources: ReturnType<typeof planProposalSources>,
) {
  if (ready.input.force || !ready.previous) return;
  const registry = createOrphanRegistry();
  registry.register(flowOrphanProvider);
  registry.register(snapshotOrphanProvider);
  const refs = sources.flatMap(({ screenKey, lostVids }) => {
    const page = ready.existing.get(screenKey);
    if (!page || !lostVids.length) return [];
    return findOrphanedRefs(page.id, new Set(lostVids), { project, registry }).filter(
      (ref) =>
        ref.kind !== "flow" ||
        !ref.boardId ||
        !readFlows(project, ref.boardId as BoardId).some(
          (flow) => flow.id === ref.id && flow.wireframeConnectorId,
        ),
    );
  });
  if (refs.length)
    throw new OrphanedRefsError(
      refs.map((ref) =>
        [ref.kind, ref.id, ref.actionIndex].filter((part) => part !== undefined).join(":"),
      ),
    );
}

function labelFor(index: number): string {
  return (
    (index >= 26 ? labelFor(Math.floor(index / 26) - 1) : "") +
    String.fromCharCode(65 + (index % 26))
  );
}

const GAP = 120;

/** Reserve the entire row together, including gaps between frames. */
function placeRow(
  section: HitBox,
  obstacles: NodeBox[],
  priorPages: ReadonlySet<Page["id"]>,
  sizes: ReturnType<typeof frameSizeFor>[],
) {
  const box = boundsOf(section);
  const left = box.x + box.w + GAP;
  const width = sizes.reduce((sum, size) => sum + size.w + GAP, -GAP);
  const height = sizes.reduce((max, size) => Math.max(max, size.h), 0);
  let y = box.y;
  const occupied = obstacles.map((node) => ({
    ...boundsOf(node),
    previous: node.type === "frame" && node.pageId && priorPages.has(node.pageId),
  }));
  for (const rect of occupied.sort((a, b) => a.y - b.y)) {
    if (
      rect.previous ||
      (rect.x + rect.w > left &&
        rect.x < left + width &&
        rect.y < y + height &&
        rect.y + rect.h > y)
    )
      y = Math.max(y, rect.y + rect.h + GAP);
  }
  if (Math.abs(left) > MAX_COORD || left + width > MAX_COORD || Math.abs(y) > MAX_COORD)
    invalid("Proposal does not fit on the board");
  return { left, y };
}

/** Re-read placement and proposal membership after source I/O, before the single root transaction. */
export function publishProposal(
  project: ProjectDocAccessor,
  ready: Ready,
  sources: ReturnType<typeof planProposalSources>,
  ids: ReadonlyMap<string, DocId>,
  origin: DocOrigin,
) {
  const { input, previous } = ready;
  const live = prepareProposal(project, input);
  if (live.status !== "ready" || JSON.stringify(live.previous) !== JSON.stringify(previous))
    throw new ConflictError("Proposal changed");
  const { model, existing } = live;
  const { boardId, nodes, section, meta } = locateWireframe(project, input.sectionId);
  const wireframe = nodes.at(section.id)?.y.get("wireframe");
  const proposals: unknown = wireframe instanceof Y.Map && wireframe.get("proposals");
  if (!(proposals instanceof Y.Array)) throw new ConflictError("Invalid proposal list");
  const generatedAt = new Date().toISOString();
  let index = meta.proposals.length;
  const labels = new Set(meta.proposals.map((p) => p.label));
  while (labels.has(labelFor(index))) index++;
  const proposal: WireframeProposal = previous ?? {
    id: newId(),
    label: labelFor(index),
    status: "active",
    createdAt: generatedAt,
    pages: [],
  };
  const pages = model.screens.map(({ key }) => {
    const prior = existing.get(key);
    const sourceDocId = ids.get(key);
    if (!sourceDocId || (prior && prior.sourceDocId !== sourceDocId))
      throw new ConflictError("Page source changed");
    const pageOrigin = {
      wireframeSectionId: section.id,
      proposalId: proposal.id,
      screenKey: key,
      generatedAt,
      detached: false,
    };
    return Page.parse(
      prior
        ? { ...prior, origin: pageOrigin }
        : {
            id: newId<"PageId">(),
            sourceDocId,
            name: key,
            kind: meta.pageKind,
            origin: pageOrigin,
            datasets: meta.dataset ? { wireframe: meta.dataset } : {},
            meta: { tags: [] },
            attachments: [],
            deterministic: true,
          },
    );
  });
  const obstacles: NodeBox[] = [];
  const frames = readZOrder(project, boardId).flatMap((id) => {
    const node = nodes.at(id)?.y;
    if (!node) return [];
    if (!previous) {
      const box = readNodeBox(node);
      if (box && box.type !== "connector" && id !== section.id) obstacles.push(box);
      return [];
    }
    if (node.get("type") !== "frame") return [];
    const frame = FrameNode.safeParse(nodes.get(id)).data;
    return frame?.id === id ? [frame] : [];
  });
  const priorPages = new Set(meta.proposals.flatMap((p) => p.pages.map((page) => page.pageId)));
  const breakpoints = readBreakpointSettings(project).breakpoints;
  const sizes = model.screens.map((s) =>
    s.sketches.map((k) => frameSizeFor(breakpoints.find((b) => b.id === k.breakpointId))),
  );
  const { left, y } = previous
    ? { left: 0, y: 0 }
    : placeRow(section, obstacles, priorPages, sizes.flat());
  let x = left;
  const rows = pages.map((page, i) => {
    const targets = new Map<string, FrameNode>();
    for (const size of sizes[i]!) {
      const bp = size.viewport.breakpointId!;
      if (previous) {
        const match = frames.find(
          (f) => f.pageId === page.id && f.snapshotId === null && f.viewport.breakpointId === bp,
        );
        if (match) targets.set(bp, match);
      } else {
        const frame = baseFrame(newId<"NodeId">(), page.id, { x, y }, size);
        if (meta.dataset) frame.dataset = "wireframe";
        targets.set(bp, frame);
        x += frame.w + GAP;
      }
    }
    return {
      screenKey: page.origin!.screenKey,
      pageId: page.id,
      frameIds: [...targets.values()].map((f) => f.id),
      targets,
    };
  });
  const byKey = new Map(rows.map((row) => [row.screenKey, row.targets]));
  const markers = new Map(sources.map((s) => [s.screenKey, s.markers]));
  const flowIds: FlowId[] = [];
  const unlinkedConnectorIds: NodeId[] = [];
  transact(project.doc, origin, () => {
    if (previous) {
      for (const page of pages) project.pages.at(page.id)!.set("origin", page.origin, origin);
      const pageIds = new Set(pages.map((p) => p.id));
      const frameIds = new Set(frames.filter((f) => pageIds.has(f.pageId)).map((f) => f.id));
      for (const flow of readFlows(project, boardId))
        if (flow.wireframeConnectorId && frameIds.has(flow.from.frameId))
          deleteFlow(project, boardId, flow.id, origin);
    } else {
      for (const page of pages) addPage(project, page, origin);
      for (const row of rows)
        for (const frame of row.targets.values()) addNode(project, boardId, frame, origin);
      proposal.pages = rows.map(({ screenKey, pageId }) => ({ screenKey, pageId }));
      proposals.push([proposal]);
      createConnector(project, boardId, {
        start: { nodeId: section.id, x: section.x + section.w, y: section.y },
        end: { nodeId: rows[0]!.frameIds[0]!, x: left, y },
        style: "curved",
        dashed: true,
        proposalId: proposal.id,
      });
    }
    for (const link of model.links) {
      const vid = markers.get(link.from.screenKey)?.get(link.from.blockId);
      if (!vid) {
        unlinkedConnectorIds.push(link.connectorId);
        continue;
      }
      const fromTargets = byKey.get(link.from.screenKey) ?? new Map<string, FrameNode>();
      const toTargets = byKey.get(link.toScreenKey) ?? new Map<string, FrameNode>();
      // A breakpoint added after the first generation has a sketch but no frame yet: report it.
      const lacksFrame = (screenKey: string, targets: Map<string, FrameNode>) =>
        (sizes[rows.findIndex((r) => r.screenKey === screenKey)] ?? []).some(
          (size) => !targets.has(size.viewport.breakpointId!),
        );
      if (
        (lacksFrame(link.from.screenKey, fromTargets) || lacksFrame(link.toScreenKey, toTargets)) &&
        !unlinkedConnectorIds.includes(link.connectorId)
      )
        unlinkedConnectorIds.push(link.connectorId);
      for (const [bp, from] of fromTargets) {
        const to = toTargets.get(bp);
        if (!to) continue;
        const id = createFlow(
          project,
          boardId,
          {
            from: { frameId: from.id, vid },
            to: { frameId: to.id },
            trigger: link.trigger,
            wireframeConnectorId: link.connectorId,
          },
          origin,
        );
        if (id) flowIds.push(id);
      }
    }
  });
  return {
    status: "created" as const,
    proposalId: proposal.id,
    label: proposal.label,
    pages: rows.map(({ screenKey, pageId, frameIds }) => ({ screenKey, pageId, frameIds })),
    flowIds,
    unlinkedConnectorIds,
  };
}
