import { useT } from "../i18n/hooks";
import { formatShortcut } from "../shortcuts/registry";
import { Icon, Menu, ToolButton, type MenuEntry } from "../ui";
import { ZOOM_STEP, type CameraStore } from "./camera";
import { useZoomPercent } from "./camera-hooks";
import type { Placement } from "../ui/overlay/placement";
import "./canvas.css";

export const ZOOM_SHORTCUTS = {
  in: "mod+=",
  inNumpad: "mod++",
  out: "mod+-",
  fit: "shift+1",
  selection: "shift+2",
  to100: "shift+0",
} as const;

function useZoomMenu(store: CameraStore): readonly MenuEntry[] {
  const t = useT("common");
  return [
    {
      label: t("canvas.zoom.in"),
      icon: "zoomIn",
      shortcut: formatShortcut(ZOOM_SHORTCUTS.inNumpad),
      onSelect: () => {
        store.zoomBy(ZOOM_STEP);
      },
    },
    {
      label: t("canvas.zoom.out"),
      icon: "zoomOut",
      shortcut: formatShortcut(ZOOM_SHORTCUTS.out),
      onSelect: () => {
        store.zoomBy(1 / ZOOM_STEP);
      },
    },
    { separator: true },
    {
      label: t("canvas.zoom.fit"),
      shortcut: formatShortcut(ZOOM_SHORTCUTS.fit),
      onSelect: store.zoomToFit,
    },
    {
      label: t("canvas.zoom.selection"),
      shortcut: formatShortcut(ZOOM_SHORTCUTS.selection),
      onSelect: store.zoomToSelection,
    },
    { separator: true },
    {
      label: t("canvas.zoom.value", { value: 50 }),
      onSelect: () => {
        store.zoomTo(0.5);
      },
    },
    {
      label: t("canvas.zoom.value", { value: 100 }),
      shortcut: formatShortcut(ZOOM_SHORTCUTS.to100),
      onSelect: store.zoomTo100,
    },
    {
      label: t("canvas.zoom.value", { value: 200 }),
      onSelect: () => {
        store.zoomTo(2);
      },
    },
  ];
}

type Props = { camera: CameraStore };

/** Focus: the zoom entry of the people pill. Shows the zoom and opens the zoom menu. */
export function ZoomPill({ camera }: Props) {
  const t = useT("common");
  const percent = useZoomPercent(camera);
  return (
    <ZoomMenu camera={camera} placement="bottom-end">
      <button type="button" className="v-zoompill" aria-label={t("canvas.zoom.menu")}>
        <span className="v-num">{t("canvas.zoom.value", { value: percent })}</span>
        <Icon name="chevD" size="sm" />
      </button>
    </ZoomMenu>
  );
}

/** Classic: zoom out, value (opens the zoom menu), zoom in and fit, bottom right of the canvas. */
export function ZoomDock({ camera }: Props) {
  const t = useT("common");
  const percent = useZoomPercent(camera);
  return (
    <div className="bd-zoom" role="group" aria-label={t("canvas.zoom.controls")}>
      <ToolButton
        icon="minus"
        label={t("canvas.zoom.out")}
        kbd={formatShortcut(ZOOM_SHORTCUTS.out)}
        onClick={() => {
          camera.zoomBy(1 / ZOOM_STEP);
        }}
      />
      <ZoomMenu camera={camera} placement="top-end">
        <button type="button" className="bd-zoom__val v-num" aria-label={t("canvas.zoom.menu")}>
          {t("canvas.zoom.value", { value: percent })}
        </button>
      </ZoomMenu>
      <ToolButton
        icon="plus"
        label={t("canvas.zoom.in")}
        kbd={formatShortcut(ZOOM_SHORTCUTS.inNumpad)}
        onClick={() => {
          camera.zoomBy(ZOOM_STEP);
        }}
      />
      <ToolButton
        icon="fit"
        label={t("canvas.zoom.fit")}
        kbd={formatShortcut(ZOOM_SHORTCUTS.fit)}
        onClick={camera.zoomToFit}
      />
    </div>
  );
}

function ZoomMenu({
  camera,
  placement,
  children,
}: Props & { placement: Placement; children: React.ReactElement }) {
  const t = useT("common");
  const items = useZoomMenu(camera);
  return (
    <Menu
      items={items}
      placement={placement}
      aria-label={t("canvas.zoom.menu")}
      trigger={children}
    />
  );
}
