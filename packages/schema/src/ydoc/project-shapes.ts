import { decodeStoredComponent, encodeStoredComponent } from "../doc/library";
import { yShape } from "./accessors";

const { value, text, list, objects, record, object } = yShape;
/** An object whose fields are all plain values, merged field by field. */
const entity = object({});

/*
 * Yjs layout of the project document (02 §2). Objects edited concurrently
 * field by field (nodes, flows, pages, styles, variables) are Y.Maps;
 * collections keyed by id are Y.Maps of entries; ordered lists (attachments,
 * snapshot actions) are Y.Arrays; the stacking order of a board is a
 * fractional key on each node (schema version 4); ordered lists whose items are
 * edited in place (token modes, effects of an effect style, breakpoints) are
 * Y.Arrays of Y.Maps, so a rename or a field edit never replaces the item
 * (schema versions 2 and 3); small nested values replaced as a whole
 * (viewport, connector ends, timer, imports) are
 * plain values; props, slots and variant axes of a component are records of maps ordered by a
 * fractional key (schema version 6), and so are the meta tags of a page (schema version 7). The
 * `text` of sticky, text and shape nodes and the `label` of
 * connectors are Y.Texts, so collaborators typing in the same note merge
 * character by character.
 */
export const WireframeYShape = object({ proposals: list });
export const NodeYShape = object({ text, label: text, wireframe: WireframeYShape });
export const BoardYShape = object({
  nodes: record(NodeYShape),
  flows: record(entity),
  startingPoints: record(entity),
  voting: object({ votes: record(record(value)) }),
});
/** Page meta per field (version 7): `title` a plain value, `metaTags` a map of tag entries. */
export const PageYShape = object({
  attachments: list,
  datasets: record(value),
  metaTags: record(entity),
});
export const SnapshotYShape = object({
  actions: objects(
    object({
      target: yShape.sharedValue,
      from: yShape.sharedValue,
      to: yShape.sharedValue,
      for: yShape.sharedValue,
    }),
  ),
});
export const CollectionYShape = object({
  modes: objects(entity),
  variables: record(object({ values: record(value) })),
});
export const EffectStyleYShape = object({ effects: objects(entity) });
export const TokenSetYShape = object({
  collections: record(CollectionYShape),
  textStyles: record(entity),
  effectStyles: record(EffectStyleYShape),
  gridStyles: record(entity),
});
/**
 * A component's props, slots and variant axes are records of item maps, its preview snapshots a
 * record of order keys (schema version 6); the codec maps them to and from the lists of the typed
 * `Component` (see `encodeStoredComponent`).
 */
export const ComponentYShape = object(
  {
    propItems: record(entity),
    slotItems: record(entity),
    variantItems: record(entity),
    previewSnapshots: record(value),
    legacySync: entity,
  },
  {
    encode: (component, stored) => encodeStoredComponent(component, "", stored),
    decode: decodeStoredComponent,
  },
);
export const LibraryContentYShape = object({
  components: record(ComponentYShape),
  fonts: record(entity),
  iconSets: record(object({ icons: record(value) })),
  pageOrder: record(value),
});
export const ProjectMetaYShape = object({ settings: object({ breakpoints: objects(entity) }) });

export const BoardsYShape = record(BoardYShape);
export const PagesYShape = record(PageYShape);
export const SnapshotsYShape = record(SnapshotYShape);
export const ImportsYShape = record(value);
