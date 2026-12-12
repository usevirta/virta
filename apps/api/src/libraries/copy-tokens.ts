import {
  EffectStyle,
  GridStyle,
  TextStyle,
  newId,
  TokenSet,
  type ProjectDocAccessor,
  type VarId,
} from "@virta/schema";
import { ConflictError } from "@virta/schema/errors";
import { cssName } from "@virta/tokens";

/** Keep variable identity on replace so existing project aliases keep their targets. A side-by-side
 * copy gets its own variable ids and custom properties, so editing it cannot restyle the global. */
export function copyTokens(
  project: ProjectDocAccessor,
  input: TokenSet,
  prefix: string,
  replace: boolean,
  actorKind: "user" | "agent" = "user",
) {
  const parsed = TokenSet.safeParse(input);
  if (!parsed.success) throw new ConflictError("Invalid published token set");
  const tokens = parsed.data;
  const local = project.tokens.toJSON();
  const localVars = Object.values(local.collections).flatMap((c) => Object.values(c.variables));
  const names = new Set(localVars.map(cssName));
  const localIds = new Set(localVars.map((variable) => variable.id));
  if (!replace) {
    for (const collection of Object.values(tokens.collections)) {
      for (const variable of Object.values(collection.variables)) names.add(cssName(variable));
    }
  }
  const ids = new Map<VarId, VarId>();
  const css = new Map<string, string>();
  for (const collection of Object.values(tokens.collections)) {
    for (const variable of Object.values(collection.variables)) {
      const old = cssName(variable);
      if (css.has(old)) throw new ConflictError("Two published variables use the same CSS name");
      const base = replace && !names.has(old) ? old : `--${prefix}-${old.slice(2)}`;
      let next = base;
      for (let suffix = 2; names.has(next); suffix++) next = `${base}-${suffix}`;
      names.add(next);
      ids.set(variable.id, replace && !localIds.has(variable.id) ? variable.id : newId<"VarId">());
      css.set(old, next);
      variable.cssName = next;
    }
  }
  for (const collection of Object.values(tokens.collections)) {
    collection.id = newId<"CollectionId">();
    const variables = Object.values(collection.variables);
    collection.variables = {};
    for (const variable of variables) {
      variable.id = ids.get(variable.id)!;
      for (const value of Object.values(variable.values)) {
        if (typeof value === "object") value.alias = ids.get(value.alias) ?? value.alias;
      }
      collection.variables[variable.id] = variable;
    }
    project.tokens.record("collections")!.set(collection.id, collection, actorKind);
  }
  function remapBindings(style: TextStyle | GridStyle | EffectStyle): unknown {
    return JSON.parse(JSON.stringify(style), (key: string, value: unknown): unknown =>
      key === "var" && typeof value === "string" ? (ids.get(value as VarId) ?? value) : value,
    );
  }
  for (const style of Object.values(tokens.textStyles)) {
    const copy = TextStyle.parse(remapBindings(style));
    copy.id = newId<"StyleId">();
    project.tokens.record("textStyles")!.set(copy.id, copy, actorKind);
  }
  for (const style of Object.values(tokens.effectStyles)) {
    const copy = EffectStyle.parse(remapBindings(style));
    copy.id = newId<"StyleId">();
    project.tokens.record("effectStyles")!.set(copy.id, copy, actorKind);
  }
  for (const style of Object.values(tokens.gridStyles)) {
    const copy = GridStyle.parse(remapBindings(style));
    copy.id = newId<"StyleId">();
    project.tokens.record("gridStyles")!.set(copy.id, copy, actorKind);
  }
  return {
    ids,
    names: css,
    rewriteCss: (text: string) =>
      text.replace(/--[a-zA-Z0-9_-]+/g, (name) => css.get(name) ?? name),
  };
}
