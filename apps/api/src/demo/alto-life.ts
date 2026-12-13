import {
  LibraryId,
  type BoardId,
  type CollectionId,
  type DocId,
  type NodeBase,
  type NodeId,
  type PageSource,
  type ProjectDocAccessor,
  type UserId,
} from "@virta/schema";
import {
  adoptIntoSections,
  adoptWireframeProposal,
  createBoard,
  createSection,
  locateWireframe,
  markWireframe,
  planProposalSources,
  prepareProposal,
  publishProposal,
  setShapeLayout,
  setShapeSemantic,
  setWireframeScreen,
  updateWireframe,
} from "@virta/schema/ops";
import {
  box,
  contactSheet,
  journey,
  journeyStage,
  paletteStudy,
  retro,
  retroColumn,
  typeStudy,
  vote,
  workshopReview,
  type Authors,
} from "./alto-boards";
import { addGuide, fieldGuides, guideSource, recordGuide } from "./alto-life-pages";

type Actor = "agent" | "user";
type Store = {
  page: (source: PageSource, actor: Actor) => Promise<DocId>;
  edit: <T>(user: UserId, actor: Actor, apply: (project: ProjectDocAccessor) => T) => Promise<T>;
  version: (
    user: UserId,
    actor: Actor,
    name: string,
    description: string,
  ) => Promise<{ id: string }>;
  auto: () => Promise<unknown>;
};

const briefs = [
  {
    title: "Meet at Pederü",
    brief:
      "Make the meeting point easy to recognise on a phone. Compare a landscape with a time-first card for the Fanes group.",
    dataset: {
      place: "Pederü",
      time: "08:00",
      detail: "Look for Lea by the bus shelter opposite the inn. We leave for Fanes at 08:15.",
    },
    image: "fanes",
    tag: "14 June · Arrival",
    action: "See the walk",
    href: "trail-detail",
  },
  {
    title: "Lunch at the hut",
    brief:
      "Let walkers plan lunch at Rifugio Fanes. Compare a hut illustration with a compact reminder of the lunch time.",
    dataset: {
      place: "Rifugio Fanes",
      time: "12:15",
      detail:
        "We have a table for eight. Tell Lea about dietary needs when you confirm your place.",
    },
    image: "hut",
    tag: "14 June · Lunch",
    action: "Review my date",
    href: "booking",
  },
] as const;

function sketch(
  project: ProjectDocAccessor,
  boardId: BoardId,
  i: number,
  collectionId: CollectionId,
  libraryId: string,
) {
  const { title, brief, dataset } = briefs[i]!;
  const x = 64 + i * 1280;
  const section = createSection(project, boardId, {
    name: "0" + (5 + i) + " · " + title,
    x,
    y: 3720,
    w: 494,
    h: 860,
    fill: "gray",
  });
  markWireframe(project, boardId, section.id, true);
  updateWireframe(project, boardId, section.id, {
    brief,
    dataset,
    target: { breakpointId: "mobile" },
    tokenCollections: [collectionId],
    libraries: [LibraryId.parse(libraryId)],
  });
  const screen = box(project, boardId, x + 52, 3770, 390, 760, "", "#ffffff");
  adoptIntoSections(project, boardId, [screen.id]);
  setWireframeScreen(project, boardId, screen.id, { key: title, breakpointId: "mobile" });
  setShapeLayout(project, boardId, screen.id, { layout: { kind: "column", gap: 24, padding: 24 } });
  const blocks = [
    ["heading", "{{place}}", 90],
    ["image", i ? "Hut at noon" : "Fanes valley", 242],
    ["paragraph", "{{time}} · {{detail}}", 172],
    ["button", briefs[i]!.action, 84],
  ] as const;
  let y = 3812;
  const ids = blocks.map(([semantic, text, h]) => {
    const block = box(
      project,
      boardId,
      x + 76,
      y,
      342,
      h,
      text,
      semantic === "button" ? "#c5e1ce" : "#e7edf0",
    );
    y += h + 24;
    setShapeSemantic(project, boardId, block.id, semantic);
    return block.id;
  });
  adoptIntoSections(project, boardId, ids);
  return section.id;
}

function prepare(project: ProjectDocAccessor, sectionId: NodeId, i: number, compact: boolean) {
  const { title, image, tag, action, href } = briefs[i]!;
  const picture = `<img alt="" src="asset://@${image}">`;
  const html = `<main><alto-tag>${tag}</alto-tag>
  ${compact ? "" : picture}<h1>${compact ? "{{time}}" : "{{place}}"}</h1>
  <h2>${compact ? "{{place}}" : "{{time}}"}</h2><p>{{detail}}</p>
  <alto-button href="${href}.html" size="small" kind="solid">${action}</alto-button>${compact ? picture : ""}</main>`;
  const css = `
  body{margin:0;color:var(--ink);background:var(--paper);font:500 18px/1.5 var(--type-sans),sans-serif}
  main{padding:var(--space-gutter);display:grid;gap:18px}
  h1,h2,p{margin:0}h1{font:400 ${compact ? 88 : 52}px/1 Georgia,serif;letter-spacing:-.04em}
  h2{border-top:1px solid var(--pine);padding-top:16px;font-variant-numeric:tabular-nums}
  img{width:100%;height:${compact ? 148 : 264}px;object-fit:cover;border-radius:var(--radius-card)}
  ${compact ? "h1{margin-top:42px}img{margin-top:24px}" : ""}`;
  const ready = prepareProposal(project, {
    sectionId,
    mode: "side-by-side",
    pages: [{ screenKey: title, html, css }],
  });
  if (ready.status !== "ready") throw new Error("Cannot prepare " + title);
  return { ready, sources: planProposalSources(ready, new Map()) };
}

export async function buildAltoLife(
  store: Store,
  authors: Authors,
  site: { boardId: BoardId; collectionId: CollectionId },
  workshop: BoardId,
  libraryId: string,
  photo: string,
  images: string[],
) {
  const [maya, theo, lea] = authors;
  const datasets: Record<string, string> = {};
  // Every milestone captures a different document cut. The database owns capture time.
  async function milestone<T>(
    author: UserId,
    name: string,
    description: string,
    apply: (p: ProjectDocAccessor) => T,
    actor: Actor = "user",
  ) {
    const result = await store.edit(author, actor, apply);
    const version = await store.version(author, actor, name, description);
    return { result, version };
  }
  const map = await store.edit(maya, "user", (p) => createBoard(p, "Hiker journey map"));
  const choices: NodeId[] = [];
  let previous: NodeBase | undefined;
  for (const [i, [title, , , pain, idea]] of journey.entries()) {
    const step: ReturnType<typeof journeyStage> = await store.edit(authors[i % 3]!, "user", (p) =>
      journeyStage(p, map, authors, i, previous),
    );
    previous = step.stage;
    choices.push(step.choice);
    if (i === 2) await store.auto();
    else
      await store.version(
        authors[i % 3]!,
        "user",
        "Journey · " + title,
        4 + i + " May · " + pain + " " + idea,
      );
  }
  await milestone(
    maya,
    "Guest seat vote",
    "11 May · Keep the guest count with the departure date.",
    (p) => vote(p, map, authors, choices),
  );
  const mood = await store.edit(theo, "user", (p) => createBoard(p, "Brand moodboard"));
  await milestone(
    theo,
    "First light",
    "12 May · Compare the green pastures with a pale sky at Braies.",
    (p) => contactSheet(p, mood, 0, images),
  );
  await milestone(
    lea,
    "Evening light",
    "13 May · Test a red roof and a colder palette for Puez.",
    (p) => contactSheet(p, mood, 1, images),
  );
  await milestone(
    maya,
    "Day and night proofs",
    "14 May · Check the six print colors against the ridge photograph.",
    (p) => paletteStudy(p, mood, photo),
  );
  await milestone(
    theo,
    "Field note scale",
    "15 May · Set the relative sizes for titles, prose and captions.",
    (p) => typeStudy(p, mood, authors),
  );
  await milestone(
    lea,
    "Walk day rehearsal",
    "18 May · Trace the group from the bus to lunch and back.",
    (p) => workshopReview(p, workshop, authors),
  );
  const sections: NodeId[] = [];
  for (const [i, brief] of briefs.entries()) {
    const {
      result: { section, plans },
    } = await milestone(
      lea,
      brief.title + " · brief",
      19 + i * 3 + " May · " + brief.brief,
      (p) => {
        const section = sketch(p, workshop, i, site.collectionId, libraryId);
        return { section, plans: [false, true].map((compact) => prepare(p, section, i, compact)) };
      },
    );
    sections.push(section);
    for (const [index, plan] of plans.entries()) {
      const compact = index === 1;
      const ids = new Map<string, DocId>();
      for (const entry of plan.sources)
        ids.set(entry.screenKey, await store.page(entry.source, "agent"));
      const { result: proposal } = await milestone(
        theo,
        brief.title + (compact ? " · time first" : " · illustration"),
        20 +
          i * 3 +
          Number(compact) +
          " May · " +
          (compact ? "Put the time above the place name." : "Lead with a landmark for the group."),
        (p) => publishProposal(p, plan.ready, plan.sources, ids, "agent"),
        "agent",
      );
      for (const page of proposal.pages) datasets[page.pageId] = "wireframe";
      if (!compact && i === 0) {
        await milestone(
          maya,
          "Arrival illustration adopted",
          "20 May · Keep the valley in view above the bus instructions.",
          (p) => {
            const { meta } = locateWireframe(p, section);
            adoptWireframeProposal(
              { project: p, role: "admin" },
              workshop,
              section,
              proposal.proposalId,
              meta.proposals,
            );
          },
        );
      }
    }
  }
  const proofs = [];
  for (const [i, guide] of fieldGuides.entries()) {
    const doc = await store.page(guideSource(guide), "user");
    const { result, version } = await milestone(
      authors[i % 3]!,
      guide.name + " · summer edition",
      guide.edition,
      (p) => addGuide(p, site.boardId, i, doc),
    );
    datasets[result.pageId] = result.dataset;
    proofs.push({ ...result, versionId: version.id, datasets: { ...datasets } });
  }
  for (const [i, proof] of proofs.entries()) {
    const summary = fieldGuides[i]!.summary;
    await milestone(lea, summary + " · mobile", fieldGuides[i]!.review, (p) =>
      recordGuide(p, site.boardId, i, proof.pageId),
    );
  }
  const sprint = await store.edit(maya, "user", (p) => createBoard(p, "Sprint retro"));
  let prior: NodeBase[] | undefined;
  for (const [i, [name]] of retro.entries()) {
    prior = await store.edit(authors[i]!, "user", (p) => retroColumn(p, sprint, authors, i, prior));
    if (i === 1) await store.auto();
    else
      await store.version(
        authors[i]!,
        "user",
        "Retro · " + name,
        "5 June · " +
          (i
            ? "Assign follow-ups before the June departures."
            : "Collect field test results from the guides."),
      );
  }
  const actions = prior!.slice(1).map((node) => node.id);
  await milestone(
    maya,
    "June priorities",
    "5 June · Confirm lunch requests first and check seat counts with the guides.",
    (p) => vote(p, sprint, authors, actions),
  );
  return { map, mood, sprint, sections, proofs, datasets };
}
