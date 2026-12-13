import { WIREFRAME_BLOCK_GROUPS, type WireframeBlock } from "@virta/schema";
import { useState, type ReactElement } from "react";
import { BLOCK_DRAG_TYPE } from "../../canvas/tools/shape-tool";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Popover, Search, type IconName } from "../../ui";
import "./palette.css";

const ICONS: Record<WireframeBlock, IconName> = {
  heading: "wfHeading",
  paragraph: "textLeft",
  text: "text",
  icon: "star",
  image: "image",
  avatar: "user",
  video: "wfVideo",
  chart: "wfChart",
  map: "wfMap",
  button: "wfButton",
  input: "wfInput",
  search: "search",
  select: "wfSelect",
  checkbox: "wfCheckbox",
  radio: "wfRadio",
  toggle: "wfToggle",
  card: "layoutBlock",
  list: "wfList",
  table: "layoutGrid",
  badge: "wfBadge",
  divider: "wfDivider",
  nav: "menu",
  sidebar: "sidebarLeft",
  footer: "wfFooter",
  hero: "wfHero",
  tabs: "wfTabs",
  breadcrumb: "wfCrumb",
  pagination: "wfPages",
  modal: "wfModal",
};

type Props = {
  trigger: ReactElement;
  current: WireframeBlock;
  choose: (block: WireframeBlock) => void;
  /** Opens the template picker; null disables the entry (read-only board). */
  template: (() => void) | null;
  placement: "top-start" | "bottom-start";
};

/** The block catalogue of the Wireframe tool: a searchable grid grouped like the block types. */
export function WirePalette({ trigger, current, choose, template, placement }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = Object.entries(WIREFRAME_BLOCK_GROUPS)
    .map(([group, types]) => ({
      group,
      types: (types as readonly WireframeBlock[]).filter(
        (type) => !needle || t(`blocks.labels.${type}`).toLowerCase().includes(needle),
      ),
    }))
    .filter(({ types }) => types.length > 0);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      trigger={trigger}
      placement={placement}
      offset={8}
      pad
      className="wf-pick"
      aria-label={t("blocks.type")}
    >
      <div className="wf-pick__head">{t("canvas.tools.wire")}</div>
      <Search
        label={t("wireframe.searchBlocks")}
        placeholder={t("wireframe.searchBlocks")}
        value={query}
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="wf-pick__body">
        {groups.map(({ group, types }) => (
          <div className="wf-kit__group" key={group}>
            <div className="wf-kit__label">{t(`blocks.groups.${group}`)}</div>
            <div className="wf-kit">
              {types.map((type) => (
                <button
                  type="button"
                  key={type}
                  draggable={!!template}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "copy";
                    event.dataTransfer.setData(BLOCK_DRAG_TYPE, type);
                  }}
                  onDragEnd={() => {
                    setQuery("");
                    setOpen(false);
                  }}
                  className={type === current ? "wf-kit__b is-active" : "wf-kit__b"}
                  onClick={() => {
                    choose(type);
                    setOpen(false);
                  }}
                >
                  <span className="wf-kit__ic">
                    <Icon name={ICONS[type]} />
                  </span>
                  <span className="wf-kit__n">{t(`blocks.labels.${type}`)}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        {groups.length === 0 ? <p className="wf-kit__none">{t("wireframe.noBlock")}</p> : null}
      </div>
      <Button
        size="sm"
        variant="ghost"
        block
        disabled={!template}
        onClick={() => {
          setOpen(false);
          template?.();
        }}
      >
        <Icon name="wireframe" />
        {t("wireframe.fromTemplate")}
      </Button>
    </Popover>
  );
}
