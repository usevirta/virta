import { z } from "zod";
import { formatWithPrettier } from "./prettier";

/** Prettier runs here, off the main thread: formatting a long page never blocks typing. */
const Request = z.object({
  id: z.number(),
  code: z.string(),
  language: z.enum(["html", "css", "javascript"]),
});

self.onmessage = (event: MessageEvent<unknown>) => {
  const request = Request.safeParse(event.data);
  if (!request.success) return;
  const { id, code, language } = request.data;
  formatWithPrettier(code, language).then(
    (formatted) => {
      self.postMessage({ id, formatted });
    },
    (error: unknown) => {
      self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    },
  );
};
