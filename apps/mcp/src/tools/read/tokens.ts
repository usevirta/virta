import { CollectionId, type ProjectDocAccessor, type TokenSet } from "@virta/schema";
import { cssName, generateStylesCss, generateTokenCss, readTokenSet } from "@virta/tokens";
import { z } from "zod";
import { contentTarget, contentOwner, cursorOwner } from "../content-target";
import { defineTool, type ToolRegistry } from "../registry";
import {
  capped,
  CursorInput,
  found,
  jsonResult,
  limitInput,
  MAX_COLLECTIONS,
  MAX_MODES,
  MAX_STRUCTURE_ITEMS,
  pageOf,
  paging,
  type Paging,
} from "./common";

/** The project's token set, normalized the way CSS generation reads it. */
export function projectTokens(project: ProjectDocAccessor): TokenSet {
  return readTokenSet(project).tokens;
}

/** Variables and styles as CSS (08 · CSS generation): the stylesheet frames use. */
export function tokenCss(tokens: TokenSet): string {
  return [generateTokenCss(tokens).css, generateStylesCss(tokens).css]
    .filter((part) => part !== "")
    .join("\n");
}

function sortedValues<T extends { id: string; name: string }>(record: Record<string, T>): T[] {
  return Object.values(record).sort(
    (a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1),
  );
}

/**
 * The collections (modes, default mode, variable count) of a token set: at most
 * `MAX_COLLECTIONS`, each with at most `MAX_MODES` modes, flagged when some were left out.
 */
export function collectionsOf(tokens: TokenSet) {
  const collections = capped(sortedValues(tokens.collections), MAX_COLLECTIONS);
  return {
    items: collections.items.map((collection) => {
      const modes = capped(collection.modes, MAX_MODES);
      return {
        id: collection.id,
        name: collection.name,
        modes: modes.items,
        ...(modes.truncated ? { modesTruncated: true } : {}),
        defaultModeId: collection.defaultModeId,
        variableCount: Object.keys(collection.variables).length,
      };
    }),
    truncated: collections.truncated,
  };
}

/** Every variable of a token set with its collection and the CSS custom property it becomes. */
export function variablesOf(tokens: TokenSet, collectionId?: string) {
  return Object.values(tokens.collections)
    .filter((collection) => collectionId === undefined || collection.id === collectionId)
    .flatMap((collection) =>
      Object.values(collection.variables).map((variable) => ({
        id: variable.id,
        collectionId: collection.id,
        name: variable.name,
        type: variable.type,
        cssName: cssName(variable),
        values: variable.values,
        ...(variable.scopes === undefined ? {} : { scopes: variable.scopes }),
        ...(variable.description === undefined ? {} : { description: variable.description }),
      })),
    );
}

/** Text, effect and grid styles, each list capped and flagged. */
export function stylesOf(tokens: TokenSet) {
  const text = capped(sortedValues(tokens.textStyles), MAX_STRUCTURE_ITEMS);
  const effect = capped(sortedValues(tokens.effectStyles), MAX_STRUCTURE_ITEMS);
  const grid = capped(sortedValues(tokens.gridStyles), MAX_STRUCTURE_ITEMS);
  return {
    text: text.items,
    effect: effect.items,
    grid: grid.items,
    truncated: { text: text.truncated, effect: effect.truncated, grid: grid.truncated },
  };
}

/**
 * Variables, modes and styles (12 · Tools, `tokens.get`). Variables are paged (by collection,
 * then id); the collections and the styles come with the first page.
 */
export function tokensPage(
  project: ProjectDocAccessor,
  page: Paging,
  filters: { collectionId?: string | undefined },
) {
  const tokens = projectTokens(project);
  const { collectionId } = filters;
  if (collectionId !== undefined) {
    found(tokens.collections[collectionId as CollectionId], "Collection");
  }
  const variables = variablesOf(tokens, collectionId);
  const selected = pageOf(page, variables, (variable) => `${variable.collectionId}/${variable.id}`);
  const collections = page.after === null ? collectionsOf(tokens) : null;
  return {
    ...(collections === null
      ? {}
      : {
          collections: collections.items,
          collectionsTruncated: collections.truncated,
          styles: stylesOf(tokens),
        }),
    total: variables.length,
    variables: selected.items,
    nextCursor: selected.nextCursor,
  };
}

export function registerTokenTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: "tokens.get",
      title: "Get design tokens",
      description:
        "Token variables (with their CSS custom property, type and value per mode), collections with their modes, and text, effect and grid styles. Use var(--…) with the cssName in pages. Variables are paged: pass nextCursor back as cursor; collections and styles come with the first page.",
      input: z.strictObject({
        ...contentTarget,
        collectionId: CollectionId.describe("Only the variables of this collection").optional(),
        cursor: CursorInput.optional(),
        limit: limitInput(200, 1000),
      }),
      draftTarget: true,
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, libraryId, collectionId, cursor, limit }, { session }) => {
        // The cursor is checked before anything is read.
        const page = paging(
          "tokens",
          [cursorOwner({ projectId, libraryId }), collectionId ?? null],
          { cursor, limit },
        );
        const project = await (await session(contentOwner({ projectId, libraryId }))).project();
        return jsonResult(tokensPage(project, page, { collectionId }));
      },
    }),
  );
}
