import { readComponents, type ProjectDocAccessor } from "@virta/schema";
import { externalComponents } from "@virta/schema/ops";
import { useMemo } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { componentCatalog, type ComponentCatalog } from "./completions/components";

const sameJson = <T>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The component tags `project` sees, for the HTML completions (`completions/components`). */
export function useComponentCatalog(project: ProjectDocAccessor | null): ComponentCatalog | null {
  const t = useT("common");
  const components = useYValue(
    project?.library.y ?? null,
    () => (project ? readComponents(project) : []),
    sameJson,
  );
  const externals = useYValue(
    project?.imports.y ?? null,
    () => (project ? externalComponents(project) : []),
    sameJson,
  );
  const name = t("left.components.projectLibrary");
  return useMemo(
    () =>
      project ? componentCatalog([{ name, components: components ?? [] }], externals ?? []) : null,
    [project, name, components, externals],
  );
}
