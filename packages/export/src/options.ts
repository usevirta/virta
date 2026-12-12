import { BoardId, PageId, StartId } from "@virta/schema";
import { z } from "zod";

/** Serializable options. A page without a selection keeps its template verbatim. */
export const ExportOptions = z.strictObject({
  profile: z.enum(["static", "vite", "agent"]).optional(),
  mainFlow: z.strictObject({ boardId: BoardId, startId: StartId }).optional(),
  includeComments: z.boolean().optional(),
  keepVids: z.boolean().optional(),
  staticLinks: z.boolean().optional(),
  firstDatasets: z.boolean().optional(),
  datasets: z.record(PageId, z.string().min(1)).optional(),
});
export type ExportOptions = z.input<typeof ExportOptions>;
