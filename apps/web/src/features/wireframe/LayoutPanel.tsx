import {
  ShapeNode,
  WireframeLayout,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { setShapeLayout, wireframeSection } from "@virta/schema/ops";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { NumberField } from "../../panels/right/NumberField";
import { Button, HStack, Icon, Prop, Select } from "../../ui";

type Props = { project: ProjectDocAccessor; boardId: BoardId; nodeId: NodeId; readOnly: boolean };

export function LayoutPanel({ project, boardId, nodeId, readOnly }: Props) {
  const t = useT();
  const nodes = project.boards.at(boardId)?.record("nodes");
  const node = nodes?.at(nodeId)?.y;
  const active = useYValue(nodes?.y ?? null, () => node && wireframeSection(node));
  const layout = useYValue(
    node ?? null,
    () => WireframeLayout.safeParse(node?.get("layout")).data,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const repeat = useYValue(
    node ?? null,
    () => ShapeNode.shape.repeat.safeParse(node?.get("repeat")).data,
  );
  if (!active) return null;
  const set = (patch: Pick<ShapeNode, "layout" | "repeat">) => {
    if (!readOnly) setShapeLayout(project, boardId, nodeId, patch);
  };
  const select = (key: "kind" | "align" | "justify", options: readonly string[]) => {
    const label = t(`blocks.layout.${key}`);
    return (
      <Prop label={label}>
        <Select
          aria-label={label}
          disabled={readOnly}
          value={layout?.[key] ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (key === "kind" && !value) {
              set({ layout: undefined });
              return;
            }
            const next = { ...layout, [key]: value || undefined };
            if (next.kind !== "grid") delete next.columns;
            const parsed = WireframeLayout.safeParse(next);
            if (parsed.success) set({ layout: parsed.data });
          }}
        >
          <option value="">{t("blocks.none")}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {t(`blocks.layout.${option}`)}
            </option>
          ))}
        </Select>
      </Prop>
    );
  };
  const number = (key: "columns" | "gap" | "padding") => {
    const label = t(`blocks.layout.${key}`);
    return (
      <Prop label={label}>
        <NumberField
          label={label}
          disabled={readOnly}
          px={key === "gap" || key === "padding"}
          value={layout?.[key] ?? null}
          onCommit={(value) => {
            if (layout) {
              const next = { ...layout };
              if (value === null) delete next[key];
              else next[key] = value;
              set({ layout: next });
            }
          }}
        />
      </Prop>
    );
  };
  return (
    <>
      {select("kind", WireframeLayout.shape.kind.options)}
      {layout && (
        <>
          {layout.kind === "grid" && number("columns")}
          {number("gap")}
          {number("padding")}
          {select("align", WireframeLayout.shape.align.unwrap().options)}
          {select("justify", WireframeLayout.shape.justify.unwrap().options)}
        </>
      )}
      <Prop label={t("blocks.layout.repeat")}>
        <HStack>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("blocks.layout.fewer")}
            disabled={readOnly || !repeat}
            onClick={() => set({ repeat: repeat && repeat > 2 ? repeat - 1 : undefined })}
          >
            <Icon name="minus" />
          </Button>
          <NumberField
            label={t("blocks.layout.repeat")}
            pre={t("blocks.layout.prefix")}
            disabled={readOnly}
            value={repeat ?? null}
            placeholder="1"
            onCommit={(value) => set({ repeat: value ?? undefined })}
          />
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("blocks.layout.more")}
            disabled={readOnly || repeat === Number.MAX_SAFE_INTEGER}
            onClick={() => set({ repeat: (repeat ?? 1) + 1 })}
          >
            <Icon name="plus" />
          </Button>
        </HStack>
      </Prop>
    </>
  );
}
