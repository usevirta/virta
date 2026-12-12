import { ImportOriginRule } from "@virta/schema";
import { createContext, useContext } from "react";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

/*
 * The workspace's import origin allowlist (M5-15, 14 · Security), kept on the server and managed
 * by the workspace admins: an origin an external import declares reaches the frames' CSP only
 * when listed. The project document alone, which any editor writes, never widens it.
 */

export const ImportOriginsResponse = z.object({ origins: z.array(ImportOriginRule) });

export const importOriginsPath = (workspaceId: string) =>
  `/workspaces/${encodeURIComponent(workspaceId)}/import-origins`;

export function readImportOrigins(
  api: ApiClient,
  workspaceId: string,
): Promise<ImportOriginRule[]> {
  return api
    .json("GET", importOriginsPath(workspaceId), ImportOriginsResponse)
    .then(({ origins }) => origins);
}

export function writeImportOrigins(
  api: ApiClient,
  workspaceId: string,
  origins: readonly ImportOriginRule[],
): Promise<ImportOriginRule[]> {
  return api
    .json("PUT", importOriginsPath(workspaceId), ImportOriginsResponse, { origins })
    .then((response) => response.origins);
}

export type ImportAllowlist = {
  workspaceId: string;
  /** Empty until the server answers (nothing is granted meanwhile). */
  rules: readonly ImportOriginRule[];
};

export const ImportAllowlistContext = createContext<ImportAllowlist | null>(null);

/** The allowlist of the open project's workspace; null outside the editor. */
export function useImportAllowlist(): ImportAllowlist | null {
  return useContext(ImportAllowlistContext);
}

/** The rule of the allowlist for a declared origin; undefined when it is not allowed. */
export function allowedRule(
  rules: readonly ImportOriginRule[],
  origin: string,
): ImportOriginRule | undefined {
  return rules.find((rule) => rule.origin === origin);
}
