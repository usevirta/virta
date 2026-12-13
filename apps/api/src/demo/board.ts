import {
  addComponent,
  addNode,
  addPage,
  BoardId,
  changeVote,
  controlTimer,
  DocId,
  endVoting,
  newId,
  Page,
  projectDocToJSON,
  startTimer,
  startVoting,
  UserId,
  Vid,
  type Component,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  adoptIntoSections,
  baseFrame,
  createConnector,
  createFlow,
  createSection,
  createShape,
  createSnapshot,
  createStartingPoint,
  createSticky,
  editFontFace,
  frameSizeFor,
  markWireframe,
  readBreakpointSettings,
  renameBoard,
  setDefaultFont,
  setFrameSnapshot,
  setShapeSemantic,
  setWhiteboardFields,
  updateWireframe,
} from "@virta/schema/ops";
import { addMode, createCollection, createVariable } from "@virta/tokens";
import { catalog, type Product } from "./content";

export function palette(project: ProjectDocAccessor, brand: "ridge" | "post" | "press") {
  const { collectionId, modeId } = createCollection(
    project,
    {
      name: brand === "ridge" ? "Alpine" : brand === "press" ? "Press" : "Letter",
      modeName: "Light",
    },
    "user",
  );
  const dark = addMode(project, collectionId, "Dark", "user");
  const colors =
    brand === "ridge" ? ["#173f33", "#faf6e9", "#215444"] : ["#39271f", "#fff9eb", "#a83825"];
  const night =
    brand === "ridge" ? ["#f2ecd8", "#0f2620", "#3f8a70"] : ["#f3e6d3", "#211c1a", "#e0674d"];
  ["ink", "paper", "accent"].forEach((key, i) => {
    createVariable(
      project,
      collectionId,
      {
        name: brand === "press" ? "press/" + key : key,
        type: "color",
        values: { [modeId]: colors[i]!, [dark]: night[i]! },
      },
      "user",
    );
  });
}

function workshop(project: ProjectDocAccessor, id: BoardId, admin: UserId, editor: UserId) {
  const board = project.boards.at(id)!;
  const sections: NodeId[] = [];
  const notes = [
    "Show the remaining bikes before people choose a time.",
    "Hold a bike for five minutes while the rider checks out.",
  ].map((text, index) => {
    const x = 1000 + index * 460;
    const section = createSection(project, id, {
      name: index ? "Confirm a bike" : "Browse classes",
      x,
      y: 80,
      w: 400,
      h: 560,
    });
    sections.push(section.id);
    markWireframe(project, id, section.id, true);
    updateWireframe(project, id, section.id, { brief: text, target: { breakpointId: "mobile" } });
    const blocks = (["heading", index ? "map" : "list", "button"] as const).map((semantic, i) => {
      const shape = createShape(project, id, {
        x: x + 30,
        y: [125, 220, 532][i]!,
        w: 340,
        h: i === 1 ? 290 : 70,
        shape: "rect",
      });
      setShapeSemantic(project, id, shape.id, semantic);
      setWhiteboardFields(project, id, shape.id, {
        fill: i === 2 ? "#bdabff" : "#f2effa",
        stroke: "#76668f",
        strokeWidth: 2,
      });

      return shape.id;
    });
    adoptIntoSections(project, id, blocks);
    return createSticky(project, id, {
      text,
      x,
      y: 700,
      w: 400,
      h: 215,
      color: index ? "green" : "yellow",
      author: index ? editor : admin,
    }).id;
  });
  createConnector(project, id, {
    start: { nodeId: sections[0], anchor: "right", x: 1400, y: 360 },
    end: { nodeId: sections[1], anchor: "left", x: 1460, y: 360 },
    stroke: "#76668f",
  });
  startVoting(board, notes, 2);
  changeVote(board, admin, notes[0]!, 1);
  changeVote(board, editor, notes[1]!, 1);
  changeVote(board, editor, notes[0]!, 1);
  endVoting(board);
  const now = Date.now();
  startTimer(board, admin, 10, now - 120000);
  controlTimer(board, "pause", now);
}

export function buildBoard(
  project: ProjectDocAccessor,
  product: Product,
  sources: [string, string],
  admin: string,
  editor: string,
  font?: string,
  component?: Component,
) {
  const boardId = BoardId.parse(project.boards.ids()[0]);
  const { screens, name } = catalog[product];
  renameBoard(project, boardId, name);
  if (product === "ridge" || product === "post") palette(project, product);
  if (font) {
    editFontFace(project, font, "Instrument Sans", {}, "user");
    setDefaultFont(project, "Instrument Sans", "user");
  }
  if (component) addComponent(project, component, "user");
  if (product === "loop") workshop(project, boardId, UserId.parse(admin), UserId.parse(editor));
  const breakpoints = readBreakpointSettings(project).breakpoints;
  const width = product === "loop" ? 390 : product === "post" ? 640 : 1440;
  function place(index: 0 | 1) {
    const page = addPage(
      project,
      Page.parse({
        id: newId(),
        name: screens[index],
        kind: product === "post" && index === 0 ? "email" : "screen",
        sourceDocId: DocId.parse(sources[index]),
        attachments: [],
        datasets: {},
        meta: { title: screens[index], tags: [] },
        deterministic: true,
      }),
      "user",
    );
    const at = { x: 64 + index * (width + 80), y: 80 };
    const size = frameSizeFor(
      breakpoints.find((bp) => bp.width === width) ?? { id: "letter", width, name: "Letter" },
    );
    if (product === "post") size.viewport = { width, height: "auto" };
    const frame = baseFrame(newId(), page.id, at, size);
    addNode(project, boardId, frame, "user");
    if (product === "ridge") {
      let x = at.x;
      for (const bp of breakpoints.filter((bp) => bp.width !== width)) {
        addNode(
          project,
          boardId,
          baseFrame(newId(), page.id, { x, y: 1200 }, frameSizeFor(bp)),
          "user",
        );
        x += bp.width + 80;
      }
    }
    if (product === "relay") {
      const snapshot = createSnapshot(project, {
        pageId: page.id,
        name: "Pending payouts",
        actions: [{ t: "click", target: { vid: Vid.parse("filter01") } }],
      });
      if (!snapshot) throw new Error("Missing payout snapshot");
      const filtered = baseFrame(newId(), page.id, { ...at, y: 1160 }, size);
      addNode(project, boardId, filtered, "user");
      setFrameSnapshot(project, boardId, filtered.id, snapshot.id);
    }
    return frame;
  }
  const first = place(0),
    second = place(1);
  if (!createStartingPoint(project, boardId, { frameId: first.id, name: screens[0] }))
    throw new Error("Missing start");
  function link(from: typeof first, to: typeof first, back: boolean) {
    if (
      !createFlow(project, boardId, {
        from: { frameId: from.id, vid: Vid.parse("next0001") },
        to: { frameId: to.id },
        animation: back ? "slide-right" : product === "relay" ? "smart" : "dissolve",
        durationMs: 360,
      })
    )
      throw new Error("Invalid demo flow");
  }
  link(first, second, false);
  link(second, first, true);
  projectDocToJSON(project.doc);
  return { boardId, frameId: first.id };
}
