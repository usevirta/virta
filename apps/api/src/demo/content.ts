import { Component, newId, type ComponentSource, type PageSource } from "@virta/schema";
import { normalizeVids } from "@virta/schema/vid";

export const pairedProjects = {
  ridge: {
    name: "Ridge • Walking holidays",
    screens: ["The Dolomites", "Trip itinerary"],
    review: "Should we show the ascent before the price?",
  },
  relay: {
    name: "Relay • Revenue dashboard",
    screens: ["Revenue", "Settlements"],
    review: "Can we break out pending transfers by currency?",
  },
  loop: {
    name: "Loop • Booking workshop",
    screens: ["Find a class", "Reserve a spot"],
    review: "Would a waitlist help when the last seat goes?",
  },
  post: {
    name: "Sunday Post • Letters & identity",
    screens: ["October letter", "Reading list"],
    review: "Could the next issue feature independent presses?",
  },
} as const;
export type Product = keyof typeof pairedProjects;

export const catalog = {
  ...pairedProjects,
  alto: {
    name: "Alto · Complete showcase",
    screens: ["Home", "Destinations", "Trail detail", "Journal", "About", "Booking"],
    review: "Should the trail card show the walking time before the distance?",
  },
} as const;

export function badge(prefix: string) {
  const component = Component.parse({
    id: newId(),
    name: "Status pill",
    tag: prefix + "-status",
    props: [],
    slots: [{ name: "" }],
    variants: [{ name: "tone", values: ["paid", "pending"] }],
    encapsulation: "light",
  });
  const source: ComponentSource = {
    template: normalizeVids('<span class="pill"><slot>Paid</slot></span>').html,
    css: '.pill{display:inline-block;padding:6px 12px;border-radius:20px;background:#d7f6e5;color:#16533c;font:600 13px Arial} [tone="pending"] .pill{background:#ffefd0;color:#76450c}',
    js: "",
  };
  return { component, source };
}
const base = `
*{box-sizing:border-box}
body{margin:0;color:var(--ink,#16243a);font:18px/1.5 Arial,sans-serif;background:var(--paper,#f4f6fb)}
main{margin:auto;padding:4% 6%;max-width:1440px}
header,section,footer{display:flex;align-items:center;justify-content:space-between;gap:24px}
header{padding-bottom:24px;border-bottom:1px solid currentColor}
strong{font-size:26px;letter-spacing:-1px}
h1,h2,p{margin:0 0 24px}
h1{font-size:clamp(42px,6vw,92px);line-height:1;letter-spacing:-.055em}
small{display:block;font:bold 13px/1.6 Arial;letter-spacing:2px;text-transform:uppercase}
button,a{display:inline-block;text-decoration:none;background:var(--accent,#314acf);color:white;border:none;border-radius:32px;padding:16px 26px;font:bold 16px Arial;cursor:pointer}
`;
const interactive = `button:hover,a:hover{filter:brightness(1.15)}
article{flex:1}
@media(max-width:720px){section{flex-direction:column;align-items:stretch}header,footer{font-size:14px}main{padding:24px}strong{font-size:22px}}
`;
function ridge(detail: boolean) {
  return {
    html: `<header><strong><img width="34" src="asset://@mark" alt=""> Ridge</strong> Small group adventures</header>
<section><article><small>Italy &nbsp; / &nbsp; 46° N &nbsp; 12° E</small>
<h1>${detail ? "Six days in the high Alps." : "Take the long way home."}</h1>
<p>${detail ? "Start in Cortina, climb through the larch forests of Fanes and spend two nights above the clouds at Rifugio Lagazuoi." : "Walk the limestone ridges of the Dolomites with a local guide. Eight hikers, six days and a warm bed at every stop."}</p>
<button data-vid="next0001">${detail ? "Back to the trail" : "Explore the route"} &nbsp; ↗</button></article>
<figure><img alt="Sunset over the mountain trail" src="asset://@ridge"></figure></section>
<footer>Alta Via N° 1 <b>14–19 June · €1,280</b></footer>`,
    css: `body{font-family:"Instrument Sans",Arial,sans-serif}strong img{vertical-align:middle}section{margin:4% 0}figure{margin:0;width:48%}figure img{display:block;width:100%;border-radius:48% 48% 6px 6px}h1{font-family:Georgia,serif;font-weight:400;margin-top:22px}p{max-width:390px}footer{border-top:1px solid;padding-top:20px}@media(max-width:720px){figure{width:100%}}`,
  };
}
function relay(detail: boolean) {
  const values = detail
    ? [12, 28, 24, 44, 32, 55, 61, 73, 62, 81, 76, 93]
    : [22, 33, 26, 47, 55, 39, 67, 56, 85, 66, 79, 98];
  return {
    html: `<header><strong>◈ Relay</strong> Finance &nbsp; / &nbsp; Northwind Studio</header>
<section><h2>${detail ? "Settlements" : "Revenue overview"}</h2><button data-vid="next0001">${detail ? "Revenue" : "Settlements"} →</button></section>
<article data-vid="panel001"><small>Year to date</small><h1 data-vid="total001">${detail ? "$108,500" : "$128,460"}</h1>
<div>${values.map((h, i) => `<i data-vid="bar000${String(i).padStart(2, "0")}" style="height:${h}%"></i>`).join("")}</div>
<footer>January <b>+18.4% year over year</b> December</footer></article>
<section><h2>Recent payouts</h2><input type="checkbox" id="pending" hidden><label for="pending" id="filter" data-vid="filter01"><span class="on">Pending only</span><span class="off">All payouts</span></label></section>
<aside>Elm Studio · Oct 16 <b>$4,800</b> <app-status tone="pending">Pending</app-status></aside>
<aside id="paid">Fern &amp; Co · Oct 14 <b>$2,120</b> <app-status tone="paid">Paid</app-status></aside>`,
    css: `section{margin:28px 0}h2{margin:0}article,aside{background:white;border-radius:20px;padding:24px 32px}aside{display:grid;grid-template-columns:2fr 1fr 100px;margin-bottom:8px}h1{font-size:60px;margin:6px 0}div{display:flex;align-items:end;gap:2%;height:160px}i{flex:1;background:#cfdbff;border-radius:8px 8px 0 0}i:last-child{background:#314acf}footer{font-size:14px;margin-top:12px}footer b{color:#176442}#filter{display:inline-block;background:#dde6ff;color:#203985;border-radius:32px;padding:16px 26px;font:bold 16px Arial;cursor:pointer}#filter .off,main:has(#pending:checked) #filter .on{display:none}main:has(#pending:checked) #filter .off{display:inline}main:has(#pending:checked) #paid{display:none}`,
  };
}
function loop(detail: boolean) {
  return {
    html: `<header><strong>loop°</strong> East London</header><small>Studio 02 · Thursday</small>
<h1>${detail ? "Ready to ride?" : "Move together."}</h1>
<article><small>18:30 — 19:15</small><h2>Sunset cycle</h2>with Nora James<br>45 min · 3 bikes left</article>
<p>${detail ? "Bike 14 is yours for the next five minutes. Bring water. Shoes are included." : "An easy climb followed by a fast finish. All levels welcome."}</p>
<button data-vid="next0001">${detail ? "Change class" : "Choose a bike"} →</button>`,
    css: `body{background:#201933;color:white}main{padding:32px}small{margin:32px 0 16px}h1{font-size:54px}article{background:radial-gradient(circle at 100% 0,#eaff76 0 22%,transparent 22%),#bdabff;color:#201933;padding:24px;border-radius:22px;margin-bottom:24px}h2{font-size:32px;letter-spacing:-1px}button{background:#eaff76;color:#201933;width:100%}`,
  };
}
function post(detail: boolean) {
  return {
    html: `<header><strong>Sunday Post</strong> № 42</header><small>Notes from the bookshop · October</small>
<h1>${detail ? "On the bedside table" : "The pleasure of a slow read"}</h1>
<p>${detail ? "Start with A Room of One’s Own by Virginia Woolf. Follow it with the short, luminous essays in The Book of Delights by Ross Gay." : "Last week we found a pressed fern between two pages of a secondhand novel. It reminded us to leave a little space between chapters."}</p>
<blockquote>${detail ? "Shelf 03 &nbsp; / &nbsp; Essays" : "Two slim books for long evenings."}</blockquote>
<a href="#letter" data-vid="next0001">${detail ? "Back to the letter" : "Open the reading list"} →</a>
<hr><small>Sunday Books · 18 Orchard Lane, Bristol</small>`,
    css: `main{margin:24px auto;background:var(--paper,#fff9eb);max-width:600px;padding:40px}body{background:color-mix(in srgb,var(--paper,#fff9eb) 86%,#000);font:21px/1.55 Georgia,serif;color:var(--ink,#39271f)}h1{font-size:56px;font-weight:normal}small{margin:24px 0}blockquote{border-left:4px solid var(--accent,#aa331e);margin:24px 0;padding-left:18px;font-style:italic}hr{border:none;border-top:1px solid;margin-top:40px}`,
  };
}
export function screen(product: Product, detail: boolean): PageSource {
  const view = { ridge, relay, loop, post }[product](detail);
  return {
    html: normalizeVids(`<main data-vid="main0001">${view.html}</main>`).html,
    css: base + (product === "post" && !detail ? "" : interactive) + view.css,
    js: "js" in view && typeof view.js === "string" ? view.js : "",
    managedCss: "",
  };
}
