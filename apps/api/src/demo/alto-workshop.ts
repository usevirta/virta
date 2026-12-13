import {
  AssetId,
  changeVote,
  controlTimer,
  endVoting,
  LibraryId,
  newId,
  startTimer,
  startVoting,
  type CollectionId,
  type DocId,
  type NodeBase,
  type NodeId,
  projectDocToJSON,
  type PageSource,
  type ProjectDocAccessor,
  type UserId,
} from "@virta/schema";
import {
  adoptIntoSections,
  adoptWireframeProposal,
  createBoard,
  createConnector,
  createNode,
  createSection,
  createShape,
  createSticky,
  createText,
  locateWireframe,
  markWireframe,
  nodeText,
  planProposalSources,
  prepareProposal,
  publishProposal,
  setShapeLayout,
  setShapeSemantic,
  setWhiteboardFields,
  setWireframeScreen,
  updateWireframe,
} from "@virta/schema/ops";

const stages = [
  ["Discover", "Lead with the view from the pass.", "Show the nearest village.", "yellow"],
  ["Compare", "Show walking time before distance.", "Add total ascent to every card.", "green"],
  ["Choose", "Keep the day plan one tap away.", "Name the lunch stop.", "blue"],
  ["Reserve", "Show remaining places by date.", "Ask for an email only.", "pink"],
] as const;

const sketches = [
  {
    key: "Pick a walk",
    blocks: [
      ["heading", "{{trail}}"],
      ["image", "Plateau view"],
      ["paragraph", "{{duration}} · {{price}}"],
      ["button", "See dates"],
    ],
  },
  {
    key: "Pick a date",
    blocks: [
      ["heading", "Choose a date"],
      ["list", "{{date}} · {{places}} left"],
      ["input", "Contact email"],
      ["button", "Change walk"],
    ],
  },
] as const;

export function altoWorkshop(
  project: ProjectDocAccessor,
  admin: UserId,
  editor: UserId,
  photo: string,
  collectionId: CollectionId,
  libraryId: string,
) {
  const boardId = createBoard(project, "Trail planning workshop");
  const board = project.boards.at(boardId)!;
  function arrow(from: NodeBase, to: NodeBase) {
    const end = (n: NodeBase) => ({ nodeId: n.id, x: n.x + n.w / 2, y: n.y + n.h / 2 });
    createConnector(project, boardId, {
      start: end(from),
      end: end(to),
      endCap: "arrow",
      stroke: "#386859",
    });
  }
  function box(x: number, y: number, w: number, h: number, text: string, fill: string) {
    const shape = createShape(project, boardId, { shape: "rect", x, y, w, h });
    setWhiteboardFields(project, boardId, shape.id, { fill, stroke: "#52736b", strokeWidth: 2 });
    if (text) nodeText(project, boardId, shape.id)!.insert(0, text);
    return shape;
  }
  const notes: NodeId[] = [];
  let previous: NodeBase | undefined;
  stages.forEach(([title, first, second, color], i) => {
    const x = 120 + 410 * i;
    const stage = box(x, 390, 300, 108, title, "#dbece3");
    if (previous) arrow(previous, stage);
    previous = stage;
    const idea = createSticky(project, boardId, {
      x,
      y: 100,
      w: 300,
      h: 218,
      color,
      author: admin,
      text: first,
    });
    const detail = createSticky(project, boardId, {
      x,
      y: 570,
      w: 300,
      h: 218,
      color: i % 2 ? "violet" : "yellow",
      author: editor,
      text: second,
    });
    notes.push(idea.id, detail.id);
    arrow(idea, stage);
    arrow(stage, detail);
  });
  createSection(project, boardId, {
    name: "01 · The hiker’s journey",
    x: 64,
    y: 48,
    w: 1642,
    h: 800,
    fill: "green",
  });
  createNode(project, boardId, {
    id: newId(),
    type: "image",
    assetId: AssetId.parse(photo),
    x: 1840,
    y: 100,
    w: 620,
    h: 390,
    rotation: 0,
    locked: false,
  });
  createText(project, boardId, {
    x: 1840,
    y: 540,
    w: 615,
    h: 245,
    fontSize: 34,
    text: "Which details help hikers decide?\nGive three votes to the ideas you’d put on the first screen.",
  });
  createSection(project, boardId, {
    name: "02 · Photo direction and voting",
    x: 1780,
    y: 48,
    w: 740,
    h: 800,
    fill: "blue",
  });
  startVoting(board, notes, 3);
  for (const index of [0, 2, 4]) changeVote(board, admin, notes[index]!, 1);
  for (const index of [2, 3, 6]) changeVote(board, editor, notes[index]!, 1);
  endVoting(board);
  const now = Date.now();
  startTimer(board, admin, 10, now - 120000);
  controlTimer(board, "pause", now);

  const section = createSection(project, boardId, {
    name: "03 · From trail to date",
    x: 64,
    y: 990,
    w: 1030,
    h: 850,
    fill: "gray",
  });
  markWireframe(project, boardId, section.id, true);
  updateWireframe(project, boardId, section.id, {
    brief:
      "Compare a photo-led trail card with a compact itinerary. Show duration and price before the date picker. Let hikers change the walk without leaving the booking journey.",
    target: { breakpointId: "mobile" },
    tokenCollections: [collectionId],
    libraries: [LibraryId.parse(libraryId)],
    dataset: {
      trail: "Fanes plateau",
      duration: "6 hours",
      price: "€145",
      date: "14 June",
      places: 3,
    },
  });
  const panels = sketches.map(({ key, blocks }, i) => {
    const x = 116 + 530 * i;
    const screen = box(x, 1040, 390, 744, "", "#ffffff");
    adoptIntoSections(project, boardId, [screen.id]);
    setWireframeScreen(project, boardId, screen.id, { key, breakpointId: "mobile" });
    setShapeLayout(project, boardId, screen.id, {
      layout: { kind: "column", gap: 24, padding: 24 },
    });
    const shapes = blocks.map(([semantic, text], j) => {
      const block = box(
        x + 24,
        1100 + [0, 118, 392, 510][j]!,
        342,
        j === 1 ? 250 : 94,
        text,
        j === 3 ? "#c5e1ce" : "#e7edf0",
      );
      setShapeSemantic(project, boardId, block.id, semantic);
      return block;
    });
    adoptIntoSections(
      project,
      boardId,
      shapes.map((block) => block.id),
    );
    return { screen, button: shapes[3]! };
  });
  arrow(panels[0]!.button, panels[1]!.screen);
  arrow(panels[1]!.button, panels[0]!.screen);
  const proposals = (["A", "B"] as const).map((label) => {
    const css = `
      body{margin:0;padding:var(--space-gutter);font:500 18px/1.5 var(--type-sans),sans-serif;color:var(--ink);background:var(--paper)}
      main{display:grid;gap:var(--space-gutter)}
      h1{font:400 52px/1 Georgia,serif;letter-spacing:-.05em;margin:0}
      img{width:100%;height:${label === "A" ? 320 : 140}px;object-fit:cover;border-radius:var(--radius-card)}
      p{margin:0;padding:var(--space-inset);border-block:1px solid}
      ${label === "B" ? "img{order:1}alto-button{order:2}p{font-size:25px}" : ""}`;
    const ready = prepareProposal(project, {
      sectionId: section.id,
      mode: "side-by-side",
      pages: sketches.map(({ key, blocks }, i) => ({
        screenKey: key,
        css,
        html: `<main><small class="ts-caption">Alto / Option ${label}</small><h1>${blocks[0][1]}</h1>
      ${i === 0 ? '<img src="asset://@dolomites" alt="Fanes plateau"><p>{{duration}} · {{price}}</p>' : '<p>{{date}} · {{places}} left</p><alto-input label="Contact email"></alto-input>'}
      <alto-button data-wf="${panels[i]!.button.id}" kind="solid" size="${label === "A" ? "large" : "small"}">${blocks[3][1]}</alto-button></main>`,
      })),
    });
    if (ready.status !== "ready") throw new Error("Cannot prepare the trail workshop");
    return { ready, sources: planProposalSources(ready, new Map()) };
  });
  return { boardId, sectionId: section.id, proposals };
}

export async function completeAltoWorkshop(
  workshop: ReturnType<typeof altoWorkshop>,
  store: {
    page: (source: PageSource, actor: "agent") => Promise<DocId>;
    edit: <T>(actor: "user" | "agent", apply: (project: ProjectDocAccessor) => T) => Promise<T>;
    version: (name?: string) => Promise<unknown>;
  },
) {
  await store.version("Trail workshop");
  const datasets: Record<string, string> = {};
  for (const plan of workshop.proposals) {
    const ids = new Map<string, DocId>();
    for (const entry of plan.sources)
      ids.set(entry.screenKey, await store.page(entry.source, "agent"));
    const proposal = await store.edit("agent", (project) => {
      const result = publishProposal(project, plan.ready, plan.sources, ids, "agent");
      if (result.unlinkedConnectorIds.length || result.flowIds.length !== 2)
        throw new Error("Incomplete trail proposal");
      for (const page of Object.values(projectDocToJSON(project.doc).pages)) {
        const [dataset] = Object.keys(page.datasets);
        if (dataset) datasets[page.id] = dataset;
      }
      return result;
    });
    await store.version();
    // Adopt before publishing B so the comparison keeps both sets of frames.
    if (proposal.label === "A") {
      await store.edit("user", (project) => {
        const { boardId, meta } = locateWireframe(project, workshop.sectionId);
        adoptWireframeProposal(
          { project, role: "editor" },
          boardId,
          workshop.sectionId,
          proposal.proposalId,
          meta.proposals,
        );
      });
      await store.version("Photo-led booking adopted");
    }
  }
  return { staticLinks: true, datasets };
}
