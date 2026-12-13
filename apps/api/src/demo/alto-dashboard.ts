import { slugBase } from "@virta/schema";
import type { ProductBoard, ScreenSpec } from "./alto-products";

const css = `main{max-width:1440px;margin:auto;padding:36px 64px}
header{margin-bottom:52px;padding-bottom:24px;border-bottom:1px solid var(--line)}
header alto-tabs nav{gap:36px}
h1{font-size:64px;margin:12px 0 36px}
h2{font-size:38px}
.split{display:grid;grid-template-columns:1.55fr 1fr;gap:52px}
.photo{height:300px;object-position:center 55%}
section.stack{gap:24px}
.line{border-top:1px solid var(--line);padding:20px 0}
table{width:100%;border-collapse:collapse;text-align:left;background:var(--surface)}
td,th{padding:21px;border-bottom:1px solid var(--line)}
th{font-size:14px;color:var(--muted)}
td:first-child{font-weight:600}
tbody tr:hover{background:var(--wash)}
.week{display:grid;grid-template-columns:repeat(7,1fr);gap:10px}
.day{padding:18px 12px;border-top:1px solid var(--line);min-height:290px}
.day b{display:block;font:44px var(--type-serif);margin:10px 0 26px}
.day p{border-radius:8px;padding:12px;background:var(--wash);margin:8px 0}
.day:first-child{background:var(--surface);border-color:var(--pine)}
.drawer{background:var(--surface);padding:32px;min-height:100vh;gap:26px}
.drawer button{border:0;background:none;text-decoration:underline}
.weather{display:grid;grid-template-columns:130px 1fr 1.5fr 230px;align-items:center}
.weather h2{font-size:30px}
`;
const routes = [
  "Today’s groups",
  "Guide bookings",
  "Guide calendar",
  "Weather alerts",
  "Guide profile",
];
const labels = ["Today", "Bookings", "Calendar", "Weather", "Profile"];
function desk(index: number, content: string, options: Partial<ScreenSpec> = {}): ScreenSpec {
  const links = routes.flatMap((to, i) => (index === i ? [] : [{ vid: "desk000" + i, to }]));
  const nav = routes
    .map(
      (name, i) =>
        `<a data-vid="desk000${i}" href="${slugBase(name)}.html" ${index === i ? 'aria-current="page"' : ""}>${labels[i]}</a>`,
    )
    .join("");
  return {
    name: routes[index]!,
    ...options,
    links: [...links, ...(options.links ?? [])],
    html: `<main data-vid="main0001"><header class="row"><span class="brand"><img src="asset://@alto" alt="">Alto</span><alto-tabs label="Guide desk">${nav}</alto-tabs><div class="row"><span>Lea Mair</span><alto-avatar>LM</alto-avatar></div></header>
 <div class="row"><small>Guide desk / Alta Badia</small><span>Monday, 14 June 2027</span></div><h1 data-vid="heading1">${routes[index]}</h1>${content}</main>`,
  };
}
const groups = [
  ["08:00", "Fanes plateau", "Lea Mair", "6", "Pederü"],
  ["08:30", "Seceda ridge", "Nico Riva", "4", "Ortisei"],
  ["09:15", "Alpe di Siusi", "Eva Costa", "7", "Compatsch"],
] as const;
const guests = [
  ["Marta Rossi", "AL-0614", "Fanes plateau", "2", "€480", "Paid"],
  ["Theo Ward", "AL-0615", "Fanes plateau", "3", "€435", "Paid"],
  ["Ellen Park", "AL-0616", "Fanes plateau", "1", "€145", "Balance due"],
  ["Sofia Bianchi", "AL-0617", "Seceda ridge", "4", "€540", "Paid"],
  ["Iris Vogel", "AL-0618", "Alpe di Siusi", "5", "€575", "Paid"],
  ["Luca Moretti", "AL-0619", "Alpe di Siusi", "2", "€230", "Deposit"],
] as const;
const week = [
  ["Mon", "Fanes", "Seceda", "Siusi"],
  ["Tue", "Puez"],
  ["Wed", "Lago di Braies"],
  ["Thu", "Puez", "Seceda"],
  ["Fri", "Tre Cime"],
  ["Sat", "Sassolungo", "Fanes"],
  ["Sun", "Seceda", "Tre Cime"],
] as const;
const forecast = [
  [
    "06:00",
    "Fanes plateau",
    "Dry through lunch. Cloud builds from the west after 14:00.",
    "10°C",
    "Clear",
  ],
  [
    "06:15",
    "Seceda ridge",
    "Gusts near the upper cable car station from 11:00.",
    "8°C",
    "Wind · 38 km/h",
  ],
  [
    "06:30",
    "Alpe di Siusi",
    "A thin layer of valley fog is lifting near Compatsch.",
    "12°C",
    "Clearing",
  ],
  ["06:45", "Tre Cime", "Rain moving in from Misurina around 15:00.", "6°C", "Showers"],
] as const;
const drawer = {
  to: "Booking details",
  presentation: "overlay",
  overlayPosition: "right",
  animation: "slide-left",
} as const;
export const dashboard: ProductBoard = {
  name: "Alto · Guide dashboard",
  css,
  devices: ["desktop"],
  columns: 3,
  pages: [
    desk(
      0,
      `<div class="split"><section class="stack"><img class="photo" src="asset://@dolomites" alt="The Dolomites at first light"><div class="row"><h2>Fanes plateau</h2><alto-weather temp="10°C">Clear</alto-weather></div>
 <div class="row"><alto-pin>Pederü · 08:00</alto-pin><span>6 walkers · 2 staying overnight</span><alto-avatar-group><alto-avatar>MR</alto-avatar><alto-avatar tone="ink">TW</alto-avatar><alto-avatar tone="alert">EP</alto-avatar></alto-avatar-group></div><alto-elevation size="small"></alto-elevation></section>
 <section class="stack"><div class="row"><h2>Departures</h2><alto-badge>17 walkers</alto-badge></div>${groups.map(([time, route, guide, count, place]) => `<div class="row line"><b>${time}</b><div><h3>${route}</h3><small>${guide} · ${place}</small></div><span>${count} walkers</span></div>`).join("")}<div class="row"><alto-button data-vid="roster01" href="guide-bookings.html">Open bookings</alto-button><alto-link data-vid="weather1" href="weather-alerts.html">Weather alerts</alto-link></div></section></div>`,
      {
        start: "Review today’s group",
        links: [
          { vid: "roster01", to: "Guide bookings" },
          { vid: "weather1", to: "Weather alerts", animation: "dissolve" },
        ],
      },
    ),
    desk(
      1,
      `<section class="stack"><div class="row"><h2>6 bookings · 17 walkers</h2><small>Hover over AL-0614 for a preview or open Marta’s booking.</small></div>
 <table><thead><tr>${["Lead walker", "Reference", "Route", "Walkers", "Total", "Status"].map((label) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${guests.map(([name, ref, walk, count, price, status], i) => `<tr><td>${i ? name : '<alto-link data-vid="guest001" href="booking-details.html">Marta Rossi</alto-link>'}</td><td ${i ? "" : 'data-vid="preview1"'}>${ref}</td><td>${walk}</td><td>${count}</td><td>${price}</td><td><alto-badge tone="${status === "Paid" ? "pine" : "alert"}">${status}</alto-badge></td></tr>`).join("")}</tbody></table></section>`,
      {
        links: [
          { vid: "guest001", ...drawer },
          { vid: "preview1", ...drawer, trigger: "hover", animation: "instant" },
        ],
      },
    ),
    desk(
      2,
      `<section class="stack"><div class="row"><h2>14–20 June</h2><alto-link data-vid="calendar" href="guide-bookings.html">Monday’s bookings</alto-link></div><div class="week">${week.map(([day, ...walks], i) => `<article class="day">${day}<b>${14 + i}</b>${walks.map((w) => `<p>${w}</p>`).join("")}</article>`).join("")}</div><div class="row line"><alto-avatar-group><alto-avatar>LM</alto-avatar><alto-avatar tone="ink">NR</alto-avatar><alto-avatar tone="alert">EC</alto-avatar></alto-avatar-group>On duty this week · Lea Mair, Nico Riva and Eva Costa</div></section>`,
      { links: [{ vid: "calendar", to: "Guide bookings" }] },
    ),
    desk(
      3,
      `<section class="stack"><div class="row"><h2>Morning briefing</h2><alto-link data-vid="forecast" href="https://weather.provinz.bz.it/">South Tyrol weather service</alto-link></div>${forecast.map(([time, name, details, temp, label], i) => `<div class="weather line"><small>${time}</small><h2>${name}</h2><p>${details}</p><div style="text-align:right"><alto-weather tone="${i % 2 ? "alert" : "pine"}" temp="${temp}">${label}</alto-weather></div></div>`).join("")}</section>`,
      {
        links: [{ vid: "forecast", to: { action: "url", url: "https://weather.provinz.bz.it/" } }],
      },
    ),
    desk(
      4,
      `<div class="split"><section class="stack"><h2>Lea Mair</h2><p class="ts-lead">I grew up in Badia, where the path to my grandparents’ pasture was the long way home from school. I still take that detour with my groups in June.</p><img class="photo" src="asset://@dolomites" alt="Lea’s home range in South Tyrol"></section><section class="stack"><alto-guide></alto-guide><h2>Availability</h2><p class="line">Monday to Thursday · 07:00–17:00</p><alto-toggle>Email the next morning’s roster</alto-toggle><div><alto-button data-vid="calendar" href="guide-calendar.html">View calendar</alto-button></div></section></div>`,
      { links: [{ vid: "calendar", to: "Guide calendar" }] },
    ),
    {
      name: "Booking details",
      width: 450,
      height: 850,
      html: `<main class="drawer stack" data-vid="drawer01"><div class="row"><alto-badge>Paid · AL-0614</alto-badge><button data-vid="close001">Close</button></div><div><alto-avatar tone="alert">MR</alto-avatar></div><h1>Marta Rossi</h1><h2>Fanes plateau</h2><p>14–15 June · 2 walkers<br>Lea Mair · English</p><alto-pin>Pederü · 08:00</alto-pin><alto-hut></alto-hut><p>One vegetarian supper. Marta and Paolo will arrive on the first bus from San Vigilio.</p><div class="line"><alto-price amount="€480">paid on 3 May</alto-price></div></main>`,
      links: [
        { vid: "close001", to: { action: "close-overlay" } },
        {
          vid: "drawer01",
          trigger: "keydown",
          triggerParams: { key: "Escape" },
          to: { action: "close-overlay" },
        },
      ],
    },
  ],
};
