import { yShape } from "./accessors";

const { value, list, record, object } = yShape;
/** An object whose fields are all plain values, merged field by field. */
const entity = object({});

/*
 * Yjs layout of the project document (02 §2). Objects edited concurrently
 * field by field (nodes, flows, pages, styles, variables) are Y.Maps;
 * collections keyed by id are Y.Maps of entries; ordered lists (zOrder,
 * attachments, snapshot actions, modes, breakpoints) are Y.Arrays; small
 * nested values replaced as a whole (viewport, connector ends, wireframe
 * meta, page meta, timer, imports) are plain values.
 */
export const NodeYShape = entity;
export const BoardYShape = object({
  nodes: record(NodeYShape),
  zOrder: list,
  flows: record(entity),
  startingPoints: record(entity),
  voting: object({ votes: record(record(value)) }),
});
export const PageYShape = object({ attachments: list, datasets: record(value) });
export const SnapshotYShape = object({ actions: list });
export const TokenSetYShape = object({
  collections: record(
    object({ modes: list, variables: record(object({ values: record(value) })) }),
  ),
  textStyles: record(entity),
  effectStyles: record(entity),
  gridStyles: record(entity),
});
export const LibraryContentYShape = object({
  components: record(entity),
  iconSets: record(object({ icons: record(value) })),
});
export const ProjectMetaYShape = object({ settings: object({ breakpoints: list }) });

export const BoardsYShape = record(BoardYShape);
export const PagesYShape = record(PageYShape);
export const SnapshotsYShape = record(SnapshotYShape);
export const ImportsYShape = record(value);
