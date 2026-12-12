import { ShapeNode, type ProjectDocAccessor } from "@virta/schema";
import { resolveBlockComponent, setBlockAttribute, wireframeSection } from "@virta/schema/ops";
import { useLinkedLibraries } from "../../canvas/frame/linked-libraries";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { Badge, Icon, Input, Prop, Select, Toggle } from "../../ui";
import type * as Y from "yjs";

export function ComponentBlock({
  project,
  node,
  inspector = false,
  readOnly = false,
}: {
  project: ProjectDocAccessor;
  node: Y.Map<unknown> | null;
  inspector?: boolean;
  readOnly?: boolean;
}) {
  const t = useT();
  const projectId = useLeftPanel()?.pageOps.projectId;
  const linked = useLinkedLibraries(project);
  const ref = useYValue(
    node,
    () => ShapeNode.shape.component.safeParse(node?.get("component")).data,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const active = useYValue(
    inspector && ref ? project.boards.y : null,
    () => node && wireframeSection(node),
  );
  const resolved = useYValue(
    ref ? project.library.y : null,
    () => ref && resolveBlockComponent(project, projectId ?? "", linked.components, ref),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  if (!ref || !node || !resolved || (inspector && !active)) return null;
  const attrs = ref.attrs ?? {};
  const values = Object.entries(attrs)
    .map(([name, value]) => (value ? name + "=" + value : name))
    .join(" ");
  const label = resolved.missing
    ? t("blocks.missingComponent")
    : [resolved.component.tag, values].filter(Boolean).join(" · ");
  const badge = (
    <Badge className={inspector ? "" : "wb-component"} title={label}>
      <Icon name={resolved.missing ? "warning" : "component"} size="sm" />
      <span className="v-ellipsis">{label}</span>
    </Badge>
  );
  if (!inspector || resolved.missing) return badge;
  const set = (name: string, value: string | null) =>
    !readOnly && setBlockAttribute(node, resolved.component, name, value);
  const select = (name: string, options: string[], optional = false) => (
    <Prop key={name} label={name}>
      <Select
        disabled={readOnly}
        aria-label={name}
        value={attrs[name] ?? ""}
        onChange={(event) => set(name, event.target.value || null)}
      >
        {(optional || !attrs[name]) && <option value="">{t("blocks.none")}</option>}
        {options.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </Select>
    </Prop>
  );
  return (
    <>
      {badge}
      {resolved.component.variants?.map((axis) => select(axis.name, axis.values))}
      {resolved.component.props.map((prop) =>
        prop.type === "enum" && prop.options ? (
          select(prop.name, prop.options, true)
        ) : (
          <Prop key={prop.name} label={prop.name}>
            {prop.type === "boolean" ? (
              <Toggle
                disabled={readOnly}
                label={prop.name}
                checked={Object.hasOwn(attrs, prop.name)}
                onChange={(event) => set(prop.name, event.target.checked ? "" : null)}
              />
            ) : (
              <Input
                disabled={readOnly}
                type={prop.type === "number" ? "number" : "text"}
                aria-label={prop.name}
                value={attrs[prop.name] ?? ""}
                onChange={(event) => set(prop.name, event.target.value || null)}
              />
            )}
          </Prop>
        ),
      )}
    </>
  );
}
