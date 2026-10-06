import * as Y from "yjs";
import { Board } from "../doc/board";
import { Component, LibraryPrefix } from "../doc/library";
import { Node } from "../doc/nodes";
import { Page } from "../doc/page";
import { ProjectDoc, ProjectSettings } from "../doc/project";
import { migrateDoc } from "../migrations/run";
import { ObjectAccessor, RecordAccessor, transact, type DocOrigin } from "./accessors";
import {
  BoardsYShape,
  ImportsYShape,
  LibraryContentYShape,
  PagesYShape,
  ProjectMetaYShape,
  SnapshotsYShape,
  TokenSetYShape,
} from "./project-shapes";
import type { BoardId } from "../doc/ids";
import type { LibraryContent } from "../doc/library";
import type { ProjectMeta } from "../doc/project";
import type { TokenSet } from "../doc/tokens";

export * from "./project-shapes";

export type ProjectDocAccessor = {
  readonly doc: Y.Doc;
  readonly meta: ObjectAccessor<ProjectMeta, typeof ProjectMetaYShape>;
  readonly boards: RecordAccessor<ProjectDoc["boards"], typeof BoardsYShape>;
  readonly pages: RecordAccessor<ProjectDoc["pages"], typeof PagesYShape>;
  readonly snapshots: RecordAccessor<ProjectDoc["snapshots"], typeof SnapshotsYShape>;
  readonly tokens: ObjectAccessor<TokenSet, typeof TokenSetYShape>;
  readonly library: ObjectAccessor<LibraryContent, typeof LibraryContentYShape>;
  readonly imports: RecordAccessor<ProjectDoc["imports"], typeof ImportsYShape>;
};

/** Typed accessor over a project document (fresh from `createProjectDoc` or synced from the server). */
export function projectDoc(doc: Y.Doc): ProjectDocAccessor {
  return {
    doc,
    meta: new ObjectAccessor(doc.getMap("meta"), ProjectMetaYShape),
    boards: new RecordAccessor(doc.getMap("boards"), BoardsYShape),
    pages: new RecordAccessor(doc.getMap("pages"), PagesYShape),
    snapshots: new RecordAccessor(doc.getMap("snapshots"), SnapshotsYShape),
    tokens: new ObjectAccessor(doc.getMap("tokens"), TokenSetYShape),
    library: new ObjectAccessor(doc.getMap("library"), LibraryContentYShape),
    imports: new RecordAccessor(doc.getMap("imports"), ImportsYShape),
  };
}

export type ProjectDocInit = {
  settings: ProjectSettings;
  libraryPrefix: string;
};

/**
 * Creates a project document at the current schema version (the initial structure comes from the migrations). Call it once,
 * where the project is created; clients start from an empty `Y.Doc` and sync,
 * otherwise concurrently created nested maps would overwrite each other.
 */
export function createProjectDoc(init: ProjectDocInit, origin: DocOrigin): Y.Doc {
  const settings = ProjectSettings.parse(init.settings);
  const prefix = LibraryPrefix.parse(init.libraryPrefix);
  const doc = new Y.Doc();
  transact(doc, origin, () => {
    migrateDoc(doc);
    const project = projectDoc(doc);
    project.meta.set("settings", settings, origin);
    project.library.set("prefix", prefix, origin);
  });
  return doc;
}

/** Validated JSON of the whole project document; throws a ZodError on invalid content. */
export function projectDocToJSON(doc: Y.Doc): ProjectDoc {
  const project = projectDoc(doc);
  return ProjectDoc.parse({
    meta: project.meta.toJSON(),
    boards: project.boards.toJSON(),
    pages: project.pages.toJSON(),
    snapshots: project.snapshots.toJSON(),
    tokens: project.tokens.toJSON(),
    library: project.library.toJSON(),
    imports: project.imports.toJSON(),
  });
}

/** Adds a board (validated) keyed by its id. */
export function addBoard(project: ProjectDocAccessor, board: Board, origin: DocOrigin): Board {
  const parsed = Board.parse(board);
  project.boards.set(parsed.id, parsed, origin);
  return parsed;
}

/** Adds a node (validated) to a board and puts it on top of the board's z-order. */
export function addNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  node: Node,
  origin: DocOrigin,
): Node {
  const parsed = Node.parse(node);
  const board = project.boards.at(boardId);
  const nodes = board?.record("nodes");
  const zOrder = board?.list("zOrder");
  if (!nodes || !zOrder) throw new Error(`Board ${boardId} not found`);
  transact(project.doc, origin, () => {
    nodes.set(parsed.id, parsed, origin);
    if (zOrder.indexOf(parsed.id) === -1) zOrder.push([parsed.id], origin);
  });
  return parsed;
}

/** Adds page metadata (validated); its sources live in the document `page.sourceDocId`. */
export function addPage(project: ProjectDocAccessor, page: Page, origin: DocOrigin): Page {
  const parsed = Page.parse(page);
  project.pages.set(parsed.id, parsed, origin);
  return parsed;
}

/** Adds component metadata (validated) to the project library; its sources live in `component.sourceDocId`. */
export function addComponent(
  project: ProjectDocAccessor,
  component: Component,
  origin: DocOrigin,
): Component {
  const parsed = Component.parse(component);
  const components = project.library.record("components");
  if (!components) throw new Error("Project library is not initialized");
  components.set(parsed.id, parsed, origin);
  return parsed;
}
