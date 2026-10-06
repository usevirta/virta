import { z } from "zod";

/** Minimal placeholder: the full LibraryContent schema replaces this file. */
export const LibraryContent = z.looseObject({});
export type LibraryContent = z.infer<typeof LibraryContent>;
