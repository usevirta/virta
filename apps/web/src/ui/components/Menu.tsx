import { ContextMenu as ContextPrimitive, DropdownMenu as Primitive } from "radix-ui";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { positionProps, type Placement } from "../overlay/placement";
import { Kbd } from "./Kbd";
import type { ReactElement } from "react";
import "./Popover.css";
import "./Menu.css";

export type MenuItem = {
  label: string;
  icon?: IconName;
  /** Shortcut text, formatted for the platform by the caller. */
  shortcut?: string;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Makes the item a checkable one (a check mark in front when true). */
  checked?: boolean;
  /** Submenu. Opens with the right arrow. */
  items?: readonly MenuEntry[];
};
export type MenuSeparator = { separator: true };
export type MenuHeading = { heading: string };
export type MenuEntry = MenuItem | MenuSeparator | MenuHeading;

/**
 * Dropdown and context menus expose the same item parts. The renderer is written once against
 * the dropdown parts; the context menu parts are structurally identical.
 */
type Parts = typeof Primitive;

function isSeparator(entry: MenuEntry): entry is MenuSeparator {
  return "separator" in entry;
}

function isHeading(entry: MenuEntry): entry is MenuHeading {
  return "heading" in entry;
}

function Entries({ entries, parts }: { entries: readonly MenuEntry[]; parts: Parts }) {
  return entries.map((entry, index) => {
    if (isSeparator(entry)) return <parts.Separator key={index} className="v-menu__sep" />;
    if (isHeading(entry)) {
      return (
        <parts.Label key={index} className="v-menu__label">
          {entry.heading}
        </parts.Label>
      );
    }
    const classes = cx("v-menu__item", entry.danger && "is-danger");
    const lead = (
      <>
        {entry.checked === undefined ? null : (
          <span className="v-menu__check">{entry.checked ? <Icon name="check" /> : null}</span>
        )}
        {entry.icon ? <Icon name={entry.icon} /> : null}
        <span className="v-menu__text">{entry.label}</span>
      </>
    );
    if (entry.items) {
      return (
        <parts.Sub key={index}>
          <parts.SubTrigger className={classes} disabled={entry.disabled}>
            {lead}
            <Icon name="chevR" size="sm" className="v-menu__sub" />
          </parts.SubTrigger>
          <parts.Portal>
            <parts.SubContent className="v-popover v-menu" sideOffset={4} collisionPadding={8}>
              <Entries entries={entry.items} parts={parts} />
            </parts.SubContent>
          </parts.Portal>
        </parts.Sub>
      );
    }
    const shortcut = entry.shortcut ? <Kbd>{entry.shortcut}</Kbd> : null;
    if (entry.checked !== undefined) {
      return (
        <parts.CheckboxItem
          key={index}
          className={classes}
          checked={entry.checked}
          disabled={entry.disabled}
          onSelect={() => entry.onSelect?.()}
        >
          {lead}
          {shortcut}
        </parts.CheckboxItem>
      );
    }
    return (
      <parts.Item
        key={index}
        className={classes}
        disabled={entry.disabled}
        onSelect={() => entry.onSelect?.()}
      >
        {lead}
        {shortcut}
      </parts.Item>
    );
  });
}

export type MenuProps = {
  items: readonly MenuEntry[];
  /** Element that opens the menu (Enter, Space or arrow down from the keyboard). */
  trigger: ReactElement;
  placement?: Placement;
  /** Accessible name of the menu. */
  "aria-label"?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Portal target, `document.body` by default. */
  container?: HTMLElement | null;
};

/** Dropdown menu: arrows move, Enter selects, Esc closes, right arrow opens a submenu. */
export function Menu({
  items,
  trigger,
  placement = "bottom-start",
  "aria-label": ariaLabel,
  open,
  onOpenChange,
  container,
}: MenuProps) {
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Primitive.Trigger asChild>{trigger}</Primitive.Trigger>
      <Primitive.Portal container={container}>
        <Primitive.Content
          className="v-popover v-menu"
          aria-label={ariaLabel}
          {...positionProps(placement, 6)}
        >
          <Entries entries={items} parts={Primitive} />
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

export type ContextMenuProps = {
  items: readonly MenuEntry[];
  /** The area that reacts to the right click (or the long press on touch). */
  children: ReactElement;
  disabled?: boolean;
  "aria-label"?: string;
  onOpenChange?: (open: boolean) => void;
};

/** Context menu opened at the pointer. Same items and keyboard behavior as `Menu`. */
export function ContextMenu({
  items,
  children,
  disabled,
  "aria-label": ariaLabel,
  onOpenChange,
}: ContextMenuProps) {
  return (
    <ContextPrimitive.Root onOpenChange={onOpenChange}>
      <ContextPrimitive.Trigger asChild disabled={disabled}>
        {children}
      </ContextPrimitive.Trigger>
      <ContextPrimitive.Portal>
        <ContextPrimitive.Content
          className="v-popover v-menu"
          aria-label={ariaLabel}
          collisionPadding={8}
        >
          <Entries entries={items} parts={ContextPrimitive as unknown as Parts} />
        </ContextPrimitive.Content>
      </ContextPrimitive.Portal>
    </ContextPrimitive.Root>
  );
}

export type PointMenuProps = {
  items: readonly MenuEntry[];
  /** Viewport coordinates the menu opens at. */
  point: { x: number; y: number };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  "aria-label"?: string;
};

/** Menu opened programmatically at a point, for example from the "More" item of the radial menu. */
export function PointMenu({
  items,
  point,
  open,
  onOpenChange,
  "aria-label": ariaLabel,
}: PointMenuProps) {
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Trigger asChild>
        <span
          className="v-menu__anchor"
          style={{ left: point.x, top: point.y }}
          aria-hidden="true"
        />
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          className="v-popover v-menu"
          aria-label={ariaLabel}
          {...positionProps("bottom-start", 0)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
          }}
        >
          <Entries entries={items} parts={Primitive} />
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
