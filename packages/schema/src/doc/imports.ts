import { z } from "zod";
import { AssetId } from "./ids";

/** Stored in `ProjectDoc.imports`, keyed by `ImportId`. */
export const ExternalImport = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("css"), assetId: AssetId }),
  z.object({ kind: z.literal("tailwind"), version: z.string(), css: z.string() }),
  z.object({ kind: z.literal("esm"), assetId: AssetId, registers: z.array(z.string()) }),
  z.object({
    kind: z.literal("git"),
    repo: z.string(),
    ref: z.string(),
    entry: z.string(),
    build: z.enum(["none", "vite"]),
  }),
]);
export type ExternalImport = z.infer<typeof ExternalImport>;
