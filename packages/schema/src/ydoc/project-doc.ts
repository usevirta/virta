import * as Y from "yjs";
import { Board } from "../doc/board";
import { Component, LibraryPrefix } from "../doc/library";
import { Node } from "../doc/nodes";
import { Page } from "../doc/page";
import { ProjectDoc, ProjectSettings } from "../doc/project";
import { migrateDoc } from "../migrations/run";
import { keysBetween, zOf, zTag } from "../ops/z-order";
import { ObjectAccessor, RecordAccessor, toY, transact, type DocOrigin } from "./accessors";
import { writeComponent } from "./component-ops";
import { pageFromStored, pageToStored } from "./page-meta";
import {
  BoardsYShape,
  ImportsYShape,
  LibraryContentYShape,
  PagesYShape,
  ProjectMetaYShape,
  SnapshotsYShape,
  TokenSetYShape,
} from "./project-shapes";
import type { BoardId, PageId } from "../doc/ids";
import type { LibraryContent } from "../doc/library";
import type { ProjectMeta } from "../doc/project";
import type { TokenSet } from "../doc/tokens";

export * from "./project-shapes";

export type ProjectDocAccessor = {
  readonly doc: Y.Doc;
  readonly meta: ObjectAccessor<ProjectMeta, typeof ProjectMetaYShape>;
  readonly boards: RecordAccessor<ProjectDoc["boards"], typeof BoardsYShape>;
  readonly pages: PagesAccessor;
  readonly snapshots: RecordAccessor<ProjectDoc["snapshots"], typeof SnapshotsYShape>;
  readonly tokens: ObjectAccessor<TokenSet, typeof TokenSetYShape>;
  readonly library: ObjectAccessor<LibraryContent, typeof LibraryContentYShape>;
  readonly imports: RecordAccessor<ProjectDoc["imports"], typeof ImportsYShape>;
};

/**
 * The pages of a project. Reads give a page's meta in the `Page` form whatever its stored layout
 * (see `pageFromStored`), and a page written whole stores its meta per field (`pageToStored`).
 */
export class PagesAccessor extends RecordAccessor<ProjectDoc["pages"], typeof PagesYShape> {
  override get(id: PageId): Page | undefined {
    const raw = super.get(id);
    return raw === undefined ? undefined : (pageFromStored(raw) as Page);
  }

  override set(id: PageId, entry: Page, origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.set(id, toY(pageToStored(entry), PagesYShape.of));
    });
  }

  override toJSON(): ProjectDoc["pages"] {
    const pages: Record<string, unknown> = {};
    for (const [id, page] of Object.entries(super.toJSON())) pages[id] = pageFromStored(page);
    return pages as ProjectDoc["pages"];
  }
}

/** Typed accessor over a project document (fresh from `createProjectDoc` or synced from the server). */
export function projectDoc(doc: Y.Doc): ProjectDocAccessor {
  return {
    doc,
    meta: new ObjectAccessor(doc.getMap("meta"), ProjectMetaYShape),
    boards: new RecordAccessor(doc.getMap("boards"), BoardsYShape),
    pages: new PagesAccessor(doc.getMap("pages"), PagesYShape),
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

/** A stacking key above every node of the board, tagged by this peer (see `Node.z`). */
function zOnTop(nodes: Y.Map<unknown>, tag: string): string {
  let top = "";
  for (const node of nodes.values()) if (zOf(node) > top) top = zOf(node);
  return keysBetween(top, null, 1, tag)[0] ?? "V";
}

/**
 * Adds a node (validated) to a board on top of the board's z-order: whatever `z` it carries (a
 * copy of another node) is replaced by a key above every node. A node added again keeps its key.
 */
export function addNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  node: Node,
  origin: DocOrigin,
): Node {
  const parsed = Node.parse(node);
  const board = project.boards.at(boardId);
  const nodes = board?.record("nodes");
  if (!nodes) throw new Error(`Board ${boardId} not found`);
  transact(project.doc, origin, () => {
    // A node added again (same id) keeps its place.
    const kept = zOf(nodes.y.get(parsed.id));
    parsed.z = kept === "" ? zOnTop(nodes.y, zTag(project.doc)) : kept;
    nodes.set(parsed.id, parsed, origin);
  });
  return parsed;
}

/** Adds page metadata (validated); its sources live in the document `page.sourceDocId`. */
export function addPage(project: ProjectDocAccessor, page: Page, origin: DocOrigin): Page {
  const parsed = Page.parse(page);
  project.pages.set(parsed.id, parsed, origin);
  return parsed;
}

/**
 * Adds component metadata (validated) to the project library; its sources live in the document
 * `componentSourceDocId(project document id, component.id)`. Low level: `createComponent` also
 * checks the tag and item names.
 */
export function addComponent(
  project: ProjectDocAccessor,
  component: Component,
  origin: DocOrigin,
): Component {
  const parsed = Component.parse(component);
  writeComponent(project, parsed, origin);
  return parsed;
}
