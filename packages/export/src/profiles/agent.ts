import { locate } from "@virta/render/html-ops";
import {
  Anchor,
  CommentBody,
  ConflictError,
  isKnownAction,
  type Action,
  type FrameNode,
  type Page,
  type PageSource,
  type ProjectDocAccessor,
  type Target,
} from "@virta/schema";
import {
  readBoards,
  readBoardNodes,
  readBreakpointSettings,
  readFlows,
  readFrameNode,
  readPageSnapshots,
  readSnapshot,
} from "@virta/schema/ops";
import { z } from "zod";
import { MAX_WARNINGS, type ExportWarning } from "../manifest";
import { slugBase, type exportPages } from "../pages";
import { template } from "./vite";
import type { FileTree } from "../file-tree";
import type { TokenResources } from "../tokens";
import type { FrameComponentDefinition } from "@virta/render";
import type { DefaultTreeAdapterTypes } from "parse5";

export interface ExportFrame extends TokenResources {
  signal: AbortSignal;
  project: ProjectDocAccessor;
  page: Page;
  source: PageSource;
  frame: FrameNode;
  components: readonly FrameComponentDefinition[];
}

const Thread = z.object({
  status: z.enum(["open", "resolved"]),
  anchor: Anchor,
  comments: z.array(CommentBody),
});

export interface AgentResources {
  renderFrame?: (input: ExportFrame) => Promise<Uint8Array>;
  /** Project-scoped threads, with deleted replies already excluded. */
  threads?: readonly z.input<typeof Thread>[];
}

function text(value: string) {
  return value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[\\`*_[\]<>|#]/g, "\\$&");
}

function content(node: DefaultTreeAdapterTypes.ChildNode): string {
  if ("value" in node) return node.value;
  if (!("tagName" in node) || ["script", "style"].includes(node.tagName)) return "";
  return node.childNodes.map(content).join(" ");
}

function pageLabels(html: string) {
  const { elements } = locate(html);
  return (vid: string) => {
    const node = elements.get(vid)?.node;
    const label = node?.attrs.find((a) => a.name === "aria-label" || a.name === "alt")?.value;
    return text((label || (node && content(node)) || "").slice(0, 100)) || `element ${vid}`;
  };
}

function step(action: Action, label: ReturnType<typeof pageLabels>) {
  if (!isKnownAction(action)) return "Replay the recorded action";
  const target = (item: Target) => ("vid" in item ? label(item.vid) : "the recorded element");
  const name = "target" in action && action.target ? target(action.target) : "the page";
  // Never copy typed values, storage, URLs or executable code into the notes.
  switch (action.t) {
    case "check":
      return `${action.checked ? "Check" : "Uncheck"} ${name}`;
    case "click":
      return `Click ${name}`;
    case "hover":
      return `Hover over ${name}`;
    case "focus":
      return `Focus ${name}`;
    case "blur":
      return `Move focus away from ${name}`;
    case "type":
      return `Type into ${name}`;
    case "press":
      return `Press the recorded key on ${name}`;
    case "select":
      return `Select an option in ${name}`;
    case "setValue":
      return `Set the value of ${name}`;
    case "upload":
      return `Upload files to ${name}`;
    case "scroll":
      return `Scroll ${name}`;
    case "drag":
      return `Drag ${target(action.from)}`;
    case "submit":
      return `Submit ${name}`;
    case "navigate":
      return "Navigate to the recorded location";
    case "wait":
      return action.for
        ? `Wait for ${target(action.for.target)} (${action.for.state})`
        : `Wait ${action.ms ?? 0} ms`;
    case "setAttr":
      return `Update an attribute on ${name}`;
    case "setClass":
      return `Update classes on ${name}`;
    case "setStorage":
      return `Update ${action.area} storage`;
    case "eval":
      return "Run the recorded script";
    case "forceState":
      return `Apply the recorded interaction state to ${name}`;
  }
}

function position(a: Anchor) {
  switch (a.kind) {
    case "board":
      return `(${a.x}, ${a.y})`;
    case "area":
      return `${a.frameId ?? "board"} (${a.rect.x}, ${a.rect.y}), ${a.rect.w} × ${a.rect.h}`;
    case "node":
      return `node ${a.nodeId} (${a.rx}, ${a.ry})`;
    case "element":
      return `frame ${a.frameId}, element ${a.vid} (${a.rx}, ${a.ry})`;
  }
}

// Bound sequential browser launches, PNGs retained in the file tree, and total
// capture time across all boards (including preparation and failed attempts).
const MAX_FRAMES = 100;
const MAX_SCREEN_BYTES = 64 * 1024 * 1024;
const CAPTURE_TIMEOUT_MS = 120_000;

async function captureScreen(
  render: NonNullable<AgentResources["renderFrame"]>,
  input: Omit<ExportFrame, "signal">,
  deadline: number,
) {
  const remaining = deadline - performance.now();
  const timeout = () => new ConflictError("Agent frame capture exceeded the 120 second deadline");
  if (remaining <= 0) throw timeout();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, Math.ceil(remaining));
  });
  let png;
  try {
    png = await Promise.race([render({ ...input, signal: controller.signal }), expired]);
  } catch {
    png = null;
  } finally {
    clearTimeout(timer);
  }
  // Synchronous work may finish after the deadline before the timer can fire.
  if (controller.signal.aborted || performance.now() >= deadline) throw timeout();
  return png;
}

export async function packageAgent(
  project: ProjectDocAccessor,
  entries: ReturnType<typeof exportPages>,
  tree: FileTree,
  resources: AgentResources & TokenResources,
  sources: ReadonlyMap<string, PageSource>,
  components: readonly FrameComponentDefinition[],
  includeComments: boolean,
  warnings: ExportWarning[],
) {
  const guide =
    template("agent/guide.txt") + entries.map(({ path }) => `\n- \`${path}\``).join("") + "\n";
  tree.set("AGENTS.md", guide);
  tree.set("CLAUDE.md", guide);
  const pages = new Map(entries.map((entry) => [entry.page.id, entry]));
  const labels = new Map(
    entries.map(({ page }) => [page.id, pageLabels(sources.get(page.id)!.html)]),
  );
  const states = ["# Page states"];
  for (const { page, slug } of entries) {
    states.push(`\n## ${text(page.name) || slug} (${slug})\n\n1. Open the default page.`);
    for (const snapshot of readPageSnapshots(project, page.id)) {
      states.push(`\n### ${text(snapshot.name)}\n\n1. Start from the default page.`);
      snapshot.actions.forEach((action, i) =>
        states.push(`${i + 2}. ${step(action, labels.get(page.id)!)}.`),
      );
    }
  }
  const flows = ["# Flows", ""];
  const { breakpoints } = readBreakpointSettings(project);
  const boards = readBoards(project);
  const describe = (frame: FrameNode) => {
    const entry = pages.get(frame.pageId)!;
    const snapshot = frame.snapshotId && readSnapshot(project, frame.snapshotId);
    return (
      (text(entry.page.name) || entry.slug) +
      (snapshot?.pageId === frame.pageId ? ` (${text(snapshot.name)})` : "")
    );
  };
  states.push("\n## Reference screens\n");
  const warn = (kind: "missing-frame" | "frame-capture-failed", frameId: string) => {
    if (warnings.length >= MAX_WARNINGS) return;
    if (warnings.some((w) => w.kind === kind && w.frameId === frameId)) return;
    warnings.push({ kind, frameId });
  };
  let frameCount = 0;
  let screenBytes = 0;
  const deadline = performance.now() + CAPTURE_TIMEOUT_MS;
  for (const board of boards) {
    for (const flow of readFlows(project, board.id)) {
      const from = readFrameNode(project, board.id, flow.from.frameId);
      if (!from || !pages.has(from.pageId)) continue;
      const label = labels.get(from.pageId)!(flow.from.vid);
      const triggers = {
        click: "click",
        hover: "hover over",
        press: "press",
        submit: "submit",
        keydown: `press ${text(flow.triggerParams?.key ?? "a key")} on`,
        "after-delay": `wait ${flow.triggerParams?.delayMs ?? 0} ms at`,
      };
      let destination;
      if ("frameId" in flow.to) {
        const to = readFrameNode(project, board.id, flow.to.frameId);
        if (!to || !pages.has(to.pageId)) continue;
        destination =
          describe(to) + (flow.presentation === "navigate" ? "" : ` [${flow.presentation}]`);
      } else
        destination = {
          back: "Go back",
          "close-overlay": "Close the overlay",
          url: "Open the linked URL",
        }[flow.to.action];
      flows.push(`- From ${describe(from)}, ${triggers[flow.trigger]} ${label} → ${destination}`);
    }
    for (const { id, box } of readBoardNodes(project, board.id)) {
      if (box.type !== "frame") continue;
      if (++frameCount > MAX_FRAMES)
        throw new ConflictError(`Agent export exceeds the limit of ${MAX_FRAMES} frames`);
      const frame = readFrameNode(project, board.id, id);
      const entry = frame && pages.get(frame.pageId);
      if (!frame || !entry) {
        warn("missing-frame", id);
        continue;
      }
      if (!resources.renderFrame) throw new ConflictError("Missing export frame renderer");
      const snapshot = frame.snapshotId && readSnapshot(project, frame.snapshotId);
      const state =
        snapshot?.pageId === frame.pageId ? slugBase(snapshot.name, "state") : "default";
      const { width, breakpointId } = frame.viewport;
      const breakpoint = breakpoints.find((b) => b.id === breakpointId);
      const size = breakpoint ? slugBase(breakpoint.name, "viewport") : `${Math.round(width)}px`;
      const base = `${entry.slug}__${state.slice(0, 60)}__${size.slice(0, 60)}`;
      let name = base;
      for (let n = 2; tree.has(`design/screens/${name}.png`); n++) name = `${base}-${n}`;
      const png = await captureScreen(
        resources.renderFrame,
        {
          project,
          frame,
          page: entry.page,
          source: sources.get(frame.pageId)!,
          components,
          libraryTokens: resources.libraryTokens,
        },
        deadline,
      );
      if (!png) {
        warn("frame-capture-failed", id);
        continue;
      }
      screenBytes += png.byteLength;
      if (screenBytes > MAX_SCREEN_BYTES)
        throw new ConflictError("Agent export exceeds the 64 MiB total PNG limit");
      tree.set(`design/screens/${name}.png`, png);
      states.push(
        `- ${text(board.name)} / ${describe(frame)} (${width}px, ${id}): [View screen](screens/${name}.png)`,
      );
    }
  }
  tree.set("design/states.md", states.join("\n") + "\n");
  tree.set("design/flows.md", flows.join("\n") + "\n");
  if (includeComments) {
    const notes = ["# Open comments"];
    for (const thread of z.array(Thread).parse(resources.threads ?? [])) {
      const board = boards.find((b) => b.id === thread.anchor.boardId);
      if (!board || thread.status !== "open" || !thread.comments.length) continue;
      notes.push(`\n## ${text(board.name)} · ${position(thread.anchor)}\n`);
      for (const body of thread.comments)
        notes.push(
          "> " + text(body.nodes.map((n) => (n.type === "text" ? n.text : `[${n.type}]`)).join("")),
        );
    }
    tree.set("design/comments.md", notes.join("\n") + "\n");
  }
}
