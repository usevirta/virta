import type {
  Collection,
  CollectionId,
  ModeId,
  StyleId,
  TokenSet,
  Variable,
  VariableScope,
  VariableValue,
  VarId,
} from "@virta/schema";

export type CssUnit = "px" | "";

/** Per-variable unit override, keyed by variable id. */
export type UnitOverrides = Readonly<Record<string, CssUnit>>;

export type TokenIssue =
  | { code: "alias_cycle"; variables: VarId[] }
  | { code: "missing_alias_target"; variable: VarId; target: VarId }
  | { code: "broken_alias_dependency"; variable: VarId }
  | { code: "duplicate_css_name"; cssName: string; variables: VarId[] }
  | { code: "unsafe_value"; owner: VarId | StyleId; field: string }
  | { code: "missing_variable"; owner: StyleId; field: string; variable: VarId }
  /** An entry of the stored token set failed validation and was left out. */
  | { code: "invalid_entry"; path: string[] }
  /** Concurrent edits removed every mode of a collection; `mode` was synthesized as its default. */
  | { code: "collection_without_modes"; collection: CollectionId; mode: ModeId }
  /** The stored default mode no longer exists; `mode` (the first remaining one) is used instead. */
  | { code: "missing_default_mode"; collection: CollectionId; mode: ModeId }
  /** Several modes share a slug; every mode after the first one is selected by its id instead. */
  | { code: "duplicate_mode_slug"; collection: CollectionId; modes: ModeId[] }
  /** A stored effect style has more than `MAX_EFFECTS_PER_STYLE` effects; the extra ones were dropped. */
  | { code: "too_many_effects"; style: StyleId; dropped: number }
  /** The `<html>` attribute of the variable would collide with the `data-mode-*` attributes; it is not set. */
  | { code: "reserved_attribute"; variable: VarId; attribute: string };

const DIMENSIONAL_SCOPES: ReadonlySet<VariableScope> = new Set([
  "radius",
  "gap",
  "spacing",
  "size",
]);

export type VariableEntry = { collection: Collection; variable: Variable };

export function indexVariables(tokenSet: TokenSet): Map<VarId, VariableEntry> {
  const index = new Map<VarId, VariableEntry>();
  for (const collection of Object.values(tokenSet.collections)) {
    for (const variable of Object.values(collection.variables)) {
      index.set(variable.id, { collection, variable });
    }
  }
  return index;
}

export function isAlias(value: unknown): value is { alias: VarId } {
  return typeof value === "object" && value !== null && "alias" in value;
}

/** `px` when every scope is dimensional (radius, gap, spacing, size), unitless otherwise; an override wins. */
export function numberUnit(variable: Variable, overrides?: UnitOverrides): CssUnit {
  const override = overrides?.[variable.id];
  if (override !== undefined) return override;
  const scopes = variable.scopes;
  return scopes !== undefined && scopes.length > 0 && scopes.every((s) => DIMENSIONAL_SCOPES.has(s))
    ? "px"
    : "";
}

function hasControlOrMarkup(value: string): boolean {
  for (const char of value) {
    if (char < " " || char === "<") return true;
  }
  return false;
}

/** CSS named colors (CSS Color 4) plus `transparent` and `currentcolor`. */
const NAMED_COLORS = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk " +
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki " +
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue " +
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite " +
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen " +
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum " +
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen " +
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow " +
    "yellowgreen transparent currentcolor"
  ).split(" "),
);

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUMBER = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
/** A color channel: a number, a percentage or `none`. */
const CHANNEL = new RegExp(`^(?:${NUMBER}%?|none)$`, "i");
/** A hue channel: a number, an angle or `none`. */
const HUE = new RegExp(`^(?:${NUMBER}(?:deg|grad|rad|turn)?|none)$`, "i");
/** Position of the hue channel per color function. */
const HUE_POSITION: Readonly<Record<string, number>> = { hsl: 0, hsla: 0, lch: 2, oklch: 2 };

function validChannels(name: string, channels: readonly string[]): boolean {
  return channels.every((part, i) => (i === HUE_POSITION[name] ? HUE : CHANNEL).test(part));
}
const COLOR_FUNCTION = /^([a-z-]+)\(\s*([^()]*?)\s*\)$/i;
const COLOR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "lab", "lch", "oklab", "oklch"]);
const LEGACY_COMMA_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla"]);
const PREDEFINED_SPACES = new Set([
  "srgb",
  "srgb-linear",
  "display-p3",
  "a98-rgb",
  "prophoto-rgb",
  "rec2020",
  "xyz",
  "xyz-d50",
  "xyz-d65",
]);

/** Space separated channels with an optional `/ alpha` (`r g b`, `l c h / 50%`), after a color space for `color()`. */
function modernChannels(name: string, args: string, spaces?: ReadonlySet<string>): boolean {
  const [main = "", alpha, extra] = args.split("/").map((part) => part.trim());
  if (extra !== undefined) return false;
  if (alpha !== undefined && !CHANNEL.test(alpha)) return false;
  const parts = main.split(/\s+/);
  if (spaces && !spaces.has(parts.shift()?.toLowerCase() ?? "")) return false;
  return parts.length === 3 && validChannels(name, parts);
}

/**
 * A raw color is safe (and valid) when it is a hex color, a named color, or one of `rgb()`,
 * `rgba()`, `hsl()`, `hsla()`, `lab()`, `lch()`, `oklab()`, `oklch()` and `color()` whose
 * channels are numbers, percentages or `none` (angles only for the hue of hsl, lch and oklch).
 * Nothing else is emitted, so a value can never swallow or end a declaration.
 */
export function isSafeColor(value: string): boolean {
  const text = value.trim();
  if (HEX_COLOR.test(text) || NAMED_COLORS.has(text.toLowerCase())) return true;
  const match = COLOR_FUNCTION.exec(text);
  if (!match) return false;
  const name = match[1]!.toLowerCase();
  const args = match[2]!;
  if (name === "color") return modernChannels(name, args, PREDEFINED_SPACES);
  if (!COLOR_FUNCTIONS.has(name)) return false;
  if (args.includes(",")) {
    if (!LEGACY_COMMA_FUNCTIONS.has(name)) return false;
    const parts = args.split(",").map((part) => part.trim());
    const alpha = parts[3];
    return (
      (parts.length === 3 || parts.length === 4) &&
      validChannels(name, parts.slice(0, 3)) &&
      (alpha === undefined || CHANNEL.test(alpha))
    );
  }
  return modernChannels(name, args);
}

const FAMILY = String.raw`(?:"[^"\\]*"|'[^'\\]*'|[A-Za-z0-9_-]+(?: +[A-Za-z0-9_-]+)*)`;
const FONT_FAMILY_LIST = new RegExp(`^ *${FAMILY}(?: *, *${FAMILY})* *$`);

/** A raw font family list is safe when it is a comma separated list of quoted strings (no escapes) or plain names. */
export function isSafeFontFamily(value: string): boolean {
  return !hasControlOrMarkup(value) && FONT_FAMILY_LIST.test(value);
}

const LENGTH_UNITS = [
  "px",
  "em",
  "rem",
  "ex",
  "rex",
  "cap",
  "ch",
  "ic",
  "lh",
  "rlh",
  "vw",
  "vh",
  "vi",
  "vb",
  "vmin",
  "vmax",
  "svw",
  "svh",
  "lvw",
  "lvh",
  "dvw",
  "dvh",
  "cqw",
  "cqh",
  "cqi",
  "cqb",
  "cqmin",
  "cqmax",
  "cm",
  "mm",
  "q",
  "in",
  "pt",
  "pc",
];
const LINE_HEIGHT = new RegExp(
  String.raw`^(?:normal|(?:\d+(?:\.\d*)?|\.\d+)(?:%|${LENGTH_UNITS.join("|")})?)$`,
  "i",
);

/** A raw line height is safe when it is `normal`, a number, a percentage or a length with a CSS unit (`1.5`, `150%`, `24px`). */
export function isSafeLineHeight(value: string): boolean {
  return LINE_HEIGHT.test(value.trim());
}

/**
 * CSS text of a literal variable value, or undefined when it cannot be emitted safely.
 * Numbers get `unit` (see `effectiveUnits`), booleans become `true`/`false`, strings are quoted
 * unless the variable is a font family (a raw family list).
 */
export function formatLiteral(
  variable: Variable,
  value: VariableValue,
  unit: CssUnit = numberUnit(variable),
): string | undefined {
  switch (variable.type) {
    case "number": {
      const n = typeof value === "number" ? value : Number(value);
      return Number.isFinite(n) ? `${n}${unit}` : undefined;
    }
    case "boolean":
      return value === true || value === "true" ? "true" : "false";
    case "string": {
      const text = String(value);
      if (variable.scopes?.includes("font-family"))
        return isSafeFontFamily(text) ? text : undefined;
      if (hasControlOrMarkup(text)) return undefined;
      return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    case "color": {
      const text = String(value);
      return isSafeColor(text) ? text : undefined;
    }
  }
}

/** Value of a variable in a mode, falling back to the default mode value like the generated CSS does. */
export function effectiveValue(
  collection: Collection,
  variable: Variable,
  modeId: ModeId,
): VariableValue | { alias: VarId } | undefined {
  return variable.values[modeId] ?? variable.values[collection.defaultModeId];
}

/** Alias targets of a variable with the modes (of its own collection) in which each one applies. */
function aliasEdges({ collection, variable }: VariableEntry): Map<VarId, Set<ModeId>> {
  const edges = new Map<VarId, Set<ModeId>>();
  for (const mode of collection.modes) {
    const value = effectiveValue(collection, variable, mode.id);
    if (!isAlias(value)) continue;
    const modes = edges.get(value.alias) ?? new Set<ModeId>();
    modes.add(mode.id);
    edges.set(value.alias, modes);
  }
  return edges;
}

/** Above this many mode combinations a strongly connected alias group is treated as a cycle without enumerating them. */
const MAX_MODE_COMBINATIONS = 4096;

/** Strongly connected components (iterative Tarjan) of the alias graph, in a deterministic order. */
function components(ids: readonly VarId[], edges: ReadonlyMap<VarId, VarId[]>): VarId[][] {
  const order = new Map<VarId, number>();
  const low = new Map<VarId, number>();
  const stack: VarId[] = [];
  const onStack = new Set<VarId>();
  const result: VarId[][] = [];
  let counter = 0;
  for (const root of ids) {
    if (order.has(root)) continue;
    const work: { id: VarId; next: number }[] = [{ id: root, next: 0 }];
    order.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const targets = edges.get(frame.id) ?? [];
      if (frame.next < targets.length) {
        const target = targets[frame.next]!;
        frame.next += 1;
        if (!order.has(target)) {
          order.set(target, counter);
          low.set(target, counter);
          counter += 1;
          stack.push(target);
          onStack.add(target);
          work.push({ id: target, next: 0 });
        } else if (onStack.has(target)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, order.get(target)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
      if (low.get(frame.id) === order.get(frame.id)) {
        const component: VarId[] = [];
        let member: VarId | undefined;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.id);
        result.push(component.sort());
      }
    }
  }
  return result;
}

/** Rotates a cycle so it starts at its smallest id, giving every peer the same report. */
function canonicalCycle(cycle: VarId[]): VarId[] {
  let start = 0;
  cycle.forEach((id, i) => {
    if (id < cycle[start]!) start = i;
  });
  return [...cycle.slice(start), ...cycle.slice(0, start)];
}

/**
 * Cycles of a strongly connected alias group that some mode selection can realize: modes of one
 * collection are mutually exclusive, so `a -> b` in light and `b -> a` in dark is not a cycle.
 */
function realizableCycles(
  index: ReadonlyMap<VarId, VariableEntry>,
  members: readonly VarId[],
): VarId[][] {
  const inside = new Set(members);
  const collections = [
    ...new Map(members.map((id) => [index.get(id)!.collection.id, index.get(id)!.collection])),
  ]
    .map(([, collection]) => collection)
    .sort((a, b) => a.id.localeCompare(b.id));
  const combinations = collections.reduce((n, c) => n * Math.max(c.modes.length, 1), 1);
  if (combinations > MAX_MODE_COMBINATIONS) return [[...members]];

  const cycles = new Map<string, VarId[]>();
  const selection = new Map<CollectionId, ModeId>();
  const findCycles = () => {
    const next = (id: VarId): VarId | undefined => {
      const entry = index.get(id)!;
      const mode = selection.get(entry.collection.id);
      const value =
        mode === undefined ? undefined : effectiveValue(entry.collection, entry.variable, mode);
      return isAlias(value) && inside.has(value.alias) ? value.alias : undefined;
    };
    const done = new Set<VarId>();
    for (const start of members) {
      const walk: VarId[] = [];
      const onWalk = new Set<VarId>();
      let current: VarId | undefined = start;
      while (current !== undefined && !done.has(current) && !onWalk.has(current)) {
        walk.push(current);
        onWalk.add(current);
        current = next(current);
      }
      if (current !== undefined && onWalk.has(current)) {
        const cycle = canonicalCycle(walk.slice(walk.indexOf(current)));
        cycles.set(cycle.join(","), cycle);
      }
      for (const id of walk) done.add(id);
    }
  };
  // Every mode combination of the involved collections, enumerated like an odometer.
  const digits = collections.map(() => 0);
  for (;;) {
    collections.forEach((collection, i) => {
      const mode = collection.modes[digits[i]!];
      if (mode) selection.set(collection.id, mode.id);
      else selection.delete(collection.id);
    });
    findCycles();
    let position = collections.length - 1;
    while (position >= 0 && digits[position]! + 1 >= collections[position]!.modes.length) {
      digits[position] = 0;
      position -= 1;
    }
    if (position < 0) break;
    digits[position]! += 1;
  }
  return [...cycles.values()];
}

/**
 * Finds alias cycles and aliases to missing variables. Only cycles that one mode selection can
 * realize count. `broken` holds every variable that must not be emitted: those in a cycle, those
 * aliasing a missing target, and (transitively) those aliasing a broken variable. The analysis
 * walks ids in sorted order, so every peer reports the same issues for the same content.
 * `alreadyBroken` seeds the broken set (the members of cycles `normalizeTokenSet` broke), so
 * the variables aliasing them are reported and left out too.
 */
export function analyzeAliases(
  index: ReadonlyMap<VarId, VariableEntry>,
  alreadyBroken: Iterable<VarId> = [],
): {
  broken: Set<VarId>;
  issues: TokenIssue[];
} {
  const broken = new Set<VarId>(alreadyBroken);
  const issues: TokenIssue[] = [];
  const ids = [...index.keys()].sort();
  const edges = new Map<VarId, Map<VarId, Set<ModeId>>>();
  for (const id of ids) edges.set(id, aliasEdges(index.get(id)!));

  const live = new Map<VarId, VarId[]>();
  for (const id of ids) {
    live.set(id, [...edges.get(id)!.keys()].filter((target) => index.has(target)).sort());
  }
  for (const members of components(ids, live)) {
    const only = members[0]!;
    if (members.length === 1 && !live.get(only)!.includes(only)) continue;
    for (const cycle of realizableCycles(index, members)) {
      issues.push({ code: "alias_cycle", variables: cycle });
      for (const member of cycle) broken.add(member);
    }
  }

  for (const id of ids) {
    for (const target of [...edges.get(id)!.keys()].sort()) {
      if (!index.has(target)) {
        issues.push({ code: "missing_alias_target", variable: id, target });
        broken.add(id);
      }
    }
  }

  const cause = new Set(broken);
  const aliasesOf = new Map<VarId, VarId[]>();
  for (const id of ids) {
    for (const target of edges.get(id)!.keys()) {
      aliasesOf.set(target, [...(aliasesOf.get(target) ?? []), id]);
    }
  }
  const pending = [...broken];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const alias of aliasesOf.get(id) ?? []) {
      if (broken.has(alias)) continue;
      broken.add(alias);
      pending.push(alias);
    }
  }
  for (const id of ids) {
    if (broken.has(id) && !cause.has(id))
      issues.push({ code: "broken_alias_dependency", variable: id });
  }
  return { broken, issues };
}

/**
 * True when making `id` alias `target` in `modeId` would close a cycle that some mode selection
 * can realize (including a self alias).
 */
export function createsAliasCycle(
  index: ReadonlyMap<VarId, VariableEntry>,
  id: VarId,
  modeId: ModeId,
  target: VarId,
): boolean {
  if (id === target) return true;
  const entry = index.get(id);
  if (!entry) return false;
  const candidate = new Map(index);
  candidate.set(id, {
    collection: entry.collection,
    variable: {
      ...entry.variable,
      values: { ...entry.variable.values, [modeId]: { alias: target } },
    },
  });
  return analyzeAliases(candidate).issues.some(
    (issue) => issue.code === "alias_cycle" && issue.variables.includes(id),
  );
}

/**
 * Unit of every number variable in the generated CSS. A variable is `px` when its own unit is
 * (see `numberUnit`) or when any of its alias targets is: a CSS value cannot drop a unit, so `px`
 * propagates along alias chains, and every value of a variable (literal or alias) carries the same unit.
 */
export function effectiveUnits(
  index: ReadonlyMap<VarId, VariableEntry>,
  overrides?: UnitOverrides,
): Map<VarId, CssUnit> {
  const units = new Map<VarId, CssUnit>();
  const targets = new Map<VarId, VarId[]>();
  for (const [id, entry] of index) {
    if (entry.variable.type !== "number") continue;
    units.set(id, numberUnit(entry.variable, overrides));
    targets.set(id, [...aliasEdges(entry).keys()]);
  }
  // `px` only ever spreads from a target to its aliases: a worklist reaches the fixed point in linear time.
  const aliasesOf = new Map<VarId, VarId[]>();
  for (const [id, list] of targets) {
    for (const target of list) aliasesOf.set(target, [...(aliasesOf.get(target) ?? []), id]);
  }
  const pending = [...units].flatMap(([id, unit]) => (unit === "px" ? [id] : []));
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const alias of aliasesOf.get(id) ?? []) {
      if (units.get(alias) !== "") continue;
      units.set(alias, "px");
      pending.push(alias);
    }
  }
  return units;
}

/** Mode forced per collection; collections not listed use their default mode. */
export type ModeSelection = Partial<Record<CollectionId, ModeId>>;

/**
 * Resolves the literal value of a variable in the selected modes, following aliases (each alias
 * target uses the mode selected for its own collection). Undefined for cycles and missing values.
 * Iterative; pass the same `cache` for the calls sharing one mode selection to resolve every
 * variable of a long chain in linear time overall.
 */
export function resolveValue(
  index: ReadonlyMap<VarId, VariableEntry>,
  id: VarId,
  modes: ModeSelection = {},
  cache?: Map<VarId, VariableValue | undefined>,
): VariableValue | undefined {
  const path: VarId[] = [];
  const seen = new Set<VarId>();
  let result: VariableValue | undefined;
  let current = id;
  for (;;) {
    if (cache?.has(current)) {
      result = cache.get(current);
      break;
    }
    if (seen.has(current)) break;
    seen.add(current);
    path.push(current);
    const entry = index.get(current);
    if (!entry) break;
    const { collection, variable } = entry;
    const forced = modes[collection.id];
    const modeId =
      forced !== undefined && collection.modes.some((mode) => mode.id === forced)
        ? forced
        : collection.defaultModeId;
    const value = effectiveValue(collection, variable, modeId);
    if (value === undefined) break;
    if (!isAlias(value)) {
      result = value;
      break;
    }
    current = value.alias;
  }
  if (cache) for (const member of path) cache.set(member, result);
  return result;
}
