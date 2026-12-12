import { Component, ComponentSource, LibraryPrefix, newId } from "@virta/schema";
import recipes from "../../../../packages/components/recipes/shadcn/recipes.json" with { type: "json" };
import type { LibrariesService } from "./libraries.service";

export function seedShadcn(
  libraries: LibrariesService,
  workspaceId: string,
  userId: string,
  prefix = "ui",
  skipExisting = false,
) {
  const parsed = LibraryPrefix.parse(prefix);
  const starter = recipes.map(({ component, source }) => ({
    component: Component.parse({
      ...component,
      id: newId(),
      tag: component.tag.replace(/^ui-/, parsed + "-"),
    }),
    source: ComponentSource.parse(source),
  }));
  return libraries.create(
    workspaceId,
    userId,
    { name: "shadcn/ui", prefix: parsed },
    starter,
    skipExisting,
  );
}
