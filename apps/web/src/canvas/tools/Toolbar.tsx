import { useSyncExternalStore, Fragment } from "react";
import { openTemplates } from "../../features/wireframe/TemplatePicker";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { useShell } from "../../shell/shell-context";
import { useShortcutFormat } from "../../shortcuts/useShortcut";
import { Menu, ToolButton, type MenuEntry } from "../../ui";
import { blockItems } from "../whiteboard/ShapeSemanticMenu";
import { useActiveTool } from "./tool-hooks";
import { TOOLS, toolDef, type ToolDef, type ToolStore } from "./tool-store";
import type { CameraStore } from "../camera";

/** Tools that start a new group of buttons (a divider before them), as in the mock. */
const DIVIDED = new Set(["frame", "comment"]);

type Props = { store: ToolStore; camera?: CameraStore };

/**
 * The tool buttons of the editor: centered in the Classic top bar and as the bottom dock in
 * Focus. The shell supplies the toolbar element around them. The shape tools share one button
 * that shows the last shape used and opens a picker.
 */
export function Toolbar({ store, camera }: Props) {
  const t = useT("common");
  const format = useShortcutFormat();
  const { mode } = useShell();
  const block = useSyncExternalStore(store.subscribe, store.getBlock);
  const panel = useLeftPanel();
  const active = useActiveTool(store);
  const dock = mode === "focus";
  const kbd = (tool: ToolDef) => (tool.key ? format(tool.key) : undefined);
  const shapes = TOOLS.filter((tool) => tool.group === "shape");
  const shape = toolDef(store.getLastShape());
  const shapeItems: MenuEntry[] = shapes.map((tool) => ({
    label: t(`canvas.tools.${tool.id}`),
    icon: tool.icon,
    ...(tool.key ? { shortcut: format(tool.key) } : {}),
    disabled: !tool.enabled,
    onSelect: () => {
      store.set(tool.id);
    },
  }));

  return TOOLS.filter((tool) => tool.group === undefined || tool.id === shapes[0]?.id).map(
    (tool) => {
      const divider = DIVIDED.has(tool.id) ? (
        <span className="v-tooldiv" aria-hidden="true" />
      ) : null;
      if (tool.id === "wire")
        return (
          <Menu
            key={tool.id}
            items={[
              ...blockItems(t, block, store.setBlock),
              { separator: true },
              {
                label: t("wireframe.fromTemplate"),
                icon: "wireframe",
                disabled: !camera || !panel?.boardId || panel.readOnly,
                onSelect: () => {
                  if (camera && panel?.boardId && !panel.readOnly)
                    openTemplates({ camera, tools: store, boardId: panel.boardId });
                },
              },
            ]}
            aria-label={t("blocks.type")}
            placement={dock ? "top-start" : "bottom-start"}
            trigger={
              <ToolButton
                icon={tool.icon}
                label={t("canvas.tools.wire")}
                {...(kbd(tool) ? { kbd: kbd(tool) } : {})}
                active={active === "wire"}
                dock={dock}
                caret
              />
            }
          />
        );
      if (tool.group === "shape") {
        return (
          <Fragment key={tool.id}>
            {divider}
            <Menu
              items={shapeItems}
              aria-label={t("canvas.tools.shapes")}
              placement={dock ? "top-start" : "bottom-start"}
              trigger={
                <ToolButton
                  icon={shape.icon}
                  label={t(`canvas.tools.${shape.id}`)}
                  {...(kbd(shape) ? { kbd: kbd(shape) } : {})}
                  active={active === shape.id || shapes.some((s) => s.id === active)}
                  dock={dock}
                  caret
                />
              }
            />
          </Fragment>
        );
      }
      return (
        <Fragment key={tool.id}>
          {divider}
          <ToolButton
            icon={tool.icon}
            label={t(`canvas.tools.${tool.id}`)}
            {...(kbd(tool) ? { kbd: kbd(tool) } : {})}
            active={active === tool.id}
            disabled={!tool.enabled}
            dock={dock}
            onClick={() => {
              store.set(tool.id);
            }}
          />
        </Fragment>
      );
    },
  );
}
