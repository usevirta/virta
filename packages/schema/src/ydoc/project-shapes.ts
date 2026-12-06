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
 * (viewport, connector ends, wireframe meta, page meta, timer, imports) are
 * plain values. The `text` of sticky, text and shape nodes and the `label` of
 * connectors are Y.Texts, so collaborators typing in the same note merge
 * character by character.
 */
export const NodeYShape = object({ text, label: text });
export const BoardYShape = object({
  nodes: record(NodeYShape),
  flows: record(entity),
  startingPoints: record(entity),
  voting: object({ votes: record(record(value)) }),
});
export const PageYShape = object({ attachments: list, datasets: record(value) });
export const SnapshotYShape = object({ actions: list });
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
export const LibraryContentYShape = object({
  components: record(entity),
  iconSets: record(object({ icons: record(value) })),
});
export const ProjectMetaYShape = object({ settings: object({ breakpoints: objects(entity) }) });

export const BoardsYShape = record(BoardYShape);
export const PagesYShape = record(PageYShape);
export const SnapshotsYShape = record(SnapshotYShape);
export const ImportsYShape = record(value);
