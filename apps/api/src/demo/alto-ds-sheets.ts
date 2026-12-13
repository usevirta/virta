import { palette, roles, scales } from "./alto-ds-tokens";
import type { ProductBoard, ScreenSpec } from "./alto-products";
import type { altoLibrary } from "./alto-system";

const css = `main{padding:42px 60px}
header{margin-bottom:26px;border-bottom:1px solid var(--line);padding-bottom:22px}
header h1{font-size:52px}
h2{font-size:26px;margin:18px 0 10px}
.grid{display:grid;grid-template-columns:repeat(var(--columns,4),minmax(0,1fr));gap:16px}
.grid>div{min-width:0}
.sample{display:flex;align-items:center;min-height:54px}
.sample> :is(alto-card,alto-guide,alto-hut,alto-journal,alto-nav,alto-empty,alto-elevation,alto-modal,alto-stepper,alto-input,alto-select,alto-footer){width:100%}
.sample alto-input label{margin:0}
.sample alto-input input{min-width:0;width:100%}
.sample alto-nav nav{gap:8px}
.sample alto-footer{font-size:12px}
.spec small{display:block;color:var(--muted);font-size:12px;margin:5px 0}
.swatch{height:94px;border:1px solid var(--line);border-radius:var(--radius-field);margin-bottom:8px}
.primitives .swatch{height:70px}.primitives .row{font-size:14px;gap:4px}.primitives small{font-size:13px}
.tokens h2{margin-top:32px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:64px}
.rule{font-size:23px;margin:18px 0 32px;max-width:38ch}
.example{padding:48px;background:var(--surface);min-height:320px;align-content:center;gap:22px}
.example>alto-badge,.example>alto-weather{justify-self:start}
.scale{padding:12px 0;border-top:1px solid var(--line);line-height:2}
.scale b{display:block}
.scale span{margin-right:18px;white-space:nowrap}
.type p{margin:12px 0}
.effects div{padding:15px;background:var(--surface);text-align:center}
`;
type Kit = ReturnType<typeof altoLibrary>;
function page(name: string, body: string): ScreenSpec {
  return {
    name,
    html: `<main><header class="row"><h1>${name}</h1><span class="brand"><img src="asset://@alto" alt="">Alto Outdoors</span></header>${body}</main>`,
  };
}

function colors(label: string, index: number) {
  const swatch = (name: string, color: string, text: string) =>
    `<div><div class="swatch" style="background:var(--${color})"></div><div class="row"><b>${name}</b><small>${text}</small></div></div>`;
  return page(
    "Color · " + label,
    `<section class="tokens"><h2>Semantic colors</h2><div class="grid">${Object.entries(roles)
      .map(([role, values]) => swatch(role, role, values[index]!))
      .join("")}</div>
 <h2>Color primitives</h2><div class="grid primitives" style="--columns:8">${Object.entries(palette)
   .map(([name, value]) => swatch(name, "color-" + name, value))
   .join("")}</div></section>`,
  );
}

function variants(kit: Kit, title: string, height: number, groups: [string, number][]): ScreenSpec {
  return {
    height,
    ...page(
      title,
      groups
        .map(([name, columns]) => {
          const { component } = kit.find((item) => item.component.tag === "alto-" + name)!;
          const { tag, variants } = component;
          let combinations: Record<string, string>[] = [{}];
          for (const axis of variants ?? [])
            combinations = combinations.flatMap((row) =>
              axis.values.map((value) => ({ ...row, [axis.name]: value })),
            );
          return `<section class="spec"><h2>${component.name}</h2><div class="grid" style="--columns:${columns}">${combinations
            .map((row) => {
              const attrs = Object.entries(row)
                .map(([key, value]) => `${key}="${value}"`)
                .join(" ");
              return `<div><div class="sample" ${row.state === "disabled" ? "inert" : ""}><${tag} ${attrs}></${tag}></div><small>${Object.values(row).join(" / ")}</small></div>`;
            })
            .join("")}</div></section>`;
        })
        .join(""),
    ),
  };
}
function guidance(name: string, yes: string, good: string, no: string, bad: string) {
  return page(
    name,
    `<div class="pair">${[
      [yes, good],
      [no, bad],
    ]
      .map(
        ([rule, example], i) =>
          `<section><alto-badge tone="${i ? "alert" : "pine"}">${i ? "Don’t" : "Do"}</alto-badge><p class="rule">${rule}</p><div class="example stack">${example}</div></section>`,
      )
      .join("")}</div>`,
  );
}

export function sheets(kit: Kit): ProductBoard {
  return {
    name: "Design system",
    css,
    columns: 3,
    devices: ["desktop"],
    pages: [
      colors("Light", 0),
      { ...colors("Dark", 1), mode: "dark" },
      { ...colors("High contrast", 2), mode: "contrast" },
      page(
        "Type, space and motion",
        `<div class="pair"><section class="type">${["Display", "Heading", "Title", "Lead", "Body", "Control", "Note", "Caption"].map((style, i) => `<p class="ts-${style.toLowerCase()}">${["Dolomites", "Fanes plateau", "Meet your guide", "A night at the hut", "We leave Pederü at eight.", "Check dates", "Half board included", "Alta Badia · Italy"][i]}</p>`).join("")}
 <h2>Effects</h2><div class="grid effects" style="--columns:5">${["Raised", "Lift", "Floating", "Inset", "Frost"].map((name) => `<div class="fx-${name.toLowerCase()}">${name}</div>`).join("")}</div></section>
 <section>${Object.entries(scales)
   .map(
     ([name, group]) =>
       `<div class="scale"><b>${name} / ${name === "Motion" ? "ms" : "px"}</b>${Object.values<
         Record<string, number>
       >(group)
         .flatMap((values) =>
           Object.entries(values).map(([label, n]) => `<span>${label} · ${n}</span>`),
         )
         .join("")}</div>`,
   )
   .join(
     "",
   )}<div class="scale"><b>Grid columns</b>Desktop 12 · Guide 12 · Tablet 8 · Mail 6 · Mobile 4</div></section></div>`,
      ),
      variants(kit, "Actions and links", 960, [
        ["button", 6],
        ["icon-button", 6],
        ["link", 5],
      ]),
      variants(kit, "Booking controls", 1200, [
        ["input", 4],
        ["select", 3],
        ["stepper", 3],
        ["date", 4],
        ["checkbox", 3],
        ["radio", 3],
        ["toggle", 3],
      ]),
      variants(kit, "People and places", 1390, [
        ["avatar", 6],
        ["avatar-group", 2],
        ["card", 2],
        ["hut", 2],
        ["guide", 2],
        ["journal", 2],
      ]),
      variants(kit, "Navigation and feedback", 1450, [
        ["nav", 2],
        ["tabs", 2],
        ["breadcrumb", 2],
        ["footer", 2],
        ["modal", 2],
        ["toast", 3],
        ["empty", 2],
      ]),
      variants(kit, "Trail information", 1170, [
        ["tag", 2],
        ["badge", 3],
        ["rating", 2],
        ["price", 2],
        ["pin", 3],
        ["weather", 3],
        ["elevation", 2],
      ]),
      guidance(
        "Booking actions",
        "Show the full cost and party size before asking for payment.",
        '<h2>Fanes plateau</h2><p>2 walkers · Guide and half board</p><alto-price amount="€480">total</alto-price><alto-button href="checkout.html">Confirm and pay €480</alto-button>',
        "Don’t show the guide fee alone when the stay adds €95 per walker.",
        '<h2>Fanes plateau</h2><alto-price></alto-price><alto-button href="checkout.html">Continue</alto-button>',
      ),
      guidance(
        "Trail conditions",
        "Name the affected route and the time of the change.",
        '<alto-weather tone="alert" temp="8°C">Wind · 38 km/h</alto-weather><h2>Seceda ridge</h2><p>Gusts near the upper station from 11:00. Check in with Nico at the valley station.</p>',
        "Don’t rely on a color or an unexplained warning to change plans.",
        '<alto-badge tone="alert">Alert</alto-badge><h2>Weather update</h2><p>Conditions have changed.</p>',
      ),
    ],
  };
}
