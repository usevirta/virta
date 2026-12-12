import { newVid } from "../doc/ids";
import { vidsInText } from "../vid/normalize";
import { collectVidElements } from "../vid/parse";
import { transact, type DocOrigin } from "./accessors";
import {
  createComponent,
  readComponent,
  readComponents,
  validateComponentTag,
  type ComponentResult,
  type TagScope,
} from "./component-ops";
import type { ProjectDocAccessor } from "./project-doc";
import type { ComponentId } from "../doc/ids";
import type { Component, ComponentSource } from "../doc/library";
import type { TextEdit } from "../vid/edits";

/*
 * "Create new component" from an instance (07 · Edit from instance): the master is duplicated
 * under a new tag and only the edited instance moves to it. The copy's template, css and js are
 * written into its own source subdocument when the API creates it (POST /projects/:id/components
 * with `source`), with the pending change already applied; the master stays untouched.
 */

/** Suffix of the tags `forkTag` proposes. */
const FORK_SUFFIX = "copy";

/**
 * A free tag for a copy of the component `tag`: `<tag>-copy`, then `<tag>-copy-2`, ... checked
 * like any new tag (prefix, reserved names, tags of the project and `scope`).
 */
export function forkTag(project: ProjectDocAccessor, tag: string, scope: TagScope = {}): string {
  const prefix = project.library.get("prefix");
  const taken = [
    ...readComponents(project).map((component) => component.tag),
    ...(scope.otherTags ?? []),
  ];
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${tag}-${FORK_SUFFIX}` : `${tag}-${FORK_SUFFIX}-${n}`;
    if (validateComponentTag(candidate, typeof prefix === "string" ? prefix : "", taken) === null) {
      return candidate;
    }
  }
}

/** The name of a copy: the master's name plus the words the new tag adds (`checkout`). */
export function forkName(master: Pick<Component, "name" | "tag">, tag: string): string {
  const extra = tag.startsWith(`${master.tag}-`) ? tag.slice(master.tag.length + 1) : FORK_SUFFIX;
  return `${master.name} ${extra.replace(/-/g, " ")}`;
}

export type ForkInput = {
  /** Id of the new component, picked by the client before the API created its source. */
  id: ComponentId;
  tag: string;
  /** Defaults to `forkName`. */
  name?: string;
};

/**
 * Writes a copy of the master `sourceId` in the project library: same props, slots, variant
 * axes, encapsulation, description and category, a new id and tag. The tag is checked like any
 * new tag. The source subdocument of the copy is created by the API beforehand.
 */
export function forkComponent(
  project: ProjectDocAccessor,
  sourceId: ComponentId,
  input: ForkInput,
  scope: TagScope,
  origin: DocOrigin,
): ComponentResult<{ component: Component }> {
  const master = readComponent(project, sourceId);
  if (!master) return { ok: false, error: "not_found" };
  return createComponent(
    project,
    {
      id: input.id,
      tag: input.tag,
      name: input.name ?? forkName(master, input.tag),
      ...(master.description === undefined ? {} : { description: master.description }),
      ...(master.category === undefined ? {} : { category: master.category }),
      props: master.props,
      slots: master.slots,
      variants: master.variants ?? [],
      encapsulation: master.encapsulation,
    },
    scope,
    origin,
  );
}

/**
 * Takes back a copy `forkComponent` wrote, when the instance could not move to it: the library
 * forgets it, so its tag is free again. Only a component nothing uses yet should be removed.
 */
export function unforkComponent(
  project: ProjectDocAccessor,
  id: ComponentId,
  origin: DocOrigin,
): ComponentResult {
  const components = project.library.record("components")?.y;
  if (!components?.has(id)) return { ok: false, error: "not_found" };
  transact(project.doc, origin, () => {
    components.delete(id);
  });
  return { ok: true };
}

/**
 * The sources of a copy of a component with new vids on its template elements. Component css is
 * shared by every frame (`.virta-<vid>` rules written by the visual editor), so a copy that kept
 * the vids of its master would restyle the master's instances with its own rules. Every
 * occurrence of a vid in the template, css and js (attribute, `virta-` class, selector) follows.
 */
export function refreshPartVids(
  source: ComponentSource,
  generateVid: () => string = newVid,
): ComponentSource {
  const taken = new Set(vidsInText(source.template));
  const fresh = [...taken].map((old) => {
    let vid = generateVid();
    while (taken.has(vid)) vid = generateVid();
    taken.add(vid);
    return [old, vid] as const;
  });
  const rename = (text: string) =>
    fresh.reduce((current, [old, vid]) => current.split(old).join(vid), text);
  return { template: rename(source.template), css: rename(source.css), js: rename(source.js) };
}

const END_TAG = /<\/([A-Za-z][A-Za-z0-9-]*)[\t\n\f\r ]*>$/;

/**
 * Edits renaming the element carrying `vid` in page `html` to `tag`, start and end tag: the
 * instance moves to another component, with its attributes and children as they are. Null when
 * no single element carries the vid, or its tags cannot be rewritten safely (no end tag).
 */
export function replaceInstanceTag(html: string, vid: string, tag: string): TextEdit[] | null {
  const matches = collectVidElements(html).filter((element) => element.attribute?.value === vid);
  const [element] = matches;
  if (!element || matches.length > 1 || !element.editable) return null;
  const end = END_TAG.exec(html.slice(element.end, element.elementEnd));
  if (!end || end[1]!.toLowerCase() !== element.tagName) return null;
  const closeName = element.elementEnd - end[0].length + 2;
  return [
    { index: element.start + 1, deleteCount: element.nameEnd - element.start - 1, insert: tag },
    { index: closeName, deleteCount: end[1]!.length, insert: tag },
  ];
}
