import { readFrameNode, setFrameGridOverlay } from "@virta/schema/ops";
import { GRID_OVERLAY_SHORTCUT, sortedGridStyles } from "../../canvas/frame/grid-overlay";
import { useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useShortcutFormat } from "../../shortcuts/useShortcut";
import { Prop, Select, Text, Toggle, Tooltip } from "../../ui";
import type { BoardId, NodeId, ProjectDocAccessor, StyleId } from "@virta/schema";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  readOnly?: boolean;
};

/**
 * "Layout grid" of a frame (08 · Grid style): a switch showing one of the project's grid styles
 * over the frame (`FrameNode.gridOverlay`), the style picked below it. Shift+G toggles it on the
 * selected frames from the board.
 */
export function FrameGridProp({ project, boardId, frameId, readOnly = false }: Props) {
  const t = useT("common");
  const format = useShortcutFormat();
  const { tokens } = useTokenSheet(project);
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const shown: StyleId | null =
    useYValue(node, () => readFrameNode(project, boardId, frameId)?.gridOverlay ?? null) ?? null;
  const styles = sortedGridStyles(tokens);
  const first = styles[0]?.id ?? null;
  const missing = shown !== null && !styles.some((style) => style.id === shown);
  const show = (styleId: StyleId | null) => {
    setFrameGridOverlay(project, boardId, frameId, styleId);
  };
  return (
    <>
      <Prop label={t("frameProps.grid")}>
        <Tooltip content={t("frameProps.gridShow")} kbd={format(GRID_OVERLAY_SHORTCUT)}>
          <Toggle
            label={t("frameProps.gridShow")}
            checked={shown !== null}
            disabled={readOnly || (shown === null && first === null)}
            onChange={(event) => {
              show(event.target.checked ? first : null);
            }}
          />
        </Tooltip>
      </Prop>
      {styles.length === 0 ? (
        <Text variant="micro">{t("frameProps.gridEmpty")}</Text>
      ) : shown !== null ? (
        <Prop label={t("frameProps.gridStyle")} htmlFor="frame-grid-style">
          <Select
            id="frame-grid-style"
            size="sm"
            value={shown}
            disabled={readOnly}
            onChange={(event) => {
              const style = styles.find((entry) => entry.id === event.target.value);
              if (style) show(style.id);
            }}
          >
            {missing ? <option value={shown}>{t("frameProps.gridMissing")}</option> : null}
            {styles.map((style) => (
              <option key={style.id} value={style.id}>
                {t("frameProps.gridOption", {
                  name: style.name,
                  columns: style.columns,
                })}
              </option>
            ))}
          </Select>
        </Prop>
      ) : null}
    </>
  );
}
