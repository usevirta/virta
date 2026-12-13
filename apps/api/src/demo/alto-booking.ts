import { slugBase, Vid } from "@virta/schema";
import type { ProductBoard, ScreenSpec } from "./alto-products";

const css = `main{max-width:480px;min-height:100vh;margin:auto;display:flex;flex-direction:column;gap:20px;padding:22px 20px 28px}
main>header{display:flex;justify-content:space-between;align-items:center}
main>header>button,.plain{padding:10px 0;border:none;background:none;font-weight:600}
main>alto-button:last-child,main>form{margin-top:auto}
main>alto-button .action{width:100%;justify-content:center}
main>alto-tabs{margin-top:auto;display:block}
main>alto-tabs nav{justify-content:space-around;border-top:1px solid var(--line);padding-top:8px}
.cover{height:42vh;border-radius:48% 48% 14px 14px}
.photo{height:192px;object-position:55% 52%}
.cover.photo{height:42vh}
.strip{display:flex;overflow-x:auto;gap:12px;scroll-snap-type:x mandatory;scrollbar-color:var(--pine) transparent;padding-bottom:10px}
.strip article{flex:0 0 84%;scroll-snap-align:start}
.strip img{height:205px;margin-bottom:10px}
.strip article+article img{object-position:95% center}
.line{border-top:1px solid var(--line);padding:14px 0}
.bill{display:grid;gap:10px}
.bill b{font-size:20px}
summary{font-weight:600;color:var(--pine)}
details[open] summary{margin-bottom:10px}
.policy[open] summary{position:fixed;inset:0;background:#10263588;color:transparent;z-index:3;margin:0}
.policy alto-modal{position:fixed;inset:30% 7% auto;z-index:4;padding:24px}
.center{text-align:center;align-items:center;justify-content:center}
.center alto-avatar{width:80px;height:80px;font-size:30px}
.dialog{background:var(--surface);padding:26px}
.dialog a,.dialog button{display:block;color:var(--pine);font-weight:600;text-align:left}
.dialog button{padding:0;background:none;border:0}
.pass{border-block:1px dashed var(--pine);padding:24px 0}
`;

const photo =
  '<img class="photo" data-vid="alpine01" src="asset://@dolomites" alt="Limestone peaks above the valley">';
const title = (name: string) => `<h1 data-vid="heading1">${name}</h1>`;
const cta = (label: string, to: string) =>
  `<alto-button data-vid="next0001" href="${slugBase(to)}.html">${label}</alto-button>`;
const total = `<div class="bill"><div class="row"><span>Guided walk · 2 × €145</span>€290</div><div class="row"><span>Half board · 2 × €95</span>€190</div><div class="row line"><b>Total for two</b><alto-price amount="€480">incl. tax</alto-price></div></div>`;
const tabs = ["Trail search", "Saved trips", "Walker profile"];
function app(
  name: string,
  content: string,
  next?: string,
  options: Partial<ScreenSpec> = {},
): ScreenSpec {
  const tab = tabs.includes(name);
  const bar = tab
    ? `<alto-tabs label="Walking app">${tabs.map((target, i) => `<a data-vid="triptab${i}" href="${slugBase(target)}.html" ${name === target ? 'aria-current="page"' : ""}>${["Explore", "Saved", "Profile"][i]}</a>`).join("")}</alto-tabs>`
    : "";
  return {
    name,
    ...options,
    html: `<main data-vid="main0001"><header>${tab ? '<span class="brand"><img src="asset://@alto" alt="">Alto</span>' : '<button data-vid="backlink" type="button">Back</button>'}<alto-icon-button data-vid="tripmenu" size="small"></alto-icon-button></header>${content}${bar}</main>`,
    links: [
      ...(options.links ?? []),
      {
        vid: "tripmenu",
        to: "Trip menu",
        presentation: "overlay",
        overlayPosition: "bottom",
        animation: "slide-up",
      },
      ...(tab
        ? tabs.flatMap((to, i) => (to === name ? [] : [{ vid: "triptab" + i, to }]))
        : [
            { vid: "backlink", to: { action: "back" as const }, animation: "slide-right" as const },
          ]),
      ...(next ? [{ vid: "next0001", to: next }] : []),
    ],
  };
}
const email = { vid: Vid.parse("emailbox") };
const receipt = `<div class="stack pass"><div class="row"><b>Fanes plateau</b><alto-badge>Confirmed</alto-badge></div><p>14–15 June 2027 · 2 walkers<br>Rifugio Fanes · Half board</p><alto-pin>Pederü · 08:00</alto-pin><small>Booking AL-0614 · €480 paid</small></div>`;

export const booking: ProductBoard = {
  name: "Alto · Booking app",
  css,
  devices: ["mobile"],
  columns: 4,
  pages: [
    {
      name: "Onboarding",
      start: "Find your first walk",
      html: `<main><header><span class="brand"><img src="asset://@alto" alt="">Alto</span><small>South Tyrol / Italy</small></header>${photo.replace('class="photo"', 'class="photo cover"')}${title("Wake up above the valley.")}<p class="ts-body">Walk with a local guide and stay for supper at a mountain hut. We take eight walkers at most.</p>${cta("Find a walk", "Trail search")}</main>`,
      links: [{ vid: "next0001", to: "Trail search", animation: "push" }],
    },
    app(
      "Trail search",
      `${title("Where to?")}<alto-select label="Starting valley"><select><option>Alta Badia</option><option disabled>Val Gardena · Fully booked</option><option disabled>Val Pusteria · Fully booked</option></select></alto-select><div class="row"><b>Mon 14 June 2027</b><alto-badge>2 walkers</alto-badge></div>${cta("Show June walks", "June results")}<h2>Above the treeline</h2><section aria-label="Featured walks" class="strip"><article>${photo}<alto-link data-vid="feature1" href="fanes-trail.html">Fanes plateau</alto-link></article><article>${photo.replace("alpine01", "alpine02")}<strong>Seceda ridge</strong></article></section>`,
      "June results",
      { links: [{ vid: "feature1", to: "Fanes trail" }] },
    ),
    app(
      "June results",
      `${title("June walks")}<div class="row"><span>Alta Badia · 2 walkers</span><alto-tag>3 routes</alto-tag></div>${photo}
 <alto-card size="small"><h2 slot="heading">Fanes plateau</h2><p>14 June · 14 km · 6 hours</p><div slot="action" class="row"><alto-price size="small"></alto-price><alto-button size="small" href="fanes-trail.html" data-vid="next0001">View walk</alto-button></div></alto-card>
 <details class="line"><summary>Puez plateau · 17 June</summary>From Colfosco · 7 hours · €165 per walker</details><details class="line"><summary>Sassongher · 20 June</summary>From Corvara · 6 hours · €155 per walker</details>`,
      "Fanes trail",
    ),
    app(
      "Fanes trail",
      `${photo}<div class="row"><alto-tag>Moderate</alto-tag><alto-rating size="small"></alto-rating></div>${title("Fanes plateau")}<p>Cross the larch woods from Pederü with Lea. Stop at Lake Limo before supper at Rifugio Fanes.</p><alto-elevation></alto-elevation><div class="row"><alto-price></alto-price><button class="plain" data-vid="peek0001">Hold for hut rates</button></div>${cta("Choose a hut stay", "Hut booking")}`,
      "Hut booking",
      {
        start: "Book a night at Fanes",
        links: [
          {
            vid: "peek0001",
            trigger: "press",
            to: "Hut rates",
            presentation: "overlay",
            overlayPosition: "center",
            animation: "instant",
          },
        ],
      },
    ),
    app(
      "Hut booking",
      `${title("A night at Fanes")}<div class="row"><b>14–15 June 2027</b><alto-badge>2 beds left</alto-badge></div><alto-hut></alto-hut>
 <details class="policy"><summary data-vid="policy01">Cancellation terms</summary><alto-modal title="Change of plans?">Cancel by 18:00 on 7 June for a full refund. After that, the hut keeps €35 per bed.<button type="button" class="submit" slot="action" data-vid="dismiss1">Got it</button></alto-modal></details>${total}${cta("Continue to checkout", "Checkout")}`,
      "Checkout",
      {
        js: 'document.addEventListener("click",event=>{if(event.target.closest(".policy button")) document.querySelector(".policy").open=false})',
        snapshots: [
          {
            name: "Cancellation modal open",
            actions: [{ t: "click", target: { vid: Vid.parse("policy01") } }],
          },
        ],
      },
    ),
    app(
      "Checkout",
      `${title("Your booking")}<p>Fanes plateau · 14–15 June<br>2 walkers · Shared room</p>${total}<form class="stack" data-vid="checkout" action="trip-confirmed.html"><label class="field">Lead walker<input data-vid="fullname" autocomplete="name" required placeholder="Full name"></label><label class="field">Confirmation email<input data-vid="emailbox" type="email" placeholder="name@example.com" required autocomplete="email"><span class="error">Enter the full address, including the @ sign and domain.</span></label><label><input data-vid="consent1" type="checkbox" required> I accept the cancellation terms</label><button class="submit" type="submit">Confirm and pay €480</button></form>`,
      undefined,
      {
        links: [{ vid: "checkout", trigger: "submit", to: "Checking beds", animation: "dissolve" }],
        snapshots: [
          {
            name: "Invalid confirmation email",
            actions: [{ t: "type", target: email, text: "marta.rossi" }],
          },
          {
            name: "Ready to confirm",
            actions: [
              { t: "type", target: { vid: Vid.parse("fullname") }, text: "Marta Rossi" },
              { t: "type", target: email, text: "marta.rossi@example.com" },
              { t: "check", target: { vid: Vid.parse("consent1") }, checked: true },
            ],
          },
        ],
      },
    ),
    {
      name: "Checking beds",
      html: '<main class="center" data-vid="checking"><alto-avatar>LM</alto-avatar><h1>Checking your beds…</h1><p>Rifugio Fanes · 14 June</p><progress aria-label="Checking availability"></progress></main>',
      links: [
        {
          vid: "checking",
          trigger: "after-delay",
          triggerParams: { delayMs: 1400 },
          to: "Trip confirmed",
          animation: "dissolve",
        },
      ],
    },
    app(
      "Trip confirmed",
      `<alto-toast status="Paid">Booking AL-0614</alto-toast>${title("See you at Pederü.")}${receipt}<p>Lea will meet you by the bus stop. Look for the green Alto pack.</p>${cta("View saved trips", "Saved trips")}`,
      "Saved trips",
    ),
    app(
      "Walker profile",
      `<div><alto-avatar tone="alert">MR</alto-avatar></div>${title("Marta Rossi")}<p>Bologna · Walking with Alto since 2024</p><h2>Trip preferences</h2><alto-toggle>Hut updates by email</alto-toggle><alto-checkbox>Vegetarian suppers</alto-checkbox><h2>Your next guide</h2><alto-guide size="small"></alto-guide>`,
    ),
    app(
      "Saved trips",
      `${title("Saved trips")}${receipt}<alto-empty size="small" title="No other routes saved">Find a second walk near Badia.<alto-link slot="action" data-vid="next0001" href="trail-search.html">Explore trails</alto-link></alto-empty>`,
      "Trail search",
    ),
    {
      name: "Trip menu",
      height: 300,
      width: 390,
      html: `<main class="dialog stack"><div class="row"><h2>My walks</h2><alto-avatar size="small">MR</alto-avatar><button data-vid="close001">Close</button></div>${tabs.map((name, i) => `<a data-vid="menu000${i}" href="${slugBase(name)}.html">${name}</a>`).join("")}<button data-vid="rates001">Hut rates and meals</button></main>`,
      links: [
        ...tabs.map((to, i) => ({ vid: "menu000" + i, to })),
        { vid: "close001", to: { action: "close-overlay" } },
        {
          vid: "rates001",
          to: "Hut rates",
          presentation: "swap",
          overlayPosition: "bottom",
          animation: "slide-left",
        },
      ],
    },
    {
      name: "Hut rates",
      height: 320,
      width: 340,
      html: '<main class="dialog"><h2>Rifugio Fanes</h2><alto-price amount="€95">per bed</alto-price><p>Supper at 18:30 and breakfast from 06:30 are included. Bring a sleeping bag liner.</p><button data-vid="close001">Close</button></main>',
      links: [{ vid: "close001", to: { action: "close-overlay" } }],
    },
  ],
};
