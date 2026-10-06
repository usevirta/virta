import { Portal } from "radix-ui";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useT } from "../../i18n/hooks";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { Layer } from "../overlay/Layer";
import { PointMenu, type MenuEntry } from "./Menu";
import "./RadialMenu.css";

export const RADIAL_MAX_ITEMS = 8;
const RADIUS = 92;
const ITEM_SIZE = 64;
const EDGE_GAP = 8;

export type RadialItem = {
  label: string;
  icon?: IconName;
  onSelect?: () => void;
  danger?: boolean;
  /** The "More" item: opens `moreItems` as the full menu. Its label defaults to the ui "more" text. */
  more?: boolean;
};

export type RadialMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Viewport coordinates of the pointer when the menu was requested. */
  x: number;
  y: number;
  /** Up to 8 items; extra items are ignored. */
  items: readonly RadialItem[];
  /** Entries of the full menu opened by the `more` item. */
  moreItems?: readonly MenuEntry[];
  /** Accessible name of the menu. */
  "aria-label": string;
};

function clampCenter(x: number, y: number) {
  const margin = RADIUS + ITEM_SIZE / 2 + EDGE_GAP;
  const width = typeof innerWidth === "number" ? innerWidth : 0;
  const height = typeof innerHeight === "number" ? innerHeight : 0;
  return {
    x: Math.min(Math.max(x, margin), Math.max(margin, width - margin)),
    y: Math.min(Math.max(y, margin), Math.max(margin, height - margin)),
  };
}

/**
 * Radial context menu of the Focus mode. Arrow keys move between items, Enter selects, Esc and
 * outside clicks close it. It is part of the shared Escape stack.
 */
export function RadialMenu({
  open,
  onOpenChange,
  x,
  y,
  items,
  moreItems = [],
  "aria-label": ariaLabel,
}: RadialMenuProps) {
  const t = useT("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const center = clampCenter(x, y);
  const list = items.slice(0, RADIAL_MAX_ITEMS);

  // The layer is portaled, so it mounts after this component. Focus the first item once it exists.
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    layer?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [layer]);

  const close = () => {
    setMoreOpen(false);
    onOpenChange(false);
  };

  const move = (from: number, step: number) => {
    const count = list.length;
    refs.current[(from + step + count) % count]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = refs.current.findIndex((node) => node === document.activeElement);
    const keys: Record<string, () => void> = {
      ArrowRight: () => {
        move(index, 1);
      },
      ArrowDown: () => {
        move(index, 1);
      },
      ArrowLeft: () => {
        move(index, -1);
      },
      ArrowUp: () => {
        move(index, -1);
      },
      Home: () => {
        refs.current[0]?.focus();
      },
      End: () => {
        refs.current[list.length - 1]?.focus();
      },
    };
    const handler = keys[event.key];
    if (handler) {
      event.preventDefault();
      handler();
    }
  };

  const select = (item: RadialItem) => {
    if (item.more) {
      setMoreOpen(true);
      return;
    }
    close();
    item.onSelect?.();
  };

  if (!open) return null;

  if (moreOpen) {
    return (
      <PointMenu
        open
        point={center}
        items={moreItems}
        aria-label={ariaLabel}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      />
    );
  }

  return (
    <Portal.Root>
      <Layer
        ref={setLayer}
        role="menu"
        aria-label={ariaLabel}
        className="v-radial"
        style={{ left: center.x, top: center.y }}
        onDismiss={close}
        onKeyDown={onKeyDown}
      >
        <span className="v-radial__core" aria-hidden="true" />
        {list.map((item, index) => {
          const angle = -Math.PI / 2 + (index * 2 * Math.PI) / list.length;
          const vars = {
            "--dx": `${Math.round(Math.cos(angle) * RADIUS)}px`,
            "--dy": `${Math.round(Math.sin(angle) * RADIUS)}px`,
            "--i": index,
          } as CSSProperties;
          return (
            <button
              key={index}
              ref={(node) => {
                refs.current[index] = node;
              }}
              type="button"
              role="menuitem"
              className={cx("v-radial__item", item.danger && "is-danger")}
              style={vars}
              onClick={() => {
                select(item);
              }}
            >
              <Icon name={item.icon ?? (item.more ? "more" : "spark")} />
              <span>{item.more ? item.label || t("more") : item.label}</span>
            </button>
          );
        })}
      </Layer>
    </Portal.Root>
  );
}
