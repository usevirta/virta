import {
  BoardId,
  ComponentAttributeName,
  ConnectorNode,
  FlowTrigger,
  NodeId,
  SectionNode,
  ShapeNode,
  WireframeBlock,
  WireframeLayout,
  WireframeMeta,
  type ProjectDocAccessor,
} from "@virta/schema";
import { users, type Db } from "@virta/schema/db";
import { SUPPORTED_LOCALES, isLocale } from "@virta/schema/locales";
import {
  addScreenBreakpoint,
  createComponentBlock,
  insertWireframeTemplate,
  locateWireframe,
  markWireframe,
  readBreakpointSettings,
  resolveBlockComponent,
  type BlockReference,
  setAnnotation,
  setBlockAttribute,
  setLinkTrigger,
  setShapeLayout,
  setShapeSemantic,
  setWireframeScreen,
  updateWireframe,
  wireframeDatasetFits,
  wireframeSection,
  wireframeTemplates,
  type TemplateId,
} from "@virta/schema/ops";
import { eq } from "drizzle-orm";
import { z } from "zod";
import en from "../../../../web/src/i18n/locales/en/common.json" with { type: "json" };
import it from "../../../../web/src/i18n/locales/it/common.json" with { type: "json" };
import { validationError } from "../../errors";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { linkedLibraries, wireframeComponents } from "../read/libraries";
import { projectTokens } from "../read/tokens";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, checkSize, invalid, writeHints } from "./common";

const fields = WireframeMeta.shape;
const metadata = z
  .strictObject({
    enabled: z.boolean().default(true),
    brief: fields.brief.optional(),
    pageKind: fields.pageKind.optional(),
    target: fields.target.strict().optional(),
    libraries: fields.libraries,
    tokenCollections: fields.tokenCollections.nullable(),
    dataset: fields.dataset.nullable(),
  })
  .refine(({ enabled, ...patch }) => enabled || !Object.keys(patch).length)
  .refine(({ dataset }) => !dataset || wireframeDatasetFits(dataset));

const point = { x: z.number(), y: z.number() };
const target = { nodeId: NodeId };
const payloads = {
  template: z.strictObject({
    ...point,
    boardId: BoardId,
    template: z.enum(Object.keys(wireframeTemplates) as TemplateId[]),
    locale: z.enum(SUPPORTED_LOCALES).optional(),
  }),
  component: z.strictObject({ ...point, component: ShapeNode.shape.component.unwrap().strict() }),
  block: z.strictObject({ ...target, semantic: WireframeBlock.nullable() }),
  attribute: z.strictObject({
    ...target,
    name: ComponentAttributeName,
    value: z.string().nullable(),
  }),
  layout: z.strictObject({ ...target, layout: WireframeLayout.strict().nullable() }),
  repeat: z.strictObject({ ...target, repeat: ShapeNode.shape.repeat.unwrap().nullable() }),
  annotation: z.strictObject({ stickyId: NodeId, targetId: NodeId.nullable() }),
  screen: z.strictObject({
    ...target,
    screen: z.strictObject({ key: z.string(), breakpointId: z.string().optional() }).nullable(),
  }),
  breakpoint: z.strictObject({ ...target, breakpointId: z.string() }),
  link: z.strictObject({ connectorId: NodeId, trigger: FlowTrigger }),
};
type Op = keyof typeof payloads;
type Edit = { [K in Op]: { op: K; payload: z.output<(typeof payloads)[K]> } }[Op];
const editInput = z.strictObject({
  projectId: ProjectIdInput,
  sectionId: NodeId.optional(),
  op: z.enum(Object.keys(payloads) as Op[]),
  payload: z.union(Object.values(payloads)),
});
function parseEdit({ op, payload }: z.output<typeof editInput>): Edit {
  const parsed = payloads[op].safeParse(payload);
  if (!parsed.success) throw validationError(parsed.error);
  return { op, payload: parsed.data } as Edit;
}

export function editWireframe(
  project: ProjectDocAccessor,
  sectionId: NodeId | undefined,
  edit: Edit,
  components: Awaited<ReturnType<typeof wireframeComponents>>,
) {
  const { op, payload } = edit;
  if (op === "template") {
    if (sectionId)
      throw invalid(
        "Templates create a new section. Supply boardId in payload instead of sectionId.",
      );
    const labels = (payload.locale === "it" ? it : en).wireframe.starters;
    const id = insertWireframeTemplate(
      project,
      payload.boardId,
      payload.template,
      payload,
      (key) => labels[key],
    );
    if (!id) throw invalid("Cannot insert template");
    return { sectionId: id, nodeIds: [id] };
  }
  if (!sectionId) throw invalid("Supply sectionId");
  const { boardId, nodes } = locateWireframe(project, sectionId);
  function member(id: NodeId) {
    const node = found(nodes.at(id), "Node").y;
    if (wireframeSection(node) !== sectionId) throw invalid("Node outside wireframe section");
    return node;
  }
  const changed = (id: NodeId | undefined, ok = true) => {
    if (!id || !ok) throw invalid("Cannot apply wireframe edit");
    return { sectionId, nodeIds: [id] };
  };
  function definition(ref: BlockReference) {
    const local =
      ref.libraryId === components.projectLibraryId ? ref.libraryId : components.projectId;
    return found(
      resolveBlockComponent(project, local, components.linked, ref).component,
      "Component",
    );
  }
  if (op === "component")
    return changed(
      createComponentBlock(
        project,
        boardId,
        payload,
        payload.component,
        definition(payload.component),
        sectionId,
      ),
    );
  if (op === "annotation") {
    if (payload.targetId) member(payload.targetId);
    else member(payload.stickyId);
    return changed(
      payload.stickyId,
      setAnnotation(project, boardId, payload.stickyId, payload.targetId),
    );
  }
  if (op === "link") {
    const connector = found(nodes.at(payload.connectorId), "Connector").y;
    const start = ConnectorNode.shape.start.safeParse(connector.get("start")).data;
    member(found(start?.nodeId, "Link source"));
    return changed(payload.connectorId, setLinkTrigger(connector, payload.trigger));
  }
  const id = payload.nodeId;
  const node = member(id);
  switch (op) {
    case "block":
      return changed(id, setShapeSemantic(project, boardId, id, payload.semantic));
    case "attribute": {
      const ref = found(
        ShapeNode.shape.component.safeParse(node.get("component")).data,
        "Component reference",
      );
      return changed(id, setBlockAttribute(node, definition(ref), payload.name, payload.value));
    }
    case "layout":
      return changed(
        id,
        setShapeLayout(project, boardId, id, { layout: payload.layout ?? undefined }),
      );
    case "repeat":
      return changed(
        id,
        setShapeLayout(project, boardId, id, { repeat: payload.repeat ?? undefined }),
      );
    case "screen":
      return changed(id, setWireframeScreen(project, boardId, id, payload.screen));
    case "breakpoint":
      return changed(addScreenBreakpoint(project, boardId, id, payload.breakpointId));
  }
}

export function registerWireframeEdits(registry: ToolRegistry, db: Db) {
  registry.register(
    defineTool({
      name: "wireframe.edit",
      title: "Edit a wireframe",
      permission: "write",
      annotations: writeHints(true),
      description:
        "Edit block semantics, component attributes, layout, repetition, annotations, screens or link triggers. Null clears a field. Removing a container releases its children. For template omit sectionId and pass boardId and center x,y in payload to create a section.",
      input: editInput,
      handler: async (input, { session }) => {
        const edit = parseEdit(input);
        const agent = await session(input.projectId);
        if (edit.op === "template" && !edit.payload.locale) {
          const [user] = await db
            .select({ locale: users.locale })
            .from(users)
            .where(eq(users.id, agent.actor.userId));
          if (user && isLocale(user.locale)) edit.payload.locale = user.locale;
        }
        const ids = new Set<string>();
        if (edit.op === "component") {
          checkSize(edit.payload.component);
          ids.add(edit.payload.component.libraryId);
        } else if (edit.op === "attribute" && input.sectionId) {
          const { nodes } = locateWireframe(await agent.project(), input.sectionId);
          const ref = ShapeNode.shape.component.safeParse(
            nodes.at(edit.payload.nodeId)?.y.get("component"),
          ).data;
          if (ref) ids.add(ref.libraryId);
        }
        const components = await wireframeComponents(db, input.projectId, agent.workspaceId, ids);
        return jsonResult(
          await changeProject(db, agent, (root) =>
            editWireframe(root, input.sectionId, edit, components),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "wireframe.update",
      title: "Update wireframe metadata",
      permission: "write",
      annotations: writeHints(true),
      description:
        "Enable a wireframe and patch its brief. Set enabled=false to disable without losing proposals. Null clears dataset or restores all token collections.",
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId,
        sectionId: NodeId,
        metadata,
      }),
      handler: async (
        { projectId, boardId, sectionId, metadata: { enabled, ...patch } },
        { session },
      ) => {
        const agent = await session(projectId);
        if (patch.libraries?.length) {
          const linked = await linkedLibraries(db, projectId, agent.workspaceId);
          for (const id of patch.libraries)
            found(
              linked.find((link) => link.id === id),
              "Linked library",
            );
        }
        const section = await changeProject(db, agent, (root) => {
          const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
          if (!SectionNode.safeParse(nodes.get(sectionId)).success)
            throw invalid("Expected a section");
          if (patch.target)
            found(
              readBreakpointSettings(root).breakpoints.find(
                (b) => b.id === patch.target?.breakpointId,
              ),
              "Breakpoint",
            );
          if (patch.tokenCollections) {
            const { collections } = projectTokens(root);
            for (const id of patch.tokenCollections) found(collections[id], "Collection");
          }
          const { dataset, tokenCollections, ...other } = patch;
          markWireframe(root, boardId, sectionId, enabled);
          if (
            enabled &&
            !updateWireframe(root, boardId, sectionId, {
              ...other,
              ...("dataset" in patch && { dataset: dataset ?? undefined }),
              ...("tokenCollections" in patch && {
                tokenCollections: tokenCollections ?? undefined,
              }),
            })
          )
            throw invalid("Cannot update wireframe");
          return SectionNode.parse(nodes.get(sectionId));
        });
        return jsonResult(section);
      },
    }),
  );
}
