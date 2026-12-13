import type { master } from "./alto-system";

const axis = (name: string, ...values: string[]) => ({ name, values });
const prop = (name: string, value: string) => ({ name, type: "string" as const, default: value });
export const stateAxis = axis("state", "default", "hover", "disabled");
export const states = `:host{transition:filter calc(var(--duration-hover,180)*1ms) ease-out}
:host([state=hover]),:host(:hover){filter:brightness(.86)}
:host([state=disabled]){opacity:.45;pointer-events:none;user-select:none}`;
const size = axis("size", "regular", "small");
const tone = axis("tone", "pine", "alert", "ink");
const tones = `:host{--accent:var(--pine,#245c4c)}
:host([tone=alert]){--accent:var(--alert,#a1351a)}
:host([tone=ink]){--accent:var(--ink,#152c38)}`;
const chip =
  tones +
  `:host{display:inline-flex;align-items:center;gap:6px;border-radius:var(--radius-pill);background:color-mix(in srgb,var(--accent) 10%,var(--surface));color:var(--accent);padding:6px 12px;font-size:13px;font-weight:600}`;
const panel = `:host{display:grid;align-content:start;gap:var(--space-compact);background:var(--surface);color:var(--ink);border-radius:var(--radius-card);padding:var(--space-inset)}
:host([size=small]){padding:10px;gap:6px;font-size:14px}
:host strong{display:block;font-size:1.15em}`;
const round =
  tones +
  `:host{display:inline-grid;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--accent);color:var(--paper);font-weight:600}
:host([size=small]){width:32px;height:32px;font-size:13px}`;

export function additionalMasters(make: typeof master) {
  return [
    make(
      "Icon button",
      "icon-button",
      '<button type="button" aria-label="{{label}}"><slot><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 5h16M2 10h16M2 15h16"/></svg></slot></button>',
      round +
        states +
        `:host button{display:grid;place-items:center;cursor:pointer;background:none;color:inherit;width:100%;height:100%;border:0;border-radius:inherit}
    :host([kind=outline]){color:var(--pine);background:transparent;outline:1px solid}`,
      [""],
      [prop("label", "Menu")],
      [axis("kind", "solid", "outline"), size, stateAxis],
    ),
    make(
      "Text link",
      "link",
      '<a href="{{href}}"><slot>See departures</slot></a>',
      tones +
        states +
        `:host a{color:var(--accent);text-underline-offset:4px;font-weight:600}:host([state=hover]) a,:host a:hover{text-decoration-thickness:2px}`,
      [""],
      [prop("href", "destinations.html")],
      [tone, stateAxis],
    ),
    make("Status badge", "badge", "<slot>Confirmed</slot>", chip, [""], [], [tone]),
    make("Avatar", "avatar", "<slot>LM</slot>", round, [""], [], [size, tone]),
    make(
      "Avatar group",
      "avatar-group",
      '<slot><alto-avatar>LM</alto-avatar><alto-avatar tone="ink">NR</alto-avatar><alto-avatar tone="alert">+4</alto-avatar></slot>',
      `:host{display:inline-flex;padding-left:9px}:host alto-avatar{margin-left:-9px;outline:2px solid var(--surface)}:host([kind=spaced]){gap:16px}`,
      [""],
      [],
      [axis("kind", "stacked", "spaced")],
    ),
    make(
      "Region select",
      "select",
      "<label>{{label}}<slot><select><option>Alta Badia</option><option>Val Gardena</option><option>Val Pusteria</option></select></slot></label>",
      states +
        `:host label{display:grid;gap:6px;font-weight:600}:host select{font:inherit;color:var(--ink);border:1px solid var(--pine);background:var(--surface);border-radius:var(--radius-field);padding:12px;width:100%}:host([state=hover]) select{outline:2px solid var(--pine)}`,
      [""],
      [prop("label", "Valley")],
      [stateAxis],
    ),
    ...(["checkbox", "radio", "toggle"] as const).map((kind) =>
      make(
        { checkbox: "Checkbox", radio: "Radio", toggle: "Toggle" }[kind],
        kind,
        `<label><input type="${kind === "radio" ? "radio" : "checkbox"}" name="{{group}}"${kind === "toggle" ? ' role="switch"' : ""}><slot>Hut updates</slot></label>`,
        states +
          `:host label{display:inline-flex;align-items:center;gap:10px;cursor:pointer}:host input{width:20px;height:20px;margin:0;accent-color:var(--pine)}
      :host([state=hover]) input,:host input:hover{outline:2px solid var(--pine);outline-offset:3px}` +
          (kind === "toggle"
            ? `:host input{appearance:none;background:var(--muted);width:38px;border-radius:20px;padding:3px}:host input:before{display:block;content:"";width:14px;height:14px;background:var(--paper);border-radius:50%}:host input:checked{background:var(--pine)}:host input:checked:before{transform:translateX(18px)}`
            : ""),
        [""],
        [prop("group", "updates")],
        [stateAxis],
      ),
    ),
    make(
      "Date picker cell",
      "date",
      '<button type="button"><slot>14</slot></button>',
      states +
        `:host button{background:var(--surface);color:var(--ink);border:none;border-radius:var(--radius-field);width:42px;height:44px;font:inherit;cursor:pointer}:host([state=selected]) button{background:var(--pine);color:var(--paper)}:host([state=hover]) button,:host button:hover{outline:1px solid var(--pine)}`,
      [""],
      [],
      [axis("state", "default", "hover", "selected", "disabled")],
    ),
    make(
      "Party stepper",
      "stepper",
      '<label><slot>Walkers</slot><input type="number" min="1" max="8" value="{{count}}"></label>',
      states +
        `:host label{display:flex;align-items:center;gap:14px;justify-content:space-between}:host input{font:inherit;background:var(--surface);color:var(--ink);padding:8px;width:5em;border:1px solid var(--pine);border-radius:var(--radius-field)}`,
      [""],
      [prop("count", "2")],
      [stateAxis],
    ),
    make(
      "Rating",
      "rating",
      '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="currentColor"><path d="m10 1 3 6 6 1-4.5 4.5 1 6L10 16l-5.5 2.5 1-6L1 8l6-1Z"/></svg><slot>4.9 · 86 reviews</slot>',
      `:host{display:inline-flex;gap:5px;align-items:center;color:var(--pine);font-weight:600}:host([size=small]){font-size:13px}`,
      [""],
      [],
      [size],
    ),
    make(
      "Price block",
      "price",
      "<b>{{amount}}</b> <slot>per walker</slot>",
      `:host{display:inline-block;font-size:14px}:host b{font-size:24px;letter-spacing:-.03em}:host([size=small]) b{font-size:18px}`,
      [""],
      [prop("amount", "€145")],
      [size],
    ),
    make(
      "Hut card",
      "hut",
      '<div><alto-tag>Rifugio</alto-tag></div><strong><slot name="heading">Fanes · 2,060 m</slot></strong><slot>Shared room with half board</slot><slot name="action"><alto-price size="small" amount="€95">per night</alto-price></slot>',
      panel,
      ["heading", "", "action"],
      [],
      [size],
    ),
    make(
      "Guide card",
      "guide",
      '<div><slot name="portrait"><alto-avatar>LM</alto-avatar></slot></div><strong><slot name="heading">Lea Mair</slot></strong><slot>Alta Badia · English, Ladin, Italian</slot><alto-rating size="small"></alto-rating>',
      panel,
      ["portrait", "heading", ""],
      [],
      [size],
    ),
    make(
      "Journal card",
      "journal",
      '<slot name="cover"><div><alto-badge>Field notes</alto-badge></div></slot><strong><slot name="heading">A night above the clouds</slot></strong><slot>Lea Mair · 5 min read</slot>',
      panel,
      ["cover", "heading", ""],
      [],
      [size],
    ),
    make(
      "Footer",
      "footer",
      '<strong><slot name="brand">Alto</slot></strong><slot>Badia, South Tyrol</slot><slot name="contact">Via San Linert 8</slot>',
      `:host{display:flex;gap:12px;flex-wrap:wrap;justify-content:space-between;border-top:1px solid var(--line);padding:20px 0;font-size:14px}:host([kind=stack]){display:grid;gap:4px}`,
      ["brand", "", "contact"],
      [],
      [axis("kind", "row", "stack")],
    ),
    make(
      "Tabs",
      "tabs",
      '<nav aria-label="{{label}}"><slot><span aria-current="page">Upcoming</span><span>Past</span></slot></nav>',
      `:host nav{display:flex;align-items:center;gap:20px;font-weight:600}:host nav>*{padding:10px 0;color:var(--muted);text-decoration:none}:host nav [aria-current]{color:var(--pine);box-shadow:inset 0 -2px}:host([kind=pill]) nav{gap:6px}:host([kind=pill]) nav>*{padding:9px 14px}:host([kind=pill]) [aria-current]{background:var(--wash);border-radius:var(--radius-pill);box-shadow:none}`,
      [""],
      [prop("label", "Trips")],
      [axis("kind", "line", "pill")],
    ),
    make(
      "Breadcrumb",
      "breadcrumb",
      '<nav aria-label="Breadcrumb"><slot name="parent"><alto-link href="home.html">Home</alto-link></slot> / <slot>Fanes</slot></nav>',
      ":host{font-size:15px}:host([size=small]){font-size:13px}",
      ["parent", ""],
      [],
      [size],
    ),
    make(
      "Modal",
      "modal",
      '<section role="dialog" aria-label="{{title}}"><strong>{{title}}</strong><slot>Changes are free up to seven days before your walk.</slot><slot name="action"><alto-link>View dates</alto-link></slot></section>',
      panel +
        `:host section{display:grid;gap:16px}:host([kind=sheet]){border-radius:18px 18px 0 0}`,
      ["", "action"],
      [prop("title", "Change dates")],
      [axis("kind", "dialog", "sheet")],
    ),
    make(
      "Toast",
      "toast",
      '<alto-badge tone="{{tone}}">{{status}}</alto-badge><slot>Fanes plateau</slot>',
      tones +
        `:host{display:flex;align-items:center;gap:12px;padding:12px;background:var(--surface);border:1px solid var(--accent);border-radius:var(--radius-field)}`,
      [""],
      [prop("status", "Saved")],
      [tone],
    ),
    make(
      "Map pin",
      "pin",
      '<svg width="19" height="24" viewBox="0 0 20 25" fill="currentColor"><path fill-rule="evenodd" d="M10 24Q1 14 1 10a9 9 0 1 1 18 0q0 4-9 14M6 10a4 4 0 1 0 8 0 4 4 0 1 0-8 0"/></svg><slot>Pederü</slot>',
      tones +
        `:host{display:inline-flex;align-items:center;gap:7px;color:var(--accent);font-weight:600}`,
      [""],
      [],
      [tone],
    ),
    make(
      "Elevation chart",
      "elevation",
      '<svg role="img" aria-label="Ascent to the plateau and descent" viewBox="0 0 320 66" preserveAspectRatio="none"><path fill="currentColor" fill-opacity=".12" d="M0 64 32 51 46 54 92 20 116 25 147 11 163 16 188 6 240 40 256 38 290 58 320 64Z"/><path fill="none" stroke="currentColor" stroke-width="2" d="M0 64 32 51 46 54 92 20 116 25 147 11 163 16 188 6 240 40 256 38 290 58 320 64"/></svg><slot>14 km · 780 m ascent</slot>',
      `:host{display:grid;gap:6px;color:var(--pine);font-size:14px}:host svg{width:100%;height:72px}:host([size=small]) svg{height:40px}`,
      [""],
      [],
      [size],
    ),
    make(
      "Weather chip",
      "weather",
      "<b>{{temp}}</b><slot>Clear</slot>",
      chip,
      [""],
      [prop("temp", "14°C")],
      [tone],
    ),
    make(
      "Empty state",
      "empty",
      '<strong>{{title}}</strong><slot>Your saved routes will appear here.</slot><slot name="action"><alto-link>Explore trails</alto-link></slot>',
      panel,
      ["", "action"],
      [prop("title", "No saved walks")],
      [size],
    ),
  ];
}
