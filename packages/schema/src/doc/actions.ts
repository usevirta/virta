import { z } from "zod";

/** Minimal placeholder: the full Action schema replaces this file. */
export const Action = z.looseObject({ t: z.string() });
export type Action = z.infer<typeof Action>;
