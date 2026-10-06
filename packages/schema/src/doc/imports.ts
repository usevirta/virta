import { z } from "zod";
import { ImportId } from "./ids";

/** Minimal placeholder: the full ExternalImport schema replaces this file. */
export const ExternalImport = z.looseObject({ id: ImportId });
export type ExternalImport = z.infer<typeof ExternalImport>;
