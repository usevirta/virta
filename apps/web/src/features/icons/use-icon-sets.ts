import { IconSet, type ProjectDocAccessor } from "@virta/schema";
import { useYValue } from "../../collab/useYValue";

const EMPTY: IconSet[] = [];
export function useIconSets(project: ProjectDocAccessor | null) {
  const sets = project?.library.record("iconSets");
  return (
    useYValue(
      sets?.y ?? project?.library.y ?? null,
      () => {
        const records = project?.library.record("iconSets");
        return (records?.ids() ?? []).flatMap((id) => {
          const parsed = IconSet.safeParse(records?.get(id));
          return parsed.success && parsed.data.id === id ? [parsed.data] : [];
        });
      },
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? EMPTY
  );
}
