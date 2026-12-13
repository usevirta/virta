import { compileComponents } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import { detach } from "@virta/render/html-ops";
import {
  addNode,
  addPage,
  BoardId,
  newId,
  Vid,
  type DocId,
  type Flow,
  type FrameNode,
  type PageSource,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  baseFrame,
  createFlow,
  createSnapshot,
  createStartingPoint,
  frameSizeFor,
  readBreakpointSettings,
  renameBoard,
  setFrameModes,
  setFrameSnapshot,
  updateBreakpoint,
} from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import { altoSystem, type AltoAssets, type altoLibrary } from "./alto-system";
import { catalog } from "./content";

export { prepareProducts } from "./alto-products";

export const screens = catalog.alto.screens;
export type Screen = (typeof screens)[number];

const routes: Record<
  Screen,
  { file: string; next: Screen; action: string; animation: Flow["animation"] }
> = {
  Home: { file: "home", next: "Destinations", action: "Explore trails", animation: "smart" },
  Destinations: {
    file: "destinations",
    next: "Trail detail",
    action: "View trail",
    animation: "slide-left",
  },
  "Trail detail": {
    file: "trail-detail",
    next: "Booking",
    action: "Choose dates",
    animation: "slide-up",
  },
  Journal: { file: "journal", next: "About", action: "Meet the guides", animation: "dissolve" },
  About: { file: "about", next: "Destinations", action: "Walk with us", animation: "smart" },
  Booking: {
    file: "booking",
    next: "Trail detail",
    action: "Return to itinerary",
    animation: "slide-right",
  },
};
const navigation = ["Home", "Destinations", "Journal", "About"] as const;
const icon = (name: keyof AltoAssets["icons"]) =>
  `<virta-icon name="trail/${name}" aria-hidden="true"></virta-icon>`;
const hike = {
  trail: "Fanes plateau",
  duration: "6 hours",
  distance: "14 km",
  ascent: "780 m",
  price: "€145",
};

const css = `
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:500 17px/1.45 var(--type-sans),sans-serif}
main{position:relative;isolation:isolate;display:flex;flex-direction:column;justify-content:space-between;gap:32px;min-height:100vh;padding:4% 5.2%}
.brand,.links,footer,.facts{display:flex;align-items:center;gap:var(--space-gutter)}
.brand{gap:7px;letter-spacing:-.05em;font-size:30px;font-weight:700}
.links{position:absolute;left:50%;transform:translateX(-50%);gap:36px}
.links [aria-current]{border-bottom:1px solid}
summary{cursor:pointer}
.menu summary{display:flex;font-size:30px}
summary::-webkit-details-marker{display:none}
.menu div{position:absolute;top:60px;right:0;width:240px;padding:var(--space-gutter);border-radius:var(--radius-card);background:color-mix(in srgb,var(--surface) 92%,transparent);color:var(--ink);display:grid;gap:16px}
virta-icon{display:inline-block;width:1em;height:1em}
h1{font:400 clamp(56px,6.6vw,104px)/.98 Georgia,serif;letter-spacing:-.055em;margin:24px 0}
p{max-width:44ch;margin:16px 0 24px}
footer{justify-content:space-between;text-transform:uppercase;letter-spacing:1.3px;font:14px monospace}
footer a{color:inherit}
.photo{width:100%;height:clamp(390px,58vh,610px);object-fit:cover;border-radius:var(--radius-card)}
.home{color:white;background:#173453}
.home .brand img,[data-mode-alto="dark"] .brand img{filter:brightness(0) invert(1)}
.home .photo,.home:before{position:absolute;inset:0;height:100%;z-index:-2;border-radius:0}
.home:before{content:"";z-index:-1;background:linear-gradient(#0e28476b,transparent 35%,#051d3429 60%,#0b1c306b)}
.home section{text-align:center}
.home h1{font-size:clamp(68px,13vw,190px);letter-spacing:-.05em;text-shadow:0 4px 32px #101c3b38;margin:0 0 36px}
.split{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:6%}
.destinations .photo{border-radius:50% 50% 12px 12px}
.facts{justify-content:space-between;border-block:1px solid;padding:18px 0}
.itinerary{margin:24px 0}
.journal section{grid-template-columns:1.25fr 1fr}
.journal .photo{order:1;object-position:72% center}
.journal h1{font-style:italic}
.about .photo{border-radius:50%;aspect-ratio:1;height:auto;width:88%}
.booking section{width:min(1040px,100%);margin:auto}
.booking h1{font-size:clamp(52px,5.5vw,84px)}
@media(max-width:760px){
main{padding:24px 20px;gap:24px}
.brand{font-size:24px}.brand img{width:34px}.links{display:none}
.split,.journal section{grid-template-columns:1fr;gap:22px}
.photo,.about .photo{width:100%;height:190px;object-position:66% 55%;border-radius:var(--radius-card)}
.journal .photo{order:0}
h1{font-size:48px;margin:14px 0}.home h1{font-size:18vw}
footer{font-size:11px}.facts{font-size:15px;gap:8px}
}
`;

export function altoSource(screen: Screen, library: ReturnType<typeof altoLibrary>): PageSource {
  const { file, next, action } = routes[screen];
  const home = screen === "Home";
  const nav = navigation.map((name, i) => {
    const current = name === screen ? ' aria-current="page"' : "";
    const label = name === "Home" ? '<img alt="" width="42" src="asset://@alto">Alto' : name;
    return `<a data-vid="nav0000${i}" href="${routes[name].file}.html"${current}${i === 0 ? ' class="brand" slot="brand"' : ""}>${label}</a>`;
  });
  const menu = navigation
    .map((name, i) => `<a data-vid="item000${i}" href="${routes[name].file}.html">${name}</a>`)
    .join("");
  const header = `<alto-nav data-vid="altonav1">${nav[0]}<div class="links">${nav.slice(1).join("")}</div>
    <details class="menu" slot="menu"><summary data-vid="openmenu" aria-label="Menu">${icon("menu")}</summary><div class="fx-lift fx-frost">${menu}</div></details></alto-nav>`;
  const cta = `<alto-button data-vid="next0001" href="${routes[next].file}.html" kind="${home ? "light" : "solid"}" size="${home ? "large" : "small"}">${action} ${icon("arrow")}</alto-button>`;
  const photo =
    '<img data-vid="alpine01" class="photo" src="asset://@dolomites" alt="The limestone peaks of the Dolomites">';
  const content: Record<Screen, string> = {
    Home: `<section>${photo}<h1 data-vid="heading1">Dolomites</h1>${cta}</section>`,
    Destinations: `<section class="split">${photo}<div><small class="ts-caption">South Tyrol / 01</small>
      <h1 data-vid="heading1">Destinations</h1>
      <p class="ts-body">From the larch woods of San Cassiano to the open pastures of Fanes. Join a local guide for a day above the valley.</p>
      <alto-card><h2 slot="heading">Fanes plateau</h2><p>6 hours · 14 km · Lunch at the hut</p><div slot="action">${cta}</div></alto-card></div></section>`,
    "Trail detail": `<section class="split">${photo}<div><alto-tag>${icon("peak")} Day hike</alto-tag>
      <h1 data-vid="heading1">{{trail}}</h1><p class="facts"><b>{{duration}}</b><b>{{distance}}</b><b>↑ {{ascent}}</b></p>
      <details class="itinerary"><summary data-vid="schedule">Day itinerary</summary>
      <p>Meet at the trailhead at 08:00. Cross the plateau for a bowl of dumplings at noon, then follow the stream down to the valley.</p></details>
      ${cta} &nbsp; {{price}} per person</div></section>`,
    Journal: `<section class="split">${photo}<div><alto-tag>Field notes / 07</alto-tag>
      <h1 data-vid="heading1">Before the valley wakes</h1>
      <p class="ts-body">The first sound at the hut is a spoon tapping the side of a coffee pot. By the time we lace our boots, a line of pink light has reached the top of the ridge.</p>
      ${cta}</div></section>`,
    About: `<section class="split">${photo}<div><alto-tag data-vid="localtag">Based in Badia</alto-tag>
      <h1 data-vid="heading1">Our corner of the Alps</h1>
      <p class="ts-body">We’re Lea and Nico. We started Alto with a single Sunday walk from our family’s kitchen in Badia. We still keep groups to eight so everyone gets a seat at the table.</p>${cta}</div></section>`,
    Booking: `<section class="split"><div><alto-tag>Small groups</alto-tag><h1 data-vid="heading1">Plan your walk</h1>
      <p class="ts-body">Pick a departure for the Fanes plateau. We’ll confirm the meeting point by email.</p></div>
      <alto-card><h2 slot="heading">Fanes plateau · €145</h2>
      <p><label><input type="radio" name="date" checked> 14 June · 3 spaces</label></p>
      <p><label><input type="radio" name="date"> 21 June · 5 spaces</label></p>
      <alto-input label="Contact email" hint="walker@example.com"></alto-input>
      <div slot="action">${cta}</div></alto-card></section>`,
  };
  const footer = `<footer>${home ? "Italy" : '<a href="home.html" data-vid="backlink">← Back</a>'}<span>46°25′ N &nbsp; 11°51′ E</span></footer>`;
  let html = normalizeVids(
    `<main data-vid="main0001" class="${file}">${header}${content[screen]}${footer}</main>`,
  ).html;
  let styles = css;
  if (screen === "About") {
    const { components } = compileComponents(
      library.map(({ component, source }) => ({ ...component, ...source })),
    );
    const tag = components.get("alto-tag")!;
    html = detach(html, "localtag", ({ html: fragment }) => ({
      html: expandHtml(fragment, components, { markers: true, shallow: true }).html,
      encapsulation: tag.encapsulation,
      attributes: new Set(tag.observedAttributes),
    })).html;
    styles += tag.css;
  }
  return { html, css: styles, js: "", managedCss: "" };
}

export function buildAlto(
  project: ProjectDocAccessor,
  sources: ReadonlyMap<Screen, DocId>,
  assets: AltoAssets,
) {
  const boardId = BoardId.parse(project.boards.ids()[0]);
  renameBoard(project, boardId, "Alto · Website");
  const { collectionId, dark, contrast } = altoSystem(project, assets);
  updateBreakpoint(project, "desktop", { height: 960 });
  updateBreakpoint(project, "mobile", { height: 844 });
  const pages = screens.map((name) =>
    addPage(
      project,
      {
        id: newId(),
        name,
        sourceDocId: sources.get(name)!,
        kind: "screen",
        attachments: [],
        datasets: name === "Trail detail" ? { Summer: hike } : {},
        meta: { title: name + " · Alto", tags: [] },
        deterministic: true,
      },
      "user",
    ),
  );
  const frames = new Map<Screen, FrameNode>();
  function link(from: FrameNode, vid: string, to: Flow["to"], animation: Flow["animation"]) {
    if (
      !createFlow(project, boardId, {
        from: { frameId: from.id, vid: Vid.parse(vid) },
        to,
        animation,
        durationMs: 420,
      })
    )
      throw new Error("Missing Alto hotspot " + vid);
  }
  function connect(name: Screen, frame: FrameNode) {
    const route = routes[name];
    link(frame, "next0001", { frameId: frames.get(route.next)!.id }, route.animation);
    if (name !== "Home") link(frame, "backlink", { action: "back" }, "slide-right");
    navigation.forEach((target, i) => {
      if (name === target) return;
      const to = { frameId: frames.get(target)!.id };
      if (i === 0 || frame.viewport.breakpointId === "desktop")
        link(frame, "nav0000" + i, to, "dissolve");
      link(frame, "item000" + i, to, "dissolve");
    });
  }
  let frameId: FrameNode["id"] | undefined;
  for (const bp of readBreakpointSettings(project).breakpoints) {
    if (bp.id !== "desktop" && bp.id !== "mobile") continue;
    const mobile = bp.id === "mobile";
    const size = frameSizeFor(bp);
    screens.forEach((name, i) => {
      const at = mobile
        ? { x: 64 + i * 510, y: 2200 }
        : { x: 64 + (i % 3) * 1540, y: 80 + Math.floor(i / 3) * 1060 };
      const frame = baseFrame(newId(), pages[i]!.id, at, size);
      if (name === "Trail detail") frame.dataset = "Summer";
      addNode(project, boardId, frame, "user");
      if (name === "Journal") setFrameModes(project, boardId, frame.id, { [collectionId]: dark });
      frames.set(name, frame);
    });
    for (const name of screens) connect(name, frames.get(name)!);
    const start = frames.get(mobile ? "Trail detail" : "Home")!;
    if (!mobile) frameId = start.id;
    createStartingPoint(project, boardId, {
      frameId: start.id,
      name: mobile ? "Book a day hike" : "Discover the Dolomites",
    });
    if (mobile) {
      for (const [name, title, vid, x] of [
        ["Home", "Menu open", "openmenu", 3484],
        ["Trail detail", "Itinerary expanded", "schedule", 3994],
      ] as const) {
        const original = frames.get(name)!;
        const snapshot = createSnapshot(project, {
          pageId: original.pageId,
          name: title,
          actions: [{ t: "click", target: { vid: Vid.parse(vid) } }],
        });
        if (!snapshot) throw new Error("Missing Alto snapshot");
        const frame = baseFrame(newId(), original.pageId, { x, y: 2200 }, size);
        if (original.dataset) frame.dataset = original.dataset;
        addNode(project, boardId, frame, "user");
        setFrameSnapshot(project, boardId, frame.id, snapshot.id);
        connect(name, frame);
      }
    }
  }
  if (!frameId) throw new Error("Missing desktop start");
  return { boardId, frameId, collectionId, dark, contrast };
}
