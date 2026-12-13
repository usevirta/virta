import {
  addNode,
  addPage,
  newId,
  Vid,
  type DocId,
  type PageSource,
  type Flow,
  type FrameNode,
  type ProjectDocAccessor,
  type Action,
} from "@virta/schema";
import {
  baseFrame,
  createBoard,
  createFlow,
  createStartingPoint,
  createSnapshot,
  readBreakpointSettings,
  frameSizeFor,
  setFrameSnapshot,
  setFrameModes,
} from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import { booking } from "./alto-booking";
import { dashboard } from "./alto-dashboard";
import { sheets } from "./alto-ds-sheets";
import { newsletter, winter } from "./alto-editorial";
import type { altoLibrary, altoSystem } from "./alto-system";

type Link = { vid: string; to: string | Extract<Flow["to"], { action: string }> } & Partial<
  Pick<
    Flow,
    | "animation"
    | "presentation"
    | "trigger"
    | "triggerParams"
    | "overlayPosition"
    | "closeOnOutsideClick"
  >
>;
export type ScreenSpec = {
  name: string;
  html: string;
  css?: string;
  js?: string;
  links?: Link[];
  start?: string;
  mode?: "dark" | "contrast";
  width?: number;
  height?: number;
  snapshots?: { name: string; actions: Action[] }[];
};
export type ProductBoard = {
  name: string;
  css: string;
  devices: ("desktop" | "mobile")[];
  columns: number;
  pages: ScreenSpec[];
  kind?: "email";
};

const baseCss = `*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:500 16px/1.45 var(--type-sans),sans-serif;font-variant-numeric:tabular-nums}
h1,h2,h3,p{margin:0}
h1,h2{font:400 44px/1.04 var(--type-serif),serif;letter-spacing:-.035em;text-wrap:balance}
h2{font-size:30px}
a{color:inherit;text-underline-offset:4px}
`;
const controlsCss = `button,input,select{font:inherit;color:inherit;accent-color:var(--pine)}
button,summary{cursor:pointer}
:focus-visible{outline:2px solid var(--pine);outline-offset:3px}
::selection{background:var(--pine);color:var(--paper)}
small{color:var(--muted);font-size:14px}
.brand{display:inline-flex;align-items:center;gap:6px;letter-spacing:-.04em;font-size:26px;font-weight:700}
.brand img{width:34px}
[data-mode-alto=dark] .brand img{filter:brightness(0) invert(1)}
.row{display:flex;justify-content:space-between;align-items:center;gap:var(--space-compact)}
.stack{display:grid;align-content:start;gap:var(--space-inset)}
.photo{display:block;width:100%;object-fit:cover;border-radius:var(--radius-card)}
.field{display:grid;gap:6px;font-weight:600}
.field input{width:100%;padding:14px;border:1px solid var(--muted);border-radius:var(--radius-field);background:var(--surface);font-weight:400}
.submit{border:0;border-radius:var(--radius-pill);background:var(--action);color:var(--label);padding:16px 24px;font-weight:600}
.submit:hover{background:var(--pine)}
.error{display:none;color:var(--alert);font-size:14px}
.field input:invalid:not(:placeholder-shown){border-color:var(--alert)}
.field input:invalid:not(:placeholder-shown)+.error{display:block}`;

// Create each source once. Breakpoints and recorded states share the editable page.
export async function prepareProducts(
  kit: ReturnType<typeof altoLibrary>,
  page: (source: PageSource) => Promise<DocId>,
) {
  const boards = [sheets(kit), booking, dashboard, newsletter, winter];
  const sources = new Map<ScreenSpec, DocId>();
  for (const board of boards)
    for (const screen of board.pages) {
      const html = normalizeVids(screen.html).html;
      for (const { vid } of screen.links ?? [])
        if (!html.includes(`data-vid="${vid}"`))
          throw new Error(`Missing ${vid} in ${screen.name}`);
      sources.set(
        screen,
        await page({
          html,
          css:
            baseCss + (board.kind === "email" ? "" : controlsCss) + board.css + (screen.css ?? ""),
          js: screen.js ?? "",
          managedCss: "",
        }),
      );
    }
  return (project: ProjectDocAccessor, system: ReturnType<typeof altoSystem>) => {
    for (const board of boards) {
      const boardId = createBoard(project, board.name);
      const pages = board.pages.map((screen) =>
        addPage(
          project,
          {
            id: newId(),
            name: screen.name,
            kind: board.kind ?? "screen",
            sourceDocId: sources.get(screen)!,
            attachments: [],
            datasets: {},
            meta: { title: screen.name + " · Alto", tags: [] },
            deterministic: true,
          },
          "user",
        ),
      );
      let y = 80;
      for (const device of board.devices) {
        const bp = readBreakpointSettings(project).breakpoints.find((b) => b.id === device)!;
        const frames = new Map<string, FrameNode>();
        const routes: { frame: FrameNode; links: Link[] }[] = [];
        let column = 0,
          rowHeight = 0;
        function place(
          screen: ScreenSpec,
          index: number,
          snapshot?: NonNullable<ScreenSpec["snapshots"]>[number],
        ) {
          const size = frameSizeFor(bp);
          if (screen.width || screen.height) {
            size.w = screen.width ?? size.w;
            size.h = screen.height ?? size.h;
            size.viewport = { width: size.w, height: size.h };
          }
          if (column === board.columns) {
            column = 0;
            y += rowHeight + 100;
            rowHeight = 0;
          }
          const frame = baseFrame(
            newId(),
            pages[index]!.id,
            { x: 64 + column * (bp.width + 100), y },
            size,
          );
          column++;
          rowHeight = Math.max(rowHeight, size.h);
          addNode(project, boardId, frame, "user");
          if (screen.mode)
            setFrameModes(project, boardId, frame.id, {
              [system.collectionId]: system[screen.mode],
            });
          if (snapshot) {
            const state = createSnapshot(project, { pageId: frame.pageId, ...snapshot });
            if (!state) throw new Error(snapshot.name);
            setFrameSnapshot(project, boardId, frame.id, state.id);
          } else if (screen.start)
            createStartingPoint(project, boardId, {
              frameId: frame.id,
              name: screen.start + (board.devices.length > 1 ? " · " + device : ""),
            });
          frames.set(snapshot?.name ?? screen.name, frame);
          routes.push({ frame, links: screen.links ?? [] });
        }
        board.pages.forEach((screen, index) => place(screen, index));
        board.pages.forEach((screen, index) =>
          screen.snapshots?.forEach((state) => place(screen, index, state)),
        );
        y += rowHeight + 140;
        for (const { frame, links } of routes)
          for (const { vid, to, ...options } of links) {
            const target = typeof to === "string" ? { frameId: frames.get(to)!.id } : to;
            if (
              !createFlow(project, boardId, {
                from: { frameId: frame.id, vid: Vid.parse(vid) },
                to: target,
                ...options,
              })
            )
              throw new Error("Missing Alto link " + vid);
          }
      }
    }
  };
}
