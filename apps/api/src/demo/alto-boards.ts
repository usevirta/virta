import {
  AssetId,
  changeVote,
  endVoting,
  newId,
  startVoting,
  type BoardId,
  type NodeBase,
  type NodeId,
  type ProjectDocAccessor,
  type UserId,
} from "@virta/schema";
import {
  createConnector,
  createNode,
  createSection,
  createShape,
  createSticky,
  createText,
  nodeText,
  setWhiteboardFields,
  type StickyColor,
} from "@virta/schema/ops";
import * as Y from "yjs";

export type Authors = readonly [UserId, UserId, UserId];

export function box(
  project: ProjectDocAccessor,
  id: BoardId,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  fill: string,
) {
  const shape = createShape(project, id, { x, y, w, h, shape: "rect" });
  setWhiteboardFields(project, id, shape.id, { fill, stroke: "#52736b", strokeWidth: 2 });
  if (text) nodeText(project, id, shape.id)!.insert(0, text);
  return shape;
}

function arrow(
  project: ProjectDocAccessor,
  id: BoardId,
  from: NodeBase,
  to: NodeBase,
  caption: string,
) {
  const end = (node: NodeBase) => ({
    nodeId: node.id,
    x: node.x + node.w / 2,
    y: node.y + node.h / 2,
  });
  const link = createConnector(project, id, {
    start: end(from),
    end: end(to),
    stroke: "#245c4c",
    endCap: "arrow",
  });
  const label = project.boards.at(id)!.record("nodes")!.at(link.id)!.y.get("label");
  if (!(label instanceof Y.Text)) throw new Error("Missing connector label");
  label.insert(0, caption);
}

function note(
  project: ProjectDocAccessor,
  id: BoardId,
  authors: Authors,
  i: number,
  x: number,
  y: number,
  color: StickyColor,
  text: string,
) {
  return createSticky(project, id, {
    x,
    y,
    w: 320,
    h: 228,
    color,
    text,
    author: authors[i % authors.length]!,
  });
}

export function vote(
  project: ProjectDocAccessor,
  id: BoardId,
  authors: Authors,
  choices: NodeId[],
) {
  const board = project.boards.at(id)!;
  if (!startVoting(board, choices, 3)) throw new Error("No workshop choices");
  authors.forEach((author, i) => {
    for (const index of [
      [0, 2, 4],
      [1, 2, 3],
      [2, 4, 5],
    ][i]!)
      if (!changeVote(board, author, choices[index]!, 1))
        throw new Error("Invalid workshop ballot");
  });
  endVoting(board);
}

export const journey = [
  [
    "Discover",
    "A friend sends a photo of Seceda.",
    "Curious. Could we walk there together?",
    "The caption says Val Gardena. Where do we start?",
    "Name Ortisei beside the photo.",
    "save",
  ],
  [
    "Shortlist",
    "Compare Fanes and the Puez crossing.",
    "Unsure about the long descent.",
    "Kilometres alone make both days look alike.",
    "Pair ascent with hours on foot.",
    "pick",
  ],
  [
    "Reserve",
    "Check 14 June for a party of three.",
    "Nervous about splitting the group.",
    "Three places left. Does that include our guide?",
    "Count guest seats beside each date.",
    "book",
  ],
  [
    "Prepare",
    "Plan the bus from Badia to the trailhead.",
    "Relieved to have a meeting time.",
    "The signal drops on the way to Pederü.",
    "Send a printable meeting card.",
    "meet",
  ],
  [
    "Walk",
    "Stop at Rifugio Fanes for lunch.",
    "Hungry after the climb from the valley.",
    "I forgot to mention a nut allergy.",
    "Ask about lunch when we confirm.",
    "return",
  ],
  [
    "Remember",
    "Trade pictures after the last bus home.",
    "Proud of our first 780 m climb.",
    "The trip email only lists the date.",
    "Send a trail recap with the guide’s notes.",
    "share",
  ],
] as const;

export function journeyStage(
  project: ProjectDocAccessor,
  id: BoardId,
  authors: Authors,
  i: number,
  previous?: NodeBase,
) {
  const [title, action, feeling, pain, idea] = journey[i]!;
  const x = 340 + i * 500;
  if (!i) {
    createText(project, id, {
      x: 64,
      y: 32,
      w: 2350,
      h: 95,
      fontSize: 46,
      text: "From a saved photograph to a day on Fanes",
    });
    ["What I do", "How I feel", "Where I stall", "What might help"].forEach((text, j) =>
      createText(project, id, { x: 64, y: 418 + j * 328, w: 245, h: 110, fontSize: 28, text }),
    );
  }
  const stage = box(project, id, x, 166, 320, 100, title, "#dbece3");
  if (previous) arrow(project, id, previous, stage, journey[i - 1]![5]);
  let last: NodeBase = stage;
  const colors = ["blue", "yellow", "pink", "green"] as const;
  [action, feeling, pain, idea].forEach((text, j) => {
    const card = note(project, id, authors, i + j, x, 350 + j * 328, colors[j]!, text);
    arrow(project, id, last, card, ["does", "feels", "hits", "try"][j]!);
    last = card;
  });
  createSection(project, id, {
    name: i + 1 + " · " + title,
    x: x - 32,
    y: 124,
    w: 384,
    h: 1480,
    fill: i % 2 ? "gray" : "blue",
  });
  return { stage, choice: last.id };
}

export const retro = [
  [
    "Went well",
    "green",
    "green",
    [
      "Five testers found the Fanes itinerary on mobile.",
      "Lea checked the names of all twelve huts.",
      "The guide cards fit long Ladin surnames.",
      "Walk times survived the narrow phone layout.",
      "The dark Journal kept the ridge visible.",
      "Theo caught the wrong June departure.",
      "The Tre Cime print proof kept its margins.",
      "Maya paired every stop with a village.",
    ],
  ],
  [
    "To improve",
    "yellow",
    "pink",
    [
      "Two walkers mistook ascent for altitude.",
      "The Seceda lift fee surprised our first group.",
      "Lunch questions arrive after the kitchen closes.",
      "The bus stop is hard to spot at Pederü.",
      "The morning meeting card needs a landmark.",
      "The last seat looks like a group price.",
      "We have no rainy-day image for Braies.",
      "The guide handover missed a changed start.",
    ],
  ],
  [
    "Actions",
    "blue",
    "blue",
    [
      "Theo · 8 June\nTest the ascent label with three walkers.",
      "Maya · 9 June\nSeparate lifts from the guide fee.",
      "Lea · 10 June\nConfirm lunch requests with the hut.",
      "Theo · 11 June\nPhotograph the Pederü stop.",
      "Maya · 12 June\nCheck guest counts on the date picker.",
      "Lea · 13 June\nCall both guides before the first walk.",
      "Maya · 16 June\nAsk for a cloudy lake photograph.",
      "Theo · 17 June\nPrint the new departure sheet.",
    ],
  ],
] as const;

export function retroColumn(
  project: ProjectDocAccessor,
  id: BoardId,
  authors: Authors,
  i: number,
  prior?: NodeBase[],
) {
  const [title, fill, color, items] = retro[i]!;
  const x = 100 + i * 940;
  const header = box(project, id, x, 130, 696, 100, title, "#f7f5ed");
  if (prior) arrow(project, id, prior[0]!, header, i === 1 ? "review" : "assign");
  const cards = items.map((text, j) =>
    note(
      project,
      id,
      authors,
      i + j,
      x + (j % 2) * 376,
      292 + Math.floor(j / 2) * 278,
      color,
      text,
    ),
  );
  createSection(project, id, {
    name: "June release · " + title,
    x: x - 40,
    y: 80,
    w: 776,
    h: 1320,
    fill,
  });
  return [header, ...cards];
}

export const prints = [
  ["seceda", "Seceda · Leave space above the ridge for the title."],
  ["cime", "Tre Cime · Keep three distinct silhouettes."],
  ["braies", "Lago di Braies · Echo the shore in still water."],
  ["siusi", "Alpe di Siusi · Let the pasture fill the foreground."],
  ["sassolungo", "Sassolungo · Try the pink light before sunset."],
  ["puez", "Puez · Use a colder sky for long crossings."],
  ["fanes", "Fanes · Follow the stream through the valley."],
  ["hut", "Rifugio · A single red roof gives the eye a stop."],
] as const;

export function contactSheet(
  project: ProjectDocAccessor,
  id: BoardId,
  row: number,
  images: string[],
) {
  const y = 100 + row * 510;
  for (let col = 0; col < 4; col++) {
    const i = row * 4 + col;
    const x = 112 + col * 548;
    createNode(project, id, {
      id: newId(),
      type: "image",
      assetId: AssetId.parse(images[i]),
      x,
      y: y + 46,
      w: 500,
      h: 300,
      rotation: 0,
      locked: false,
    });
    createText(project, id, { x, y: y + 366, w: 496, h: 90, fontSize: 23, text: prints[i]![1] });
  }
  createSection(project, id, {
    name: row ? "Late light · ink and rose" : "First light · paper and pine",
    x: 64,
    y,
    w: 2240,
    h: 464,
    fill: row ? "violet" : "gray",
  });
}

export function paletteStudy(project: ProjectDocAccessor, id: BoardId, photo: string) {
  createNode(project, id, {
    id: newId(),
    type: "image",
    assetId: AssetId.parse(photo),
    x: 112,
    y: 1170,
    w: 970,
    h: 485,
    rotation: 0,
    locked: false,
  });
  createSection(project, id, {
    name: "Photographic reference",
    x: 64,
    y: 1120,
    w: 1066,
    h: 582,
    fill: "blue",
  });
  ["#152c38", "#f7f5ed", "#245c4c", "#122732", "#203c47", "#b8e4bf"].forEach((color, i) => {
    const x = 1244 + (i % 3) * 348,
      y = 1170 + Math.floor(i / 3) * 250;
    box(project, id, x, y, 310, 148, "", color);
    const name = ["Ink", "Paper", "Pine", "Night paper", "Night surface", "Night pine"][i]!;
    createText(project, id, {
      x,
      y: y + 162,
      w: 320,
      h: 74,
      fontSize: 22,
      text: name + " · " + color,
    });
  });
  createSection(project, id, {
    name: "Alto colors · day and night",
    x: 1196,
    y: 1120,
    w: 1108,
    h: 582,
    fill: "gray",
  });
}

export function typeStudy(project: ProjectDocAccessor, id: BoardId, authors: Authors) {
  createText(project, id, { x: 112, y: 1820, w: 980, h: 155, fontSize: 88, text: "Above Badia" });
  createText(project, id, {
    x: 112,
    y: 1980,
    w: 960,
    h: 96,
    fontSize: 32,
    text: "At first light the rock turns the colour of peaches.",
  });
  createText(project, id, {
    x: 112,
    y: 2070,
    w: 960,
    h: 55,
    fontSize: 20,
    text: "FIELD NOTES   /   ALTA BADIA   /   06:15",
  });
  const notes = [
    "Set place names in Georgia on the site.",
    "Use Instrument Sans for walking times.",
    "Keep the full village name on one line.",
  ].map((text, i) => note(project, id, authors, i, 1190 + i * 360, 1850, "yellow", text));
  createSection(project, id, {
    name: "Type scale · display, body and caption",
    x: 64,
    y: 1780,
    w: 2240,
    h: 390,
    fill: "green",
  });
  return notes;
}

export function workshopReview(project: ProjectDocAccessor, id: BoardId, authors: Authors) {
  const prompts = ["Check arrival", "Meet the guide", "Walk to lunch", "Head home"];
  const ideas = [
    "Match the bus to the Fanes start.",
    "Show Lea’s name and a landmark.",
    "Check the kitchen time at the hut.",
    "List the last stop in Badia.",
  ];
  let previous: NodeBase | undefined;
  prompts.forEach((title, i) => {
    const x = 112 + i * 590;
    const step = box(project, id, x, 3080, 320, 105, title, "#dbece3");
    if (previous) arrow(project, id, previous, step, ["08:00", "12:00", "15:30"][i - 1]!);
    const idea = note(project, id, authors, i, x, 3280, "violet", ideas[i]!);
    arrow(project, id, step, idea, "check");
    previous = step;
  });
  createSection(project, id, {
    name: "04 · Walk day rehearsal",
    x: 64,
    y: 3020,
    w: 2200,
    h: 540,
    fill: "green",
  });
}
