import {
  Component,
  IconSet,
  newId,
  type ComponentSource,
  type ProjectDocAccessor,
  type VariableScope,
} from "@virta/schema";
import { editFontFace, setDefaultFont } from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import {
  addMode,
  createCollection,
  createEffectStyle,
  createGridStyle,
  createTextStyle,
  createVariable,
  setAlias,
} from "@virta/tokens";

import { additionalMasters, stateAxis, states } from "./alto-ds-components";
import { foundations } from "./alto-ds-tokens";

export type AltoAssets = {
  font: string;
  photo: string;
  icons: Record<"menu" | "arrow" | "peak", string>;
};

export function altoSystem(project: ProjectDocAccessor, assets: AltoAssets) {
  const family = "Instrument Sans";
  editFontFace(project, assets.font, family, {}, "user");
  setDefaultFont(project, family, "user");
  const icons = IconSet.parse({ id: newId(), name: "trail", icons: assets.icons });
  project.library.record("iconSets")!.set(icons.id, icons, "user");

  const { collectionId, modeId } = createCollection(
    project,
    { name: "Alto", modeName: "Light" },
    "user",
  );
  const dark = addMode(project, collectionId, "Dark", "user");
  function token(name: string, scope: VariableScope, day: string | number, night = day) {
    return createVariable(
      project,
      collectionId,
      {
        name,
        scopes: [scope],
        type: typeof day === "number" ? "number" : scope === "font-family" ? "string" : "color",
        values: { [modeId]: day, [dark]: night },
      },
      "user",
    ).id;
  }
  const ink = token("ink", "fill", "#152c38", "#f7f5ed");
  const paper = token("paper", "fill", "#f7f5ed", "#122732");
  const surface = token("surface", "fill", "#ffffff", "#203c47");
  const pine = token("pine", "fill", "#245c4c", "#b8e4bf");
  const shadow = token("shade", "effect", "#10263526", "#00000050");
  const action = token("action", "fill", "#152c38");
  const label = token("label", "text", "#f7f5ed");
  for (const mode of [modeId, dark]) {
    setAlias(project, collectionId, action, mode, ink, "user");
    setAlias(project, collectionId, label, mode, paper, "user");
  }
  const gap = token("space/gutter", "gap", 24);
  const inset = token("space/inset", "spacing", 16);
  const card = token("radius/card", "radius", 18);
  const pill = token("radius/pill", "radius", 999);
  const sans = token("type/sans", "font-family", family);
  const weight = token("type/strong", "font-weight", 600);
  const size = token("type/body", "size", 18);
  for (const caption of [false, true]) {
    createTextStyle(
      project,
      {
        name: caption ? "Caption" : "Body",
        fontFamily: { var: sans },
        fontWeight: caption ? { var: weight } : 400,
        fontSize: caption ? 13 : { var: size },
        letterSpacing: caption ? 1.2 : 0,
        lineHeight: "1.5",
        textTransform: caption ? "uppercase" : "none",
      },
      "user",
    );
  }
  createEffectStyle(
    project,
    {
      name: "Lift",
      effects: [{ type: "drop-shadow", x: 0, y: 8, blur: 28, spread: 0, color: { var: shadow } }],
    },
    "user",
  );
  createEffectStyle(
    project,
    { name: "Frost", effects: [{ type: "background-blur", radius: 16 }] },
    "user",
  );
  createGridStyle(
    project,
    { name: "Desktop", columns: 12, gutter: { var: gap }, margin: 64 },
    "user",
  );
  createGridStyle(
    project,
    { name: "Mobile", columns: 4, gutter: { var: inset }, margin: { var: inset } },
    "user",
  );
  const contrast = foundations(project, collectionId, modeId, dark, {
    ink,
    paper,
    surface,
    pine,
    gap,
    inset,
    card,
    pill,
    sans,
    weight,
    body: size,
    shadow,
  });
  return { collectionId, dark, contrast };
}

export function master(
  name: string,
  tag: string,
  template: string,
  css: string,
  slots = [""],
  props: Component["props"] = [],
  variants: Component["variants"] = [],
) {
  const component = Component.parse({
    id: newId(),
    name,
    tag: "alto-" + tag,
    props,
    slots: slots.map((name) => ({ name })),
    variants,
    encapsulation: "light",
  });
  const source: ComponentSource = {
    template: normalizeVids(template).html,
    css: `:host{font-family:var(--type-sans,Arial),sans-serif}${css}`,
    js: "",
  };
  return { component, source };
}

export function altoLibrary() {
  return [
    master(
      "Button",
      "button",
      '<a class="action" href="{{href}}"><slot>Explore trails</slot></a>',
      `:host{display:inline-block}
      :host .action{display:inline-flex;align-items:center;gap:var(--space-gutter,24px);color:var(--label,#f7f5ed);background:var(--action,#152c38);border-radius:var(--radius-pill,999px);padding:16px 26px;font:var(--type-strong,600) 17px var(--type-sans,Arial),sans-serif;text-decoration:none}
      :host([kind=light]) .action{color:#152c38;background:white}
      :host([size=small]) .action{font-size:15px;padding:12px 20px}
      :host .action:hover{transform:translateY(-2px)}` + states,
      [""],
      [{ name: "href", type: "string", default: "destinations.html" }],
      [
        { name: "kind", values: ["solid", "light"] },
        { name: "size", values: ["large", "small"] },
        stateAxis,
      ],
    ),
    master(
      "Trail card",
      "card",
      '<article class="fx-lift"><slot name="heading"><h2>Fanes plateau</h2></slot><slot>6 hours · 14 km</slot><slot name="action"></slot></article>',
      `:host{display:block}
      :host article{color:var(--ink,#152c38);padding:var(--space-gutter,24px);background:var(--surface,#fff);border-radius:var(--radius-card,18px)}
      :host h2{margin:0;font-size:26px;letter-spacing:-.04em}:host([size=small]) article{padding:14px}`,
      ["heading", "", "action"],
      [],
      [{ name: "size", values: ["regular", "small"] }],
    ),
    master(
      "Navigation bar",
      "nav",
      '<nav aria-label="Main"><slot name="brand"><strong>Alto</strong></slot><slot><span>Destinations</span></slot><slot name="menu"><span>Menu</span></slot></nav>',
      `:host nav{display:flex;gap:var(--space-gutter,24px);align-items:center;justify-content:space-between;position:relative;z-index:2}
      :host a{text-decoration:none;color:inherit}
      :host a:hover{text-decoration:underline}:host([kind=compact]) nav{gap:10px;font-size:14px}`,
      ["brand", "", "menu"],
      [],
      [{ name: "kind", values: ["regular", "compact"] }],
    ),
    master(
      "Trail tag",
      "tag",
      '<span class="trail-tag ts-caption"><slot>Guided</slot></span>',
      ".trail-tag{display:inline-flex;align-items:center;gap:8px;color:var(--pine,#245c4c);border:1px solid;border-radius:var(--radius-pill,999px);padding:6px 12px}:host([tone=alert]) .trail-tag{color:var(--alert)}",
      [""],
      [],
      [{ name: "tone", values: ["pine", "alert"] }],
    ),
    master(
      "Booking input",
      "input",
      '<label>{{label}}<input type="email" placeholder="{{hint}}" autocomplete="email"></label>',
      `:host label{display:grid;gap:8px;font-size:15px;font-weight:var(--type-strong,600);margin:var(--space-gutter,24px) 0}
      :host input{font:inherit;background:var(--surface,#fff);color:var(--ink,#152c38);border:1px solid var(--pine,#245c4c);border-radius:10px;padding:var(--space-inset,16px)}:host([state=hover]) input{outline:2px solid var(--pine)}:host([state=error]) input{border-color:var(--alert)}` +
        states,
      [],
      [
        { name: "label", type: "string", default: "Email" },
        { name: "hint", type: "string", default: "you@example.com" },
      ],
      [{ name: "state", values: [...stateAxis.values, "error"] }],
    ),
    ...additionalMasters(master),
  ];
}
