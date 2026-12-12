import {
  WIREFRAME_BLOCK_GROUPS,
  WireframeBlock,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { setShapeSemantic } from "@virta/schema/ops";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Menu, type MenuEntry } from "../../ui";

export function blockItems(
  t: ReturnType<typeof useT>,
  current: unknown,
  choose: (type: WireframeBlock) => void,
  clear?: () => void,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (clear)
    entries.push(
      { label: t("blocks.none"), checked: !current, onSelect: clear },
      { separator: true },
    );
  for (const [group, types] of Object.entries(WIREFRAME_BLOCK_GROUPS)) {
    entries.push({
      label: t(`blocks.groups.${group}`),
      items: types.map((type) => ({
        label: t(`blocks.labels.${type}`),
        checked: type === current,
        onSelect: () => choose(type),
      })),
    });
  }
  return entries;
}

export function ShapeSemanticMenu({
  project,
  boardId,
  nodeId,
  readOnly,
}: {
  project: ProjectDocAccessor;
  boardId: BoardId;
  nodeId: NodeId;
  readOnly: boolean;
}) {
  const t = useT();
  const node = project.boards.at(boardId)?.record("nodes")?.at(nodeId)?.y ?? null;
  const type = useYValue(node, () => WireframeBlock.safeParse(node?.get("semantic")).data);
  const hidden = useYValue(node, () => node?.has("component") || node?.has("screen"));
  if (hidden) return null;
  const set = (next: WireframeBlock | null) => {
    if (!readOnly) setShapeSemantic(project, boardId, nodeId, next);
  };
  return (
    <Menu
      aria-label={t("blocks.type")}
      items={blockItems(t, type, set, () => set(null))}
      trigger={
        <Button block disabled={readOnly}>
          {t("blocks.type")} · {type ? t(`blocks.labels.${type}`) : t("blocks.none")}
        </Button>
      }
    />
  );
}
