import { z } from "zod";
import { budgeted, capped, clip, MAX_SOURCE_CHARS } from "../tools/read/common";
import {
  collectionsOf,
  projectTokens,
  stylesOf,
  tokenCss,
  variablesOf,
} from "../tools/read/tokens";
import { defineResource, type ToolRegistry } from "../tools/registry";

/** Most variables the JSON content carries; `tokens.get` pages through all of them. */
export const MAX_RESOURCE_VARIABLES = 2_000;

/**
 * `virta://projects/{id}/tokens`: the token set as JSON (collections, variables with their CSS
 * names, styles) and as the generated CSS frames use (08 · CSS generation).
 */
export function registerTokenResources(registry: ToolRegistry): void {
  registry.registerResource(
    defineResource({
      name: "tokens",
      uri: "virta://projects/{id}/tokens",
      title: "Design tokens",
      description:
        "Token variables, modes and styles as JSON, and the CSS custom properties and style classes generated from them",
      mimeType: "application/json",
      variables: z.strictObject({ id: z.uuid() }),
      read: async (uri, { id }, { session }) => {
        const tokens = projectTokens(await (await session(id)).project());
        const variables = capped(variablesOf(tokens), MAX_RESOURCE_VARIABLES);
        const css = clip(tokenCss(tokens), MAX_SOURCE_CHARS);
        const collections = collectionsOf(tokens);
        return [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: budgeted({
              collections: collections.items,
              variables: variables.items,
              styles: stylesOf(tokens),
              truncated: {
                collections: collections.truncated,
                variables: variables.truncated,
                css: css.truncated,
              },
            }),
          },
          { uri: uri.href, mimeType: "text/css", text: css.text },
        ];
      },
    }),
  );
}
