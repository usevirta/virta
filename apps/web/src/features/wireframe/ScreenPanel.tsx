import { FlowTrigger, type ProjectDocAccessor, type BoardId, type NodeId } from "@virta/schema";
import {
  addScreenBreakpoint,
  readBreakpointSettings,
  readScreen,
  readWireframe,
  sameBreakpointSettings,
  sectionScreens,
  setLinkTrigger,
  setWireframeScreen,
  wireframeLink,
  wireframeSection,
} from "@virta/schema/ops";
import { useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { Badge, Button, Icon, Input, Prop, Select } from "../../ui";
import type * as Y from "yjs";

type Props = { project: ProjectDocAccessor; boardId: BoardId; nodeId: NodeId; readOnly: boolean };

export function ScreenPanel({ project, boardId, nodeId, readOnly }: Props) {
  const t = useT();
  const selection = useLeftPanel()?.selection;
  const nodes = project.boards.at(boardId)?.record("nodes");
  const state = useYValue(
    nodes?.y ?? null,
    () => {
      const node = nodes?.at(nodeId)?.y;
      if (!nodes || node?.get("shape") !== "rect" || node.has("component")) return;
      const section = wireframeSection(node);
      const owner = section && nodes.at(section)?.y;
      if (!section || !owner) return;
      return {
        screen: readScreen(node),
        target: readWireframe(owner)?.target.breakpointId,
        screens: sectionScreens(project, boardId, section),
      };
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const settings = useYValue(
    project.meta.y,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [next, setNext] = useState("");
  if (!state || !settings) return null;
  const { screen, target, screens } = state;
  const current = screen?.breakpointId ?? target;
  const key = (draft ?? screen?.key ?? "").trim();
  const taken = (name: string, bp: string | undefined) =>
    screens.some((s) => s.id !== nodeId && s.key === name && s.breakpointId === bp);
  const duplicate = taken(key, current);
  const save = () => {
    if (
      !readOnly &&
      key &&
      !duplicate &&
      setWireframeScreen(project, boardId, nodeId, {
        key,
        ...(current ? { breakpointId: current } : {}),
      })
    )
      setDraft(null);
  };
  const choices = settings.breakpoints.filter(
    (bp) => bp.id !== current && !taken(screen?.key ?? "", bp.id),
  );
  const selected = choices.find((bp) => bp.id === next) ?? choices[0];
  const option = (bp: (typeof settings.breakpoints)[number]) => (
    <option key={bp.id} value={bp.id}>
      {bp.name} · {bp.width}
    </option>
  );
  return (
    <>
      <Prop label={t("blocks.screen.key")}>
        <Input
          size="sm"
          disabled={readOnly}
          aria-label={t("blocks.screen.key")}
          aria-invalid={duplicate}
          value={draft ?? screen?.key ?? ""}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (screen && draft !== null) save();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") save();
            if (event.key === "Escape") setDraft(null);
          }}
        />
      </Prop>
      {duplicate && (
        <p role="alert" className="wb-meta">
          {t("blocks.screen.duplicate")}
        </p>
      )}
      {!screen ? (
        <Button block disabled={readOnly || !key || duplicate} onClick={save}>
          {t("blocks.screen.mark")}
        </Button>
      ) : (
        <>
          <Prop label={t("blocks.screen.breakpoint")}>
            <Select
              aria-label={t("blocks.screen.breakpoint")}
              value={current}
              disabled={readOnly}
              onChange={(event) =>
                setWireframeScreen(project, boardId, nodeId, {
                  key: screen.key,
                  breakpointId: event.target.value,
                })
              }
            >
              {!settings.breakpoints.some((bp) => bp.id === current) && (
                <option disabled value={current}>
                  {current}
                </option>
              )}
              {settings.breakpoints.filter((bp) => !taken(screen.key, bp.id)).map(option)}
            </Select>
          </Prop>
          {selected && (
            <>
              <Prop label={t("blocks.screen.copy")}>
                <Select
                  aria-label={t("blocks.screen.copy")}
                  disabled={readOnly}
                  value={selected.id}
                  onChange={(event) => setNext(event.target.value)}
                >
                  {choices.map(option)}
                </Select>
              </Prop>
              <Button
                block
                disabled={readOnly || duplicate}
                onClick={() => {
                  const id = addScreenBreakpoint(project, boardId, nodeId, selected.id);
                  if (id) selection?.set([id]);
                }}
              >
                {t("blocks.screen.add")}
              </Button>
            </>
          )}
          <Button
            block
            variant="ghost"
            disabled={readOnly}
            onClick={() => {
              setWireframeScreen(project, boardId, nodeId, null);
              setDraft(null);
            }}
          >
            {t("blocks.screen.remove")}
          </Button>
        </>
      )}
    </>
  );
}

export function ScreenLabel({
  project,
  node,
}: {
  project: ProjectDocAccessor;
  node: Y.Map<unknown>;
}) {
  const screen = useYValue(
    node,
    () => readScreen(node),
    (a, b) => a?.key === b?.key && a?.breakpointId === b?.breakpointId,
  );
  const settings = useYValue(
    screen ? project.meta.y : null,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  );
  if (!screen) return null;
  const bp = settings?.breakpoints.find((item) => item.id === screen.breakpointId);
  return (
    <Badge className="wb-screen" tone="accent">
      <Icon name="frame" size="sm" />
      {screen.key} · {bp ? bp.name + " " + bp.width : screen.breakpointId}
    </Badge>
  );
}

export function LinkPanel({ project, boardId, nodeId, readOnly }: Props) {
  const t = useT();
  const nodes = project.boards.at(boardId)?.record("nodes");
  const node = nodes?.at(nodeId)?.y;
  const trigger = useYValue(nodes?.y ?? null, () => node && wireframeLink(node)?.trigger);
  if (!trigger || !node) return <p className="wb-meta">{t("whiteboard.connector.inert")}</p>;
  return (
    <Prop label={t("prototype.flow.trigger")}>
      <Select
        aria-label={t("prototype.flow.trigger")}
        disabled={readOnly}
        value={trigger}
        onChange={(event) => setLinkTrigger(node, FlowTrigger.parse(event.target.value))}
      >
        {FlowTrigger.options.map((value) => (
          <option key={value} value={value}>
            {t(`prototype.trigger.${value}`)}
          </option>
        ))}
      </Select>
    </Prop>
  );
}
