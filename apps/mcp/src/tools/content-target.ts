import { ValidationError } from "@virta/schema/errors";
import { z } from "zod";
import { ProjectIdInput } from "./read/common";

export const contentTarget = {
  projectId: ProjectIdInput.optional(),
  libraryId: z
    .uuid()
    .describe("Global library draft. Supply exactly one of projectId and libraryId.")
    .optional(),
};
type Target = { projectId?: string | undefined; libraryId?: string | undefined };
export function contentOwner({ projectId, libraryId }: Target) {
  if (projectId && !libraryId) return projectId;
  if (libraryId && !projectId) return { libraryId };
  throw new ValidationError([
    { path: [], code: "invalid_input", message: "Supply exactly one of projectId and libraryId" },
  ]);
}
export function cursorOwner(target: Target) {
  const owner = contentOwner(target);
  return typeof owner === "string" ? owner : "library:" + owner.libraryId;
}
