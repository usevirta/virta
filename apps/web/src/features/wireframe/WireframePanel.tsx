import {
  LibraryId,
  PageKind,
  WireframeMeta,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  buildWireframeReadModel,
  type WfNode,
  markWireframe,
  readBreakpointSettings,
  readWireframe,
  sameBreakpointSettings,
  wireframeDatasetFits,
  updateWireframe,
} from "@virta/schema/ops";
import { lazy, Suspense, useRef, useState } from "react";
import { useLinkedLibraries } from "../../canvas/frame/linked-libraries";
import { useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Chip,
  useToast,
  Checkbox,
  Icon,
  Prop,
  Segmented,
  Select,
  Spacer,
  Textarea,
  Toggle,
} from "../../ui";
import { AGENTS_ACCESS_PANEL } from "../settings/ApiTokens";
import { openComparison } from "./CompareView";
import "./wireframe.css";

const PasteHtmlDialog = lazy(() =>
  import("./PasteHtmlDialog").then((m) => ({ default: m.PasteHtmlDialog })),
);

const METRICS = ["screens", "sketches", "blocks", "links", "placeholders"] as const;

type Target = { boardId: BoardId; nodeId: NodeId };
type Props = Target & { project: ProjectDocAccessor; readOnly: boolean };
export const openBrief = (target: Target) => openPanel("wireframe.section", target);

function toggle<T>(values: T[], id: T) {
  return values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
}

function Dataset({
  value,
  disabled,
  save,
}: {
  value: WireframeMeta["dataset"];
  disabled: boolean;
  save: (value: WireframeMeta["dataset"]) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<"invalid" | "tooLarge" | null>(null);
  const label = t("wireframe.dataset");
  return (
    <div className="wf-field">
      <span>{label}</span>
      <Textarea
        aria-label={label}
        className="wf-json"
        rows={5}
        spellCheck={false}
        readOnly={disabled}
        aria-invalid={!!error}
        value={draft ?? JSON.stringify(value ?? {}, null, 2)}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          try {
            const parsed = WireframeMeta.shape.dataset.parse(
              text.trim() ? JSON.parse(text) : undefined,
            );
            if (parsed && !wireframeDatasetFits(parsed)) {
              setError("tooLarge");
              return;
            }
            save(parsed);
            setError(null);
          } catch {
            setError("invalid");
          }
        }}
        onBlur={() => {
          if (!error) setDraft(null);
        }}
      />
      {error ? (
        <span role="status">
          {error === "tooLarge" ? t("wireframe.tooLarge") : t("wireframe.invalid")}
        </span>
      ) : null}
    </div>
  );
}

function PagePhase({ project, pageId }: { project: ProjectDocAccessor; pageId: PageId }) {
  const t = useT();
  const detached = useYValue(
    project.pages.y,
    () => project.pages.at(pageId)?.get("origin")?.detached,
  );
  if (detached === undefined) return null;
  return (
    <Badge tone={detached ? "warning" : "accent"}>
      {detached ? t("wireframe.htmlPhase") : t("wireframe.linkedPhase")}
    </Badge>
  );
}

function Proposals({
  project,
  boardId,
  proposals,
  close,
}: {
  project: ProjectDocAccessor;
  boardId: BoardId;
  proposals: WireframeMeta["proposals"];
  close: () => void;
}) {
  const t = useT();
  const panel = useLeftPanel();
  const nodes = project.boards.at(boardId)?.record("nodes");
  const frames = useYValue(
    proposals.length ? (nodes?.y ?? null) : null,
    () => {
      const result: { id: NodeId; pageId: string; width: number }[] = [];
      for (const id of nodes?.ids() ?? []) {
        const node = nodes?.at(id)?.y;
        if (node?.get("type") !== "frame") continue;
        const pageId = node.get("pageId"),
          width = node.get("w");
        if (typeof pageId === "string" && typeof width === "number")
          result.push({ id, pageId, width });
      }
      return result;
    },
    (a, b) =>
      a.length === b.length &&
      a.every(
        (entry, i) =>
          entry.id === b[i]?.id && entry.pageId === b[i]?.pageId && entry.width === b[i]?.width,
      ),
  );
  return (
    <div className="wf-field">
      {!proposals.length ? <p className="wf-empty">{t("wireframe.empty")}</p> : null}
      {proposals.map((proposal) => (
        <div className="wf-proposal" data-status={proposal.status} key={proposal.id}>
          <span className="wf-letter">{proposal.label}</span>
          <div className="wf-proposal-body">
            <b>{t("wireframe.proposalLabel", { label: proposal.label })}</b>
            {proposal.pages.map((page) => {
              const matches = frames?.filter((frame) => frame.pageId === page.pageId);
              return (
                <div className="wf-row" key={page.pageId}>
                  {matches?.length ? (
                    matches.map((frame) => (
                      <Button
                        key={frame.id}
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          close();
                          if (panel?.reveal) panel.reveal({ boardId, nodeId: frame.id });
                          else panel?.selection.set([frame.id]);
                        }}
                      >
                        <Icon name="frame" size="sm" />
                        {page.screenKey} {frame.width}
                      </Button>
                    ))
                  ) : (
                    <span>{page.screenKey}</span>
                  )}
                  <PagePhase project={project} pageId={page.pageId} />
                </div>
              );
            })}
          </div>
          <Badge
            tone={
              proposal.status === "adopted"
                ? "success"
                : proposal.status === "active"
                  ? "accent"
                  : undefined
            }
          >
            {t(`wireframe.status.${proposal.status}`)}
          </Badge>
        </div>
      ))}
    </div>
  );
}

function readSummary(project: ProjectDocAccessor, boardId: BoardId, nodeId: NodeId) {
  try {
    const model = buildWireframeReadModel(project, nodeId, { boardId, collections: {} });
    const keys = new Set<string>();
    let blocks = 0;
    let sketches = 0;
    function visit(node: WfNode) {
      if (node.kind === "block") blocks++;
      node.placeholders?.forEach((key) => keys.add(key));
      node.children?.forEach(visit);
    }
    const screens = model.screens.map((screen) => ({
      key: screen.key,
      breakpoints: screen.sketches.map(({ root, breakpointId }) => {
        sketches++;
        visit(root);
        return breakpointId;
      }),
    }));
    return {
      screens,
      counts: {
        screens: screens.length,
        sketches,
        blocks,
        links: model.links.length,
        placeholders: keys.size,
      },
    };
  } catch {
    return null;
  }
}

export function WireframePanel({
  project,
  boardId,
  nodeId,
  readOnly,
  close,
}: Props & { close?: () => void }) {
  const t = useT();
  const panel = useLeftPanel();
  const toast = useToast();
  const board = project.boards.at(boardId);
  const node = board?.record("nodes")?.at(nodeId)?.y ?? null;
  const pasteButton = useRef<HTMLButtonElement>(null);
  const [paste, setPaste] = useState(false);
  const enabled = useYValue(node, () => node?.get("role") === "wireframe");
  const meta = useYValue(
    node,
    () => (node ? readWireframe(node) : undefined),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const name = useYValue(node, () => node?.get("name"));
  const settings = useYValue(
    project.meta.y,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  );
  const summary = useYValue(
    close && enabled ? (board?.y ?? null) : null,
    () => readSummary(project, boardId, nodeId),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const args = { projectId: panel?.pageOps.projectId, boardId, sectionId: nodeId };
  const call = JSON.stringify({ name: "wireframe.read", arguments: args }, null, 2);
  const prompt =
    summary && meta
      ? t("wireframe.prompt", {
          args: JSON.stringify(args),
          name: typeof name === "string" ? name : "",
          kind: meta.pageKind,
          screens: summary.screens.map((s) => s.key).join(", "),
        })
      : "";
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: t("apiTokens.copied"), icon: "check" });
    } catch {
      toast({ message: t("apiTokens.copyFailed"), icon: "warning" });
    }
  }
  const { tokens } = useTokenSheet(project);
  const linked = useLinkedLibraries(project);
  const collections = Object.values(tokens.collections);
  const selected = meta?.tokenCollections ?? collections.map((c) => c.id);
  const save = (patch: Parameters<typeof updateWireframe>[3]) =>
    !readOnly && updateWireframe(project, boardId, nodeId, patch);
  const label = t("wireframe.section");
  if (!node || !settings) return null;
  return (
    <div className={close ? "wf-stack wf-drawer" : "wf-stack"}>
      {close ? (
        <div className="wf-row wf-top">
          <Badge tone="accent">
            <Icon name="wireframe" size="sm" />
            {typeof name === "string" ? name : label}
          </Badge>
          <Spacer />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              close();
              if (panel?.reveal) panel.reveal({ boardId, nodeId });
              else panel?.selection.set([nodeId]);
            }}
          >
            <Icon name="target" />
            {t("wireframe.show")}
          </Button>
        </div>
      ) : null}
      <Prop label={label}>
        <Toggle
          label={label}
          checked={!!enabled}
          disabled={readOnly}
          onChange={(event) => markWireframe(project, boardId, nodeId, event.target.checked)}
        />
      </Prop>
      {enabled && meta ? (
        <>
          {close && (
            <div className="wf-box">
              <div className="wf-row">
                <b>{t("wireframe.readTitle")}</b>
                <Spacer />
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!args.projectId}
                  onClick={() => void copy(call)}
                >
                  <Icon name="copy" />
                  {t("wireframe.copyRead")}
                </Button>
              </div>
              {summary ? (
                <>
                  <div className="wf-row wf-stats" aria-live="polite">
                    {METRICS.map((key) => (
                      <span key={key}>
                        <b>{summary.counts[key]}</b>{" "}
                        {t(`wireframe.counts.${key}`, { count: summary.counts[key] })}
                      </span>
                    ))}
                  </div>
                  <div className="wf-row">
                    {summary.screens.map((screen) => (
                      <Chip key={screen.key}>
                        <span className="v-mono">{screen.key}</span>
                        {screen.breakpoints.map((id) => {
                          const bp = settings.breakpoints.find((b) => b.id === id);
                          const title = bp ? `${bp.name} · ${bp.width}` : t("wireframe.missing");
                          return (
                            <span key={id} role="img" aria-label={title} title={title}>
                              <Icon
                                name={!bp ? "frame" : bp.width < 768 ? "mobile" : "desktop"}
                                size="sm"
                              />
                            </span>
                          );
                        })}
                      </Chip>
                    ))}
                  </div>
                </>
              ) : (
                <span role="alert">{t("wireframe.unreadable")}</span>
              )}
            </div>
          )}
          <div className="wf-field">
            <span>{t("wireframe.target")}</span>
            {settings.breakpoints.length <= 3 &&
            settings.breakpoints.some((bp) => bp.id === meta.target.breakpointId) ? (
              <Segmented
                block
                aria-label={t("wireframe.target")}
                disabled={readOnly}
                value={meta.target.breakpointId}
                options={settings.breakpoints.map((bp) => ({
                  value: bp.id,
                  label: `${bp.name} · ${bp.width}`,
                }))}
                onValueChange={(breakpointId) => save({ target: { breakpointId } })}
              />
            ) : (
              <Select
                aria-label={t("wireframe.target")}
                value={meta.target.breakpointId}
                disabled={readOnly}
                onChange={(event) => save({ target: { breakpointId: event.target.value } })}
              >
                {!settings.breakpoints.some((bp) => bp.id === meta.target.breakpointId) ? (
                  <option disabled value={meta.target.breakpointId}>
                    {t("wireframe.missing")}
                  </option>
                ) : null}
                {settings.breakpoints.map((bp) => (
                  <option key={bp.id} value={bp.id}>
                    {bp.name} · {bp.width}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <div className="wf-field">
            <span>{t("wireframe.kind")}</span>
            <Segmented
              block
              aria-label={t("wireframe.kind")}
              disabled={readOnly}
              value={meta.pageKind}
              options={PageKind.options.map((value) => ({
                value,
                label: t(`wireframe.kinds.${value}`),
              }))}
              onValueChange={(pageKind) => save({ pageKind })}
            />
          </div>
          <div className="wf-field">
            <span>{t("wireframe.brief")}</span>
            <Textarea
              aria-label={t("wireframe.brief")}
              rows={close ? 6 : 3}
              placeholder={t("wireframe.hint")}
              readOnly={readOnly}
              value={meta.brief}
              onChange={(event) => save({ brief: event.target.value })}
            />
          </div>
          {close ? (
            <>
              <div className="wf-field">
                <span>{t("wireframe.collections")}</span>
                <div className="wf-row">
                  <Checkbox
                    disabled={readOnly}
                    checked={meta.tokenCollections === undefined}
                    onChange={(event) =>
                      save({ tokenCollections: event.target.checked ? undefined : [] })
                    }
                  >
                    {t("wireframe.all")}
                  </Checkbox>
                  {collections.map((c) => (
                    <Checkbox
                      key={c.id}
                      disabled={readOnly}
                      checked={selected.includes(c.id)}
                      onChange={() => save({ tokenCollections: toggle(selected, c.id) })}
                    >
                      {c.name}
                    </Checkbox>
                  ))}
                </div>
              </div>
              <div className="wf-field">
                <span>{t("wireframe.libraries")}</span>
                <div className="wf-row">
                  {!linked.tokens.length ? t("wireframe.noLibraries") : null}
                  {linked.tokens.map((lib) => {
                    const id = LibraryId.safeParse(lib.libraryId).data;
                    return id ? (
                      <Checkbox
                        key={id}
                        disabled={readOnly}
                        checked={meta.libraries?.includes(id) ?? false}
                        onChange={() => save({ libraries: toggle(meta.libraries ?? [], id) })}
                      >
                        {lib.name}
                      </Checkbox>
                    ) : null;
                  })}
                </div>
              </div>
              <Dataset
                value={meta.dataset}
                disabled={readOnly}
                save={(dataset) => save({ dataset })}
              />
              <div className="wf-box wf-agent">
                <div className="wf-agent__text">
                  <Icon name="spark" />
                  <span>
                    <b>{t("wireframe.generation")}</b> {t("wireframe.generationHint")}
                  </span>
                </div>
                {panel?.workspaceId && (
                  <Button
                    size="sm"
                    onClick={() =>
                      openPanel(AGENTS_ACCESS_PANEL.id, { workspaceId: panel.workspaceId })
                    }
                  >
                    {t("wireframe.access")}
                  </Button>
                )}
                {prompt && args.projectId && (
                  <>
                    <b>{t("wireframe.ask")}</b>
                    <div className="wf-prompt">
                      <code title={prompt}>{prompt}</code>
                      <Button
                        size="sm"
                        variant="soft"
                        aria-label={t("wireframe.copyPrompt")}
                        tip={t("wireframe.copyPrompt")}
                        onClick={() => void copy(prompt)}
                      >
                        <Icon name="copy" />
                        {t("apiTokens.copy")}
                      </Button>
                    </div>
                  </>
                )}
              </div>
              <div className="wf-row wf-proposals-head">
                <h3 className="wf-h">{t("wireframe.proposals")}</h3>
                {meta.proposals.length > 0 && (
                  <Button
                    size="sm"
                    onClick={() => {
                      close();
                      openComparison({ boardId, nodeId });
                    }}
                  >
                    <Icon name="layoutCol" size="sm" />
                    {t("wireframe.compare")}
                  </Button>
                )}
                {!readOnly ? (
                  <Button
                    size="sm"
                    ref={pasteButton}
                    active={paste}
                    aria-expanded={paste}
                    onClick={() => setPaste(!paste)}
                  >
                    <Icon name="code" size="sm" />
                    {t("wireframe.paste.title")}
                  </Button>
                ) : null}
              </div>
              {!readOnly && paste ? (
                <Suspense fallback={t("code.loading")}>
                  <PasteHtmlDialog
                    sectionId={nodeId}
                    boardId={boardId}
                    meta={meta}
                    close={() => {
                      setPaste(false);
                      pasteButton.current?.focus();
                    }}
                  />
                </Suspense>
              ) : null}
              <Proposals
                project={project}
                boardId={boardId}
                proposals={meta.proposals}
                close={close}
              />
            </>
          ) : (
            <Button block onClick={() => openBrief({ boardId, nodeId })}>
              <Icon name="wireframe" />
              {t("wireframe.title")}
            </Button>
          )}
        </>
      ) : null}
    </div>
  );
}

definePanel<Target>({
  id: "wireframe.section",
  titleKey: "wireframe.title",
  icon: "wireframe",
  placement: "drawer",
  size: "lg",
  component: function BriefDrawer({ params, close }) {
    const panel = useLeftPanel();
    return panel && params ? (
      <WireframePanel
        key={params.nodeId}
        {...params}
        project={panel.project}
        readOnly={panel.readOnly}
        close={close}
      />
    ) : null;
  },
});
