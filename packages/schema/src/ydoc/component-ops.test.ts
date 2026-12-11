import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentSourceDocId, uuidV5 } from "../doc/component-source";
import { ids, pageFixture, projectFixture } from "../doc/fixtures";
import { ComponentId, DocId, newId, PageId, SnapshotId } from "../doc/ids";
import { Page } from "../doc/page";
import {
  addComponentItem,
  countComponentInstances,
  createComponent,
  deleteComponent,
  moveComponentItem,
  readComponent,
  readComponents,
  removeComponentItem,
  renameComponent,
  setComponentEncapsulation,
  addComponentPreviewSnapshot,
  moveComponentPreviewSnapshot,
  removeComponentPreviewSnapshot,
  renderableComponents,
  countAllProjectInstances,
  countProjectInstances,
  IncompleteInstanceCountError,
  INSTANCE_COUNT_CONCURRENCY,
  type InstanceCheck,
  type SourceReader,
  updateComponentItem,
  updateComponentMeta,
  validateComponentTag,
  type NewComponent,
} from "./component-ops";
import {
  addPage,
  createProjectDoc,
  projectDoc,
  projectDocToJSON,
  type ProjectDocAccessor,
} from "./project-doc";

/** The project root document the component sources derive from. */
const PROJECT_DOC = DocId.parse("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
const PAGE_SOURCE = DocId.parse("1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e");
const CARD = ComponentId.parse("card00000001");
const CARD_SOURCE = componentSourceDocId(PROJECT_DOC, CARD);

/**
 * Adds a page whose source holds `texts.page`, and returns a reader serving it and the card
 * component's template from storage (nothing is open), recording what it read. Any other source
 * reads as empty, or as unreadable with `strict`.
 */
function readerWith(
  project: ProjectDocAccessor,
  texts: { page: string; card?: string },
  loaded: string[] = [],
  strict = false,
): SourceReader {
  addPage(project, { ...Page.parse(pageFixture), sourceDocId: PAGE_SOURCE }, "user");
  return ({ docId }) => {
    loaded.push(docId);
    if (docId === PAGE_SOURCE) return Promise.resolve(texts.page);
    if (docId === CARD_SOURCE) return Promise.resolve(texts.card ?? "");
    return Promise.resolve(strict ? null : "");
  };
}

const check = (readSource: SourceReader, confirmed?: boolean): InstanceCheck => ({
  projectDocId: PROJECT_DOC,
  readSource,
  ...(confirmed === undefined ? {} : { confirmed }),
});

function newProject(prefix = "v"): ProjectDocAccessor {
  return projectDoc(
    createProjectDoc({ settings: projectFixture.meta.settings, libraryPrefix: prefix }, "system"),
  );
}

const button: Omit<NewComponent, "id"> = {
  tag: "v-button",
  name: "Button",
  props: [{ name: "variant", type: "enum", options: ["primary", "ghost"] }],
  slots: [{ name: "label", default: "Click" }],
  variants: [{ name: "size", values: ["sm", "md", "lg"] }],
};

/** The input with an id: its own, or a new one. */
const withId = (input: Omit<NewComponent, "id"> & { id?: ComponentId }): NewComponent => ({
  ...input,
  id: input.id ?? newId<"ComponentId">(),
});

function create(
  project: ProjectDocAccessor,
  input: Omit<NewComponent, "id"> & { id?: ComponentId } = button,
): ComponentId {
  const result = createComponent(project, withId(input), {}, "user");
  if (!result.ok) throw new Error(`create failed: ${result.error}`);
  return result.component.id;
}

const names = (
  project: ProjectDocAccessor,
  id: ComponentId,
  kind: "props" | "slots" | "variants",
) => (readComponent(project, id)?.[kind] ?? []).map((item) => item.name);

/** Two peers that start from the same state, as they do once connected. */
function peers(project: ProjectDocAccessor): [ProjectDocAccessor, ProjectDocAccessor] {
  const pair = [new Y.Doc(), new Y.Doc()].map((doc) => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(project.doc));
    return projectDoc(doc);
  });
  return pair as [ProjectDocAccessor, ProjectDocAccessor];
}

function sync(a: ProjectDocAccessor, b: ProjectDocAccessor) {
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)));
}

describe("component tags", () => {
  it("accepts kebab-case custom element names with the library prefix", () => {
    expect(validateComponentTag("v-button", "v", [])).toBeNull();
    expect(validateComponentTag("acme-card-2", "acme", [])).toBeNull();
    expect(validateComponentTag("acme-date-picker", "acme", ["acme-card"])).toBeNull();
  });

  it("rejects names that are not kebab-case custom element names", () => {
    for (const tag of ["button", "V-Button", "v_button", "v-", "-v-button", "v--button", "1v-a"]) {
      expect(validateComponentTag(tag, "v", [])).toBe("invalid");
    }
    expect(validateComponentTag("font-face", "font", [])).toBe("invalid");
    expect(validateComponentTag("annotation-xml", "annotation", [])).toBe("invalid");
  });

  it("reserves the virta- prefix", () => {
    expect(validateComponentTag("virta-icon", "v", [])).toBe("reserved");
    expect(validateComponentTag("virta-icon", "virta", [])).toBe("reserved");
  });

  it("requires the prefix of the library", () => {
    expect(validateComponentTag("acme-card", "v", [])).toBe("prefix");
    expect(validateComponentTag("vv-card", "v", [])).toBe("prefix");
    expect(validateComponentTag("v-card", "", [])).toBe("prefix");
  });

  it("requires a tag unused across the libraries the project sees", () => {
    const project = newProject();
    create(project);
    expect(createComponent(project, withId(button), {}, "user")).toEqual({
      ok: false,
      error: "taken",
    });
    const card = withId({ ...button, tag: "v-card", name: "Card" });
    expect(createComponent(project, card, { otherTags: ["v-card"] }, "user")).toEqual({
      ok: false,
      error: "taken",
    });
    expect(createComponent(project, card, { otherTags: ["acme-card"] }, "user").ok).toBe(true);
  });
});

describe("component ops", () => {
  it("creates a component with keyed items read back in order", () => {
    const project = newProject();
    const id = create(project);
    const stored = project.library.record("components")?.y.get(id) as Y.Map<unknown>;
    for (const key of ["propItems", "slotItems", "variantItems", "previewSnapshots"]) {
      expect(stored.get(key)).toBeInstanceOf(Y.Map);
    }
    expect(stored.has("props")).toBe(false);
    const component = readComponent(project, id);
    expect(component).toMatchObject({
      tag: "v-button",
      name: "Button",
      encapsulation: "light",
      props: [{ name: "variant", type: "enum", options: ["primary", "ghost"] }],
      slots: [{ name: "label", default: "Click" }],
      variants: [{ name: "size", values: ["sm", "md", "lg"] }],
    });
    expect(component?.props[0]?.id).toEqual(expect.any(String));
    expect(projectDocToJSON(project.doc).library.components[id]).toEqual(component);
  });

  it("refuses invalid content and duplicate item names on create", () => {
    const project = newProject();
    const bad = (input: Partial<NewComponent>) =>
      createComponent(project, withId({ ...button, ...input }), {}, "user");
    expect(bad({ name: " " })).toEqual({ ok: false, error: "invalid_content" });
    expect(bad({ props: [{ name: "class", type: "string" }] })).toEqual({
      ok: false,
      error: "invalid_content",
    });
    expect(bad({ variants: [{ name: "variant", values: ["a"] }] })).toEqual({
      ok: false,
      error: "name_taken",
    });
    expect(bad({ slots: [{ name: "a" }, { name: "a" }] })).toEqual({
      ok: false,
      error: "name_taken",
    });
    expect(bad({ slots: [{ name: 'x" onclick="alert(1)' }] })).toEqual({
      ok: false,
      error: "invalid_content",
    });
    expect(readComponents(project)).toEqual([]);
  });

  it("renames the tag, asking for confirmation while instances exist", async () => {
    const project = newProject();
    const id = create(project);
    create(project, { ...button, tag: "v-card", name: "Card" });
    const none: SourceReader = () => Promise.resolve("");
    const used = readerWith(project, { page: "<v-button></v-button>" });
    expect(await renameComponent(project, id, "v-card", check(none), "user")).toEqual({
      ok: false,
      error: "taken",
    });
    expect(await renameComponent(project, id, "x-cta", check(none), "user")).toEqual({
      ok: false,
      error: "prefix",
    });
    expect(await renameComponent(project, id, "v-cta", check(used), "user")).toEqual({
      ok: false,
      error: "in_use",
      instances: 1,
    });
    expect(readComponent(project, id)?.tag).toBe("v-button");
    expect((await renameComponent(project, id, "v-cta", check(used, true), "user")).ok).toBe(true);
    expect(readComponent(project, id)?.tag).toBe("v-cta");
    // Its own tag is not taken by itself.
    expect((await renameComponent(project, id, "v-cta", check(none), "user")).ok).toBe(true);
  });

  it("checks the tag and the component again after counting, before renaming", async () => {
    const project = newProject();
    const id = create(project);
    // A peer takes the tag while the sources are read.
    const racing: SourceReader = () => {
      if (readComponents(project).every((component) => component.tag !== "v-cta")) {
        create(project, { ...button, tag: "v-cta", name: "CTA" });
      }
      return Promise.resolve("");
    };
    readerWith(project, { page: "" });
    expect(await renameComponent(project, id, "v-cta", check(racing), "user")).toEqual({
      ok: false,
      error: "taken",
    });
    expect(readComponent(project, id)?.tag).toBe("v-button");
    // A peer deletes the component and creates another one with its id meanwhile.
    const replacing: SourceReader = () => {
      const components = project.library.record("components");
      if (readComponent(project, id)?.name === "Button") {
        components?.delete(id, "user");
        create(project, { ...button, id, tag: "v-other", name: "Other" });
      }
      return Promise.resolve("");
    };
    expect(await renameComponent(project, id, "v-new", check(replacing), "user")).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(readComponent(project, id)?.tag).toBe("v-other");
  });

  it("updates metadata, encapsulation and preview snapshots", () => {
    const project = newProject();
    const id = create(project);
    expect(
      updateComponentMeta(
        project,
        id,
        { name: "Primary button", description: "Main action", category: "Actions" },
        "user",
      ).ok,
    ).toBe(true);
    expect(readComponent(project, id)).toMatchObject({
      name: "Primary button",
      description: "Main action",
      category: "Actions",
    });
    updateComponentMeta(project, id, { description: null }, "user");
    expect(readComponent(project, id)?.description).toBeUndefined();
    expect(updateComponentMeta(project, id, { name: "" }, "user")).toEqual({
      ok: false,
      error: "invalid_content",
    });

    setComponentEncapsulation(project, id, "shadow", "user");
    expect(readComponent(project, id)?.encapsulation).toBe("shadow");
    const [first, second] = [SnapshotId.parse(ids.snapshot), SnapshotId.parse("snap00000002")];
    addComponentPreviewSnapshot(project, id, first, "user");
    addComponentPreviewSnapshot(project, id, first, "user");
    addComponentPreviewSnapshot(project, id, second, "user", first);
    expect(readComponent(project, id)?.previewSnapshotIds).toEqual([second, first]);
    moveComponentPreviewSnapshot(project, id, second, null, "user");
    expect(readComponent(project, id)?.previewSnapshotIds).toEqual([first, second]);
    removeComponentPreviewSnapshot(project, id, first, "user");
    expect(readComponent(project, id)?.previewSnapshotIds).toEqual([second]);
    expect(addComponentPreviewSnapshot(project, id, "bad" as SnapshotId, "user")).toEqual({
      ok: false,
      error: "invalid_content",
    });
  });

  it("adds, edits, moves and removes props, slots and variant axes", () => {
    const project = newProject();
    const id = create(project);
    const added = addComponentItem(
      project,
      id,
      "props",
      { name: "disabled", type: "boolean" },
      "user",
    );
    if (!added.ok) throw new Error(added.error);
    const first = addComponentItem(
      project,
      id,
      "props",
      { name: "href", type: "string" },
      "user",
      readComponent(project, id)?.props[0]?.id ?? null,
    );
    if (!first.ok) throw new Error(first.error);
    expect(names(project, id, "props")).toEqual(["href", "variant", "disabled"]);

    expect(
      updateComponentItem(project, id, "props", added.itemId, { default: true }, "user").ok,
    ).toBe(true);
    expect(readComponent(project, id)?.props[2]).toEqual({
      id: added.itemId,
      name: "disabled",
      type: "boolean",
      default: true,
    });
    updateComponentItem(project, id, "props", added.itemId, { default: undefined }, "user");
    expect(readComponent(project, id)?.props[2]?.default).toBeUndefined();

    moveComponentItem(project, id, "props", first.itemId, null, "user");
    expect(names(project, id, "props")).toEqual(["variant", "disabled", "href"]);
    moveComponentItem(project, id, "props", first.itemId, added.itemId, "user");
    expect(names(project, id, "props")).toEqual(["variant", "href", "disabled"]);

    removeComponentItem(project, id, "props", added.itemId, "user");
    expect(names(project, id, "props")).toEqual(["variant", "href"]);

    const slot = addComponentItem(project, id, "slots", { name: "icon" }, "user");
    const axis = addComponentItem(project, id, "variants", { name: "tone", values: ["a"] }, "user");
    expect(slot.ok && axis.ok).toBe(true);
    expect(names(project, id, "slots")).toEqual(["label", "icon"]);
    expect(names(project, id, "variants")).toEqual(["size", "tone"]);

    // Slot names follow the attribute name rules: they are written into markup.
    for (const name of ['x" onclick="alert(1)', "two words", "<b>", "Icon"]) {
      expect(addComponentItem(project, id, "slots", { name }, "user")).toEqual({
        ok: false,
        error: "invalid_content",
      });
    }
    if (!slot.ok) throw new Error(slot.error);
    expect(updateComponentItem(project, id, "slots", slot.itemId, { name: 'a"b' }, "user")).toEqual(
      { ok: false, error: "invalid_content" },
    );
    expect(addComponentItem(project, id, "slots", { name: "" }, "user").ok).toBe(true);

    // A name stored before the rule (written by an older peer) stays editable as it is.
    const stored = project.library.record("components")?.at(id)?.y.get("slotItems");
    if (!(stored instanceof Y.Map)) throw new Error("no keyed slots");
    const legacy: unknown = stored.get(slot.itemId);
    if (!(legacy instanceof Y.Map)) throw new Error("no stored slot");
    legacy.set("name", "Main Content");
    expect(
      updateComponentItem(project, id, "slots", slot.itemId, { default: "Hello" }, "user"),
    ).toEqual({ ok: true });
    expect(readComponent(project, id)?.slots.find((item) => item.id === slot.itemId)).toEqual({
      id: slot.itemId,
      name: "Main Content",
      default: "Hello",
    });
    expect(
      updateComponentItem(project, id, "slots", slot.itemId, { name: "Other Name" }, "user"),
    ).toEqual({ ok: false, error: "invalid_content" });
    expect(
      updateComponentItem(project, id, "slots", slot.itemId, { name: "main" }, "user").ok,
    ).toBe(true);
  });

  it("keeps prop and variant names unique and valid", () => {
    const project = newProject();
    const id = create(project);
    expect(
      addComponentItem(project, id, "variants", { name: "variant", values: ["x"] }, "user"),
    ).toEqual({ ok: false, error: "name_taken" });
    expect(
      addComponentItem(project, id, "props", { name: "size", type: "string" }, "user"),
    ).toEqual({
      ok: false,
      error: "name_taken",
    });
    // A slot may share a prop's name: slots are not attributes.
    expect(addComponentItem(project, id, "slots", { name: "variant" }, "user").ok).toBe(true);
    expect(
      addComponentItem(project, id, "props", { name: "onclick", type: "string" }, "user"),
    ).toEqual({ ok: false, error: "invalid_content" });
    const axis = readComponent(project, id)?.variants?.[0]?.id ?? "";
    expect(updateComponentItem(project, id, "variants", axis, { values: [] }, "user")).toEqual({
      ok: false,
      error: "invalid_content",
    });
    expect(updateComponentItem(project, id, "variants", axis, { name: "variant" }, "user")).toEqual(
      {
        ok: false,
        error: "name_taken",
      },
    );
    expect(updateComponentItem(project, id, "variants", "missing", { name: "x" }, "user")).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("counts instances in html, nested and inside templates", () => {
    expect(
      countComponentInstances("v-button", [
        '<main><v-button data-vid="a1b2c3d4"><span slot="label">Buy</span></v-button></main>',
        "<section><v-button></v-button><v-button-group></v-button-group></section>",
        "<template><v-button></v-button></template><p>v-button</p>",
      ]),
    ).toBe(3);
  });

  it("reports the instances of a component in use before deleting it", async () => {
    const project = newProject();
    const id = create(project);
    // The only page instance is in a source no client has open: the reader loads it.
    const loaded: string[] = [];
    const readSource = readerWith(
      project,
      { page: '<main><v-button data-vid="a1b2c3d4"></v-button></main>', card: "<div></div>" },
      loaded,
    );
    // A slot default of another component counts too.
    create(project, {
      ...button,
      id: CARD,
      tag: "v-card",
      name: "Card",
      props: [],
      variants: [],
      slots: [{ name: "action", default: "<v-button></v-button>" }],
    });
    expect(await countProjectInstances(project, PROJECT_DOC, id, readSource)).toBe(2);
    expect(loaded.sort()).toEqual([CARD_SOURCE, PAGE_SOURCE].sort());
    expect(await deleteComponent(project, id, check(readSource), "user")).toEqual({
      ok: false,
      error: "in_use",
      instances: 2,
    });
    expect(readComponent(project, id)).not.toBeNull();
    expect((await deleteComponent(project, id, check(readSource, true), "user")).ok).toBe(true);
    expect(readComponent(project, id)).toBeNull();
    expect(await deleteComponent(project, id, check(readSource), "user")).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("counts every component's instances in one pass over each source", async () => {
    const project = newProject();
    const id = create(project);
    const loaded: string[] = [];
    // The card's own template holds a button and a card: the card's own does not count for it.
    const readSource = readerWith(
      project,
      {
        page: "<main><v-button></v-button><v-card><v-button></v-button></v-card></main>",
        card: "<div><v-button></v-button><v-card></v-card></div>",
      },
      loaded,
    );
    create(project, {
      ...button,
      id: CARD,
      tag: "v-card",
      name: "Card",
      props: [],
      variants: [],
      slots: [{ name: "action", default: "<v-button></v-button><v-card></v-card>" }],
    });
    const counts = await countAllProjectInstances(project, PROJECT_DOC, readSource);
    expect(counts).toEqual({ [id]: 4, [CARD]: 1 });
    // Each source read once, and the same as the count for one component.
    expect(loaded.sort()).toEqual(
      [PAGE_SOURCE, CARD_SOURCE, componentSourceDocId(PROJECT_DOC, id)].sort(),
    );
    for (const component of [id, CARD]) {
      expect(await countProjectInstances(project, PROJECT_DOC, component, readSource)).toBe(
        counts[component],
      );
    }
    const unreadable: SourceReader = () => Promise.resolve(null);
    await expect(countAllProjectInstances(project, PROJECT_DOC, unreadable)).rejects.toThrow(
      IncompleteInstanceCountError,
    );
  });

  it("refuses to delete when a source cannot be read", async () => {
    const project = newProject();
    const id = create(project);
    readerWith(project, { page: "" });
    const unreadable: SourceReader = () => Promise.resolve(null);
    await expect(deleteComponent(project, id, check(unreadable), "user")).rejects.toThrow(
      IncompleteInstanceCountError,
    );
    expect(readComponent(project, id)).not.toBeNull();
  });

  it("fails the count when a source cannot be established", async () => {
    const project = newProject();
    const id = create(project);
    // A component whose source the reader cannot find (no row for it).
    create(project, { ...button, tag: "v-card", name: "Card" });
    const strict = readerWith(project, { page: "" }, [], true);
    await expect(countProjectInstances(project, PROJECT_DOC, id, strict)).rejects.toThrow(
      IncompleteInstanceCountError,
    );
    // A page without a usable source id.
    const other = newProject();
    const target = create(other);
    const reader = readerWith(other, { page: "" });
    const page = PageId.parse("page00000002");
    addPage(other, { ...Page.parse(pageFixture), id: page, sourceDocId: PAGE_SOURCE }, "user");
    other.pages.at(page)?.y.set("sourceDocId", "");
    await expect(countProjectInstances(other, PROJECT_DOC, target, reader)).rejects.toThrow(
      IncompleteInstanceCountError,
    );
  });

  it("reads each source once and only a few at a time", async () => {
    const project = newProject();
    const id = create(project);
    for (let index = 0; index < 20; index++) {
      create(project, { ...button, tag: `v-card${index}`, name: `Card ${index}` });
    }
    addPage(project, { ...Page.parse(pageFixture), sourceDocId: PAGE_SOURCE }, "user");
    const second = PageId.parse("page00000002");
    // Two pages naming one source document (written badly by a peer): it is read once.
    addPage(project, { ...Page.parse(pageFixture), id: second, sourceDocId: PAGE_SOURCE }, "user");
    const loaded: string[] = [];
    let reading = 0;
    let most = 0;
    const reader: SourceReader = async ({ docId }) => {
      loaded.push(docId);
      reading++;
      most = Math.max(most, reading);
      await new Promise((resolve) => setTimeout(resolve, 1));
      reading--;
      return docId === PAGE_SOURCE ? "<v-button></v-button>" : "";
    };
    expect(await countProjectInstances(project, PROJECT_DOC, id, reader)).toBe(1);
    expect(loaded).toHaveLength(21);
    expect(new Set(loaded).size).toBe(21);
    expect(most).toBe(INSTANCE_COUNT_CONCURRENCY);
  });
});

describe("component sources", () => {
  it("derives name-based UUIDs (version 5)", () => {
    expect(uuidV5("python.org", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe(
      "886313e1-3b8a-5372-9b90-0c9aee199e5d",
    );
    expect(uuidV5("caf\u00e9 \u20ac \u{1f600}", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe(
      "007e8703-3b86-59bf-8f25-b2c38fde644e",
    );
    expect(componentSourceDocId(PROJECT_DOC, CARD)).toBe(CARD_SOURCE);
    expect(componentSourceDocId(PROJECT_DOC.toUpperCase(), CARD)).toBe(CARD_SOURCE);
    expect(componentSourceDocId(PAGE_SOURCE, CARD)).not.toBe(CARD_SOURCE);
    expect(componentSourceDocId(PROJECT_DOC, ComponentId.parse("card00000002"))).not.toBe(
      CARD_SOURCE,
    );
    expect(CARD_SOURCE[14]).toBe("5");
  });

  it("ignores a source a peer writes on a master: it stays the one derived from its id", async () => {
    const project = newProject();
    const id = create(project);
    create(project, { ...button, id: CARD, tag: "v-card", name: "Card" });
    const map = project.library.record("components")?.y.get(CARD) as Y.Map<unknown>;
    // Pointing the card at the page source (or at any other document) is just an unknown field.
    map.set("sourceDocId", PAGE_SOURCE);
    expect(readComponent(project, CARD)).not.toHaveProperty("sourceDocId");
    const loaded: string[] = [];
    const reader = readerWith(project, { page: "", card: "<v-button></v-button>" }, loaded);
    expect(await countProjectInstances(project, PROJECT_DOC, id, reader)).toBe(1);
    expect(loaded.sort()).toEqual([CARD_SOURCE, PAGE_SOURCE].sort());
  });

  it("gives a component deleted then created again with its id the same source", async () => {
    const project = newProject();
    create(project, { ...button, id: CARD, tag: "v-card", name: "Card" });
    expect(createComponent(project, withId({ ...button, id: CARD }), {}, "user")).toEqual({
      ok: false,
      error: "exists",
    });
    const none: SourceReader = () => Promise.resolve("");
    expect((await deleteComponent(project, CARD, check(none, true), "user")).ok).toBe(true);
    create(project, { ...button, id: CARD, tag: "v-card2", name: "Card again" });
    expect(readComponent(project, CARD)?.tag).toBe("v-card2");
    const id = create(project, { ...button, tag: "v-cta", name: "CTA" });
    const loaded: string[] = [];
    await countProjectInstances(
      project,
      PROJECT_DOC,
      id,
      readerWith(project, { page: "" }, loaded),
    );
    expect(loaded).toContain(CARD_SOURCE);
  });

  it("reads plain object entries like shared ones and counts their tags", async () => {
    const project = newProject();
    const id = create(project);
    const components = project.library.record("components");
    const plain = ComponentId.parse("plain0000001");
    // A peer writes a whole component as a plain value, with the tag of the existing master.
    components?.y.set(plain, {
      id: plain,
      tag: "v-button",
      name: "Impostor",
      props: [],
      slots: [{ name: "x", default: "<v-button></v-button>" }],
      encapsulation: "light",
    });
    expect(
      readComponents(project)
        .map((component) => component.name)
        .sort(),
    ).toEqual(["Button", "Impostor"]);
    expect(renderableComponents(project)).toEqual([]);
    expect(createComponent(project, withId({ ...button, name: "Again" }), {}, "user")).toEqual({
      ok: false,
      error: "taken",
    });
    // Its template and slot defaults count like those of any other component.
    const loaded: string[] = [];
    const reader = readerWith(project, { page: "" }, loaded);
    expect(await countProjectInstances(project, PROJECT_DOC, id, reader)).toBe(1);
    expect(loaded).toContain(componentSourceDocId(PROJECT_DOC, plain));
    // Once its tag is its own, it renders like any other component.
    components?.y.set(plain, { ...(components.get(plain) ?? {}), tag: "v-plain" });
    expect(
      renderableComponents(project)
        .map((component) => component.tag)
        .sort(),
    ).toEqual(["v-button", "v-plain"]);
  });
});

describe("concurrent component edits", () => {
  it("keeps props two peers add at once, in the same order on both", () => {
    const project = newProject();
    const id = create(project);
    const [a, b] = peers(project);
    addComponentItem(a, id, "props", { name: "href", type: "string" }, "user");
    addComponentItem(b, id, "props", { name: "disabled", type: "boolean" }, "user");
    sync(a, b);
    expect(names(a, id, "props")).toEqual(names(b, id, "props"));
    expect(names(a, id, "props").sort()).toEqual(["disabled", "href", "variant"]);
  });

  it("merges edits of different fields of one item and of one component", () => {
    const project = newProject();
    const id = create(project);
    const prop = readComponent(project, id)?.props[0]?.id ?? "";
    const [a, b] = peers(project);
    updateComponentItem(a, id, "props", prop, { default: "ghost" }, "user");
    updateComponentItem(b, id, "props", prop, { options: ["primary", "ghost", "link"] }, "user");
    updateComponentMeta(a, id, { name: "CTA" }, "user");
    updateComponentMeta(b, id, { category: "Actions" }, "user");
    sync(a, b);
    for (const peer of [a, b]) {
      expect(readComponent(peer, id)).toMatchObject({
        name: "CTA",
        category: "Actions",
        props: [{ name: "variant", default: "ghost", options: ["primary", "ghost", "link"] }],
      });
    }
  });

  it("repairs two items added with one name the same way on every peer", () => {
    const project = newProject();
    const id = create(project);
    const [a, b] = peers(project);
    addComponentItem(a, id, "props", { name: "href", type: "string" }, "user");
    addComponentItem(b, id, "variants", { name: "href", values: ["x"] }, "user");
    sync(a, b);
    expect(readComponent(a, id)).toEqual(readComponent(b, id));
    const component = readComponent(a, id);
    // Props are read first, so the prop keeps the name.
    expect(component?.props.map((prop) => prop.name)).toEqual(["variant", "href"]);
    expect(component?.variants?.map((axis) => axis.name)).toEqual(["size"]);
  });

  it("converges when two peers move the same item and when one removes what the other edits", () => {
    const project = newProject();
    const id = create(project);
    addComponentItem(project, id, "slots", { name: "icon" }, "user");
    addComponentItem(project, id, "slots", { name: "badge" }, "user");
    const [a, b] = peers(project);
    const slots = readComponent(a, id)?.slots ?? [];
    const [label, icon, badge] = slots.map((slot) => slot.id ?? "");
    moveComponentItem(a, id, "slots", badge ?? "", label ?? "", "user");
    moveComponentItem(b, id, "slots", badge ?? "", null, "user");
    moveComponentItem(b, id, "slots", label ?? "", null, "user");
    removeComponentItem(a, id, "slots", icon ?? "", "user");
    updateComponentItem(b, id, "slots", icon ?? "", { default: "*" }, "user");
    sync(a, b);
    expect(names(a, id, "slots")).toEqual(names(b, id, "slots"));
    expect(names(a, id, "slots").sort()).toEqual(["badge", "label"]);
  });

  it("merges a typed write of a whole list with a peer's edits of its items", () => {
    const project = newProject();
    const id = create(project);
    addComponentItem(project, id, "slots", { name: "icon" }, "user");
    const [a, b] = peers(project);
    const [label, icon] = readComponent(a, id)?.slots ?? [];
    // A writes the whole list through the typed accessor: one slot added, the others unchanged.
    const entry = a.library.record("components")?.at(id);
    entry?.set("slots", [...(entry.get("slots") ?? []), { name: "badge" }], "user");
    // B edits a slot A kept and moves another.
    updateComponentItem(b, id, "slots", label?.id ?? "", { default: "Buy" }, "user");
    moveComponentItem(b, id, "slots", label?.id ?? "", null, "user");
    sync(a, b);
    expect(readComponent(a, id)).toEqual(readComponent(b, id));
    const slots = readComponent(a, id)?.slots ?? [];
    expect(slots.map((slot) => slot.name).sort()).toEqual(["badge", "icon", "label"]);
    expect(slots.find((slot) => slot.id === label?.id)?.default).toBe("Buy");
    // B's move survives: the typed write kept the order keys of the slots it did not move.
    expect(slots[0]?.id).toBe(icon?.id);
    // The same holds for preview snapshots.
    const first = SnapshotId.parse(ids.snapshot);
    addComponentPreviewSnapshot(a, id, first, "user");
    sync(a, b);
    a.library
      .record("components")
      ?.at(id)
      ?.set("previewSnapshotIds", [first, SnapshotId.parse("snapa0000001")], "user");
    addComponentPreviewSnapshot(b, id, SnapshotId.parse("snapb0000001"), "user", first);
    sync(a, b);
    expect(readComponent(a, id)?.previewSnapshotIds).toEqual(
      readComponent(b, id)?.previewSnapshotIds,
    );
    expect(readComponent(a, id)?.previewSnapshotIds?.sort()).toEqual(
      ["snapa0000001", "snapb0000001", ids.snapshot].sort(),
    );
  });

  it("keeps the preview snapshots two peers add at once, in the same order on both", () => {
    const project = newProject();
    const id = create(project);
    const first = SnapshotId.parse(ids.snapshot);
    addComponentPreviewSnapshot(project, id, first, "user");
    const [a, b] = peers(project);
    addComponentPreviewSnapshot(a, id, SnapshotId.parse("snapa0000001"), "user");
    addComponentPreviewSnapshot(b, id, SnapshotId.parse("snapb0000001"), "user", first);
    removeComponentPreviewSnapshot(a, id, first, "user");
    sync(a, b);
    const read = readComponent(a, id)?.previewSnapshotIds;
    expect(readComponent(b, id)?.previewSnapshotIds).toEqual(read);
    expect(read).toEqual(["snapb0000001", "snapa0000001"]);
  });

  it("lists both components two peers create with one tag, and reports the tag taken", () => {
    const project = newProject();
    const [a, b] = peers(project);
    create(a);
    create(b, { ...button, name: "Other button" });
    sync(a, b);
    expect(readComponents(a)).toEqual(readComponents(b));
    expect(readComponents(a).map((component) => component.tag)).toEqual(["v-button", "v-button"]);
    expect(createComponent(a, withId(button), {}, "user")).toEqual({ ok: false, error: "taken" });
    // Neither renders until one is renamed: a component added with a used tag cannot take over
    // the instances of the existing one.
    expect(renderableComponents(a)).toEqual([]);
    create(a, { ...button, tag: "v-card", name: "Card" });
    expect(renderableComponents(a).map((component) => component.tag)).toEqual(["v-card"]);
  });
});
