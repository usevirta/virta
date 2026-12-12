import { z } from "zod";

// GitHub HTTPS only. Neither credentials nor Git options may be supplied in the URL.
export const GitSource = z.strictObject({
  kind: z.literal("git"),
  repo: z
    .string()
    .max(256)
    .regex(/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/),
  ref: z
    .string()
    .max(200)
    .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/)
    .refine(
      (v) =>
        !v.includes("..") &&
        v
          .split("/")
          .every(
            (part) =>
              part && !part.startsWith(".") && !part.endsWith(".lock") && !part.endsWith("."),
          ),
    ),
  entry: z
    .string()
    .max(256)
    .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/)
    .refine((v) => !v.includes("..") && v.split("/").every((part) => part && part !== ".")),
  build: z.enum(["vite", "none"]),
});
export type GitSource = z.infer<typeof GitSource>;

export const GitImportPatch = GitSource.pick({ ref: true, entry: true })
  .partial()
  .refine((value) => value.ref !== undefined || value.entry !== undefined);
export function repoName(repo: string) {
  return repo.slice("https://github.com/".length).replace(/\.git$/i, "");
}
