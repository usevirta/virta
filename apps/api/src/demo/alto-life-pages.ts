import {
  addNode,
  addPage,
  newId,
  Vid,
  type BoardId,
  type DocId,
  type PageSource,
  type ProjectDocAccessor,
  type PageId,
} from "@virta/schema";
import {
  baseFrame,
  createSnapshot,
  frameSizeFor,
  readBreakpointSettings,
  setFrameSnapshot,
} from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";

// Rows share a departure so the four field guide pages tell the same story when switched together.
const departures = [
  [
    "Fanes plateau",
    "Pederü",
    "14 km",
    "780 m",
    "6 h",
    "Fanes",
    "2,060 m",
    "Lea Costa",
    "Wildflowers",
    "14 June",
    "08:00",
    145,
    "fanes",
  ],
  [
    "Seceda",
    "Ortisei",
    "9 km",
    "420 m",
    "4 h",
    "Firenze",
    "2,037 m",
    "Nico Senoner",
    "Ridge photography",
    "16 June",
    "08:30",
    125,
    "seceda",
  ],
  [
    "Tre Cime",
    "Misurina",
    "11 km",
    "460 m",
    "5 h",
    "Locatelli",
    "2,405 m",
    "Ada Rizzi",
    "Limestone geology",
    "19 June",
    "07:30",
    155,
    "cime",
  ],
  [
    "Sassolungo",
    "Passo Sella",
    "16 km",
    "850 m",
    "7 h",
    "Sasso Piatto",
    "2,300 m",
    "Pietro Belli",
    "Long traverses",
    "22 June",
    "07:15",
    175,
    "sassolungo",
  ],
  [
    "Puez crossing",
    "Passo Gardena",
    "15 km",
    "720 m",
    "7 h",
    "Puez",
    "2,475 m",
    "Eva Ploner",
    "High pastures",
    "26 June",
    "07:45",
    165,
    "puez",
  ],
  [
    "Lago di Braies",
    "Braies",
    "8 km",
    "360 m",
    "4 h",
    "Biella",
    "2,327 m",
    "Marta Hofer",
    "Lakeside birding",
    "29 June",
    "07:00",
    115,
    "braies",
  ],
  [
    "Alpe di Siusi",
    "Compatsch",
    "12 km",
    "410 m",
    "5 h",
    "Molignon",
    "2,054 m",
    "Jan Mair",
    "Meadow ecology",
    "2 July",
    "09:00",
    135,
    "siusi",
  ],
  [
    "Lagazuoi",
    "Passo Falzarego",
    "8 km",
    "650 m",
    "5 h",
    "Lagazuoi",
    "2,752 m",
    "Irene Pescosta",
    "Mountain history",
    "5 July",
    "08:15",
    150,
    "hut",
  ],
  [
    "Cinque Torri",
    "Bai de Dones",
    "10 km",
    "590 m",
    "5 h",
    "Scoiattoli",
    "2,255 m",
    "Elia Ghedina",
    "Alpine birds",
    "9 July",
    "08:00",
    140,
    "cime",
  ],
  [
    "Prato Piazza",
    "Ponticello",
    "13 km",
    "610 m",
    "6 h",
    "Vallandro",
    "2,040 m",
    "Anna Jud",
    "Forest walks",
    "12 July",
    "08:30",
    145,
    "siusi",
  ],
  [
    "Val di Funes",
    "Zannes",
    "10 km",
    "520 m",
    "5 h",
    "Genova",
    "2,306 m",
    "Leo Messner",
    "Ladin place names",
    "16 July",
    "08:15",
    130,
    "seceda",
  ],
  [
    "Sennes",
    "Pederü",
    "12 km",
    "860 m",
    "6 h",
    "Sennes",
    "2,126 m",
    "Sofia Craffonara",
    "Marmot habitats",
    "20 July",
    "08:00",
    160,
    "fanes",
  ],
] as const;

export const fieldGuides = [
  {
    name: "Trails",
    edition: "25 May · Put distance, ascent and walking time together for all twelve routes.",
    review: "1 June · Check the Ortisei meeting time with the trailhead panel open.",
    heading: "{{trail}}",
    facts: ["{{distance}}", "↑ {{ascent}}", "{{duration}}"],
    summary: "Trailhead",
    detail: "Meet {{guide}} in {{village}} at {{time}} on {{date}}.",
    action: "All destinations",
    href: "destinations",
  },
  {
    name: "Rifugi",
    edition: "26 May · Pair the twelve huts with their elevations and local guides.",
    review: "2 June · Check the overnight enquiry for Rifugio Locatelli.",
    heading: "Rifugio {{hut}}",
    facts: ["{{altitude}}", "{{area}}"],
    summary: "Hut enquiries",
    detail: "Ask {{guide}} about opening days and beds before planning an overnight stay.",
    action: "Explore trails",
    href: "trails",
  },
  {
    name: "Guides",
    edition: "27 May · Match each guide’s specialty to a summer departure.",
    review: "3 June · Show Pietro’s next walk from Passo Sella on a phone.",
    heading: "{{guide}}",
    facts: ["{{specialty}}", "{{village}}"],
    summary: "Next walk",
    detail: "Join {{guide}} for {{trail}} on {{date}}. Meet at {{time}} in {{village}}.",
    action: "Explore trails",
    href: "trails",
  },
  {
    name: "Prices",
    edition: "28 May · Quote each fare per person and list lifts separately.",
    review: "4 June · Check the Puez fee against the small group policy.",
    heading: "{{price}} per person",
    facts: ["{{trail}}", "{{date}}", "{{duration}}"],
    summary: "What’s included",
    detail:
      "A guided walk with {{guide}} for up to eight guests. Budget separately for lunch and lifts.",
    action: "Choose dates",
    href: "booking",
  },
] as const;
type Guide = (typeof fieldGuides)[number];

export function guideRows(guide: Guide) {
  return Object.fromEntries(
    departures.map<[string, Record<string, string>]>(
      ([
        trail,
        village,
        distance,
        ascent,
        duration,
        hut,
        altitude,
        person,
        specialty,
        date,
        time,
        price,
        print,
      ]) => {
        const common = { trail, guide: person, date, village, time };
        switch (guide.name) {
          case "Trails":
            return [trail, { ...common, distance, ascent, duration, print }];
          case "Rifugi":
            return [hut, { hut, altitude, guide: person, area: trail, print: "hut" }];
          case "Guides":
            return [person, { ...common, specialty, print }];
          case "Prices":
            return [date + " · " + trail, { ...common, price: "€" + price, duration, print }];
        }
      },
    ),
  );
}

export function guideSource(guide: Guide): PageSource {
  const html = normalizeVids(`<main class="${guide.name.toLowerCase()}">
    <alto-nav><a href="home.html" slot="brand"><img width="40" alt="" src="asset://@alto"> Alto</a>
    <a href="destinations.html">Destinations</a><a href="journal.html" slot="menu">Journal</a></alto-nav>
    <section>
      <figure><img alt="" src="asset://@{{print}}"><figcaption class="ts-caption">Dolomites &nbsp; / &nbsp; Summer field guide</figcaption></figure>
      <article><h1 data-vid="heading1">${guide.heading}</h1>
        <div class="facts">${guide.facts.map((value) => `<span>${value}</span>`).join("")}</div>
        <details><summary data-vid="fieldtip">${guide.summary}</summary><p>${guide.detail}</p></details>
        <alto-button data-vid="next0001" kind="solid" size="small" href="${guide.href}.html">${guide.action} <virta-icon name="trail/arrow" aria-hidden="true"></virta-icon></alto-button>
      </article>
    </section>
    <footer><span>Alto &nbsp; / &nbsp; ${guide.name}</span><a href="home.html">Back to home</a></footer>
  </main>`).html;
  const css = `
    *{box-sizing:border-box}
    body{margin:0;color:var(--ink);background:var(--paper);font:500 18px/1.5 var(--type-sans),sans-serif}
    main{min-height:100vh;padding:4% 5%;display:flex;flex-direction:column;justify-content:space-between;gap:var(--space-gutter)}
    a{color:inherit;text-underline-offset:4px}
    [slot=brand]{display:flex;align-items:center;gap:8px;font-size:28px;letter-spacing:-.04em;font-weight:700}
    [data-mode-alto=dark] [slot=brand] img{filter:brightness(0) invert(1)}
    section{display:grid;grid-template-columns:1.08fr 1fr;align-items:center;gap:7%}
    h1{font:400 clamp(50px,6.6vw,96px)/1 Georgia,serif;letter-spacing:-.04em;margin:0 0 32px;text-wrap:balance}
    .facts,footer{display:flex;gap:12px;justify-content:space-between;flex-wrap:wrap}
    .facts{border-block:1px solid;padding:var(--space-inset) 0;color:var(--pine);font-variant-numeric:tabular-nums}
    details{margin:var(--space-gutter) 0}summary{cursor:pointer}p{max-width:42ch;margin:12px 0}
    figure{margin:0}figure img{display:block;width:100%;height:clamp(360px,53vh,540px);object-fit:cover;border-radius:var(--radius-card)}
    figcaption{margin-top:12px}footer{font-size:14px}virta-icon{width:18px;height:18px}
    .guides figure img{border-radius:50% 50% 0 0}
    .prices figure,.rifugi figure{order:1}
    .prices h1{font-style:italic}
    @media(max-width:760px){
      main{padding:20px;gap:18px}body{font-size:16px}[slot=brand]{font-size:22px}[slot=brand] img{width:28px}
      section{grid-template-columns:1fr;gap:20px}figure img{height:184px}.prices figure,.rifugi figure{order:0}
      h1{font-size:46px;margin-bottom:16px}details{margin:16px 0}.facts{padding:12px 0}
    }`;
  return { html, css, js: "", managedCss: "" };
}

export function addGuide(
  project: ProjectDocAccessor,
  boardId: BoardId,
  i: number,
  sourceDocId: DocId,
) {
  const guide = fieldGuides[i]!;
  const datasets = guideRows(guide);
  const page = addPage(
    project,
    {
      id: newId(),
      name: guide.name,
      sourceDocId,
      kind: "screen",
      attachments: [],
      datasets,
      meta: { title: guide.name + " · Alto", tags: [] },
      deterministic: true,
    },
    "user",
  );
  const bp = readBreakpointSettings(project).breakpoints.find((b) => b.id === "desktop")!;
  const frame = baseFrame(
    newId(),
    page.id,
    { x: 64 + (i % 2) * 1540, y: 3200 + Math.floor(i / 2) * 1060 },
    frameSizeFor(bp),
  );
  frame.dataset = Object.keys(datasets)[0]!;
  addNode(project, boardId, frame, "user");
  return { pageId: page.id, dataset: frame.dataset, frame };
}

export function recordGuide(
  project: ProjectDocAccessor,
  boardId: BoardId,
  i: number,
  pageId: PageId,
) {
  const guide = fieldGuides[i]!;
  const snapshot = createSnapshot(project, {
    pageId,
    name: guide.summary + " expanded",
    actions: [{ t: "click", target: { vid: Vid.parse("fieldtip") } }],
  });
  if (!snapshot) throw new Error("Missing field guide state");
  const bp = readBreakpointSettings(project).breakpoints.find((b) => b.id === "mobile")!;
  const frame = baseFrame(
    newId(),
    pageId,
    { x: 3144 + (i % 2) * 510, y: 3200 + Math.floor(i / 2) * 1060 },
    frameSizeFor(bp),
  );
  frame.dataset = Object.keys(guideRows(guide))[i + 1]!;
  addNode(project, boardId, frame, "user");
  setFrameSnapshot(project, boardId, frame.id, snapshot.id);
}
