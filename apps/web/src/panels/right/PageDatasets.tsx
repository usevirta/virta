import { renderTemplateReport, templateKeys } from "@virta/render/template";
import {
  Page,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  frameDataset,
  MAX_DATASET_NAME,
  readPageDatasets,
  savePageDatasets,
  setFrameDataset,
  validDatasetName,
  type DatasetValues,
  type PageDataset,
} from "@virta/schema/ops";
import { useId, useMemo, useState } from "react";
import { LivePage } from "../../canvas/frame/LivePage";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import {
  Button,
  cx,
  EmptyState,
  Icon,
  Input,
  Prop,
  Row,
  RowLabel,
  Section,
  Segmented,
  Select,
  Textarea,
  useToast,
} from "../../ui";
import { useLeftPanel } from "../left/left-context";
import "./right.css";

/** The dataset editor of a template page (03 · Template pages), a modal. */
export const DATASETS_PANEL = "template.dataset";
export type DatasetsParams = { pageId: PageId };

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Where the page source lives, or null when the page is gone. */
function readSourceDocId(project: ProjectDocAccessor, pageId: PageId | null): string | null {
  if (pageId === null) return null;
  const parsed = Page.pick({ sourceDocId: true }).safeParse(project.pages.get(pageId));
  return parsed.success ? parsed.data.sourceDocId : null;
}

/** The `{{keys}}` the page `html` uses, live while the page source is open. */
function useTemplateKeys(sourceDocId: string | null): string[] {
  const { source } = usePageSource(sourceDocId);
  const html = source?.text("html") ?? null;
  return useYValue(html, () => templateKeys(html?.toJSON() ?? ""), sameJson) ?? [];
}

/** Whether rendering the page with `values` stops at a template limit (the frame then shows it unfilled). */
function useTemplateLimited(sourceDocId: string | null, values: DatasetValues | null): boolean {
  const { source } = usePageSource(sourceDocId);
  const html = source?.text("html") ?? null;
  const text = useYValue(html, () => html?.toJSON() ?? "") ?? "";
  return useMemo(
    () => values !== null && renderTemplateReport(text, values).limit !== null,
    [text, values],
  );
}

function usePageDatasets(project: ProjectDocAccessor, pageId: PageId | null): PageDataset[] {
  return (
    useYValue(
      project.pages.y,
      () => (pageId === null ? [] : readPageDatasets(project, pageId)),
      sameJson,
    ) ?? []
  );
}

/** A `{{key}}` chip: placeholders are shown as written, never through the i18n interpolation. */
function Placeholder({ name, missing = false }: { name: string; missing?: boolean }) {
  return <code className={cx("pd-ph", missing && "pd-ph--missing")}>{`{{${name}}}`}</code>;
}

type FrameProps = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  readOnly?: boolean;
};

/**
 * Template data of a selected frame (Design tab): which dataset of its page fills the
 * placeholders, and the way to the dataset editor. Shown for pages with placeholders or datasets.
 */
export function FrameTemplateData({ project, boardId, frameId, readOnly = false }: FrameProps) {
  const t = useT("common");
  const id = useId();
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const frame = useYValue(
    node,
    () => {
      const pageId = node?.get("pageId");
      const dataset = node?.get("dataset");
      return {
        pageId: typeof pageId === "string" ? (pageId as PageId) : null,
        dataset: typeof dataset === "string" ? dataset : undefined,
      };
    },
    sameJson,
  );
  const pageId = frame?.pageId ?? null;
  const datasets = usePageDatasets(project, pageId);
  const sourceDocId = useYValue(project.pages.y, () => readSourceDocId(project, pageId)) ?? null;
  const keys = useTemplateKeys(sourceDocId);
  const shown = frameDataset(datasets, frame?.dataset);
  const limited = useTemplateLimited(sourceDocId, shown?.values ?? null);
  if (pageId === null || (datasets.length === 0 && keys.length === 0)) return null;

  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="dataset" size="sm" />
          {t("datasets.section")}
        </span>
      }
      aria-label={t("datasets.section")}
    >
      <Prop label={t("datasets.dataset")} htmlFor={`${id}-dataset`}>
        <Select
          id={`${id}-dataset`}
          size="sm"
          value={shown?.name ?? ""}
          disabled={readOnly || datasets.length === 0}
          onChange={(event) => {
            setFrameDataset(project, boardId, frameId, event.target.value);
          }}
        >
          {shown === null ? <option value="">{t("datasets.none")}</option> : null}
          {datasets.map((dataset) => (
            <option key={dataset.name} value={dataset.name}>
              {dataset.name}
            </option>
          ))}
        </Select>
      </Prop>
      {limited ? (
        <p className="pd-note pd-note--warn" role="alert">
          <Icon name="warning" size="sm" />
          {t("datasets.limit")}
        </p>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        className="fp-link"
        onClick={() => {
          openPanel(DATASETS_PANEL, { pageId } satisfies DatasetsParams);
        }}
      >
        <Icon name="dataset" size="sm" />
        {t("datasets.manage")}
      </Button>
    </Section>
  );
}

/**
 * One dataset being edited: its JSON text is kept as typed until it parses. `original` and
 * `initial` are its name and values when the editor opened (null for a new dataset).
 */
type Draft = {
  key: number;
  original: string | null;
  initial: DatasetValues | null;
  name: string;
  text: string;
};

type Parsed = { values: DatasetValues; error: null } | { values: null; error: "json" | "object" };

function parseValues(text: string): Parsed {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { values: null, error: "json" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { values: null, error: "object" };
  }
  return { values: value as DatasetValues, error: null };
}

const stringify = (values: DatasetValues) => JSON.stringify(values, null, 2);

const hasValue = (values: DatasetValues, key: string) => {
  if (Object.hasOwn(values, key)) {
    const flat = values[key];
    return flat !== undefined && flat !== null && flat !== "";
  }
  let value: unknown = values;
  for (const part of key.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, part)) return false;
    value = (value as Record<string, unknown>)[part];
  }
  return value !== undefined && value !== null && value !== "";
};

/** The value a placeholder reads: a flat `a.b` key first, then the nested path. */
const readValue = (values: DatasetValues, key: string): string => {
  let value: unknown = Object.hasOwn(values, key) ? values[key] : undefined;
  if (value === undefined) {
    value = values;
    for (const part of key.split(".")) {
      if (typeof value !== "object" || value === null || !Object.hasOwn(value, part)) return "";
      value = (value as Record<string, unknown>)[part];
    }
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";
};

/** Writes a placeholder value where it already lives, or along its nested path. */
const writeValue = (values: DatasetValues, key: string, text: string): DatasetValues => {
  if (Object.hasOwn(values, key) || !key.includes(".")) return { ...values, [key]: text };
  const parts = key.split(".");
  const next: Record<string, unknown> = { ...values };
  let node = next;
  for (const part of parts.slice(0, -1)) {
    const child = node[part];
    node[part] =
      typeof child === "object" && child !== null && !Array.isArray(child)
        ? { ...(child as Record<string, unknown>) }
        : {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]!] = text;
  return next;
};

/**
 * The dataset editor (modal `template.dataset`): the page's placeholders, its datasets as JSON
 * (add, rename, edit, delete) and Save, which writes only what changed since the editor opened,
 * as one undo step.
 */
export function PageDatasets({ params, close }: PanelProps<DatasetsParams>) {
  const t = useT("common");
  const id = useId();
  const toast = useToast();
  const panel = useLeftPanel();
  const project = panel?.project ?? null;
  const pageId = params?.pageId ?? null;
  const pageName =
    useYValue(project?.pages.y ?? null, () => {
      const parsed = Page.pick({ name: true }).safeParse(
        pageId === null ? undefined : project?.pages.get(pageId),
      );
      return parsed.success ? parsed.data.name : null;
    }) ?? null;
  const sourceDocId =
    useYValue(project?.pages.y ?? null, () =>
      project ? readSourceDocId(project, pageId) : null,
    ) ?? null;
  const keys = useTemplateKeys(sourceDocId);
  const readOnly = panel?.readOnly ?? true;

  const [drafts, setDrafts] = useState<Draft[]>(() =>
    project && pageId
      ? readPageDatasets(project, pageId).map((dataset, index) => ({
          key: index,
          original: dataset.name,
          initial: dataset.values,
          name: dataset.name,
          text: stringify(dataset.values),
        }))
      : [],
  );
  const [nextKey, setNextKey] = useState(drafts.length);
  const [current, setCurrent] = useState<number | null>(drafts[0]?.key ?? null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [view, setView] = useState<"table" | "json">("table");

  if (!project || pageId === null || pageName === null) {
    return (
      <EmptyState icon="dataset" title={t("datasets.title")}>
        {t("datasets.pageMissing")}
      </EmptyState>
    );
  }

  const draft = drafts.find((entry) => entry.key === current) ?? null;
  const parsed = draft ? parseValues(draft.text) : null;
  const nameError = (entry: Draft): string | null => {
    if (!validDatasetName(entry.name)) return t("datasets.errors.name");
    const taken = drafts.some((other) => other.key !== entry.key && other.name === entry.name);
    return taken ? t("datasets.errors.nameTaken") : null;
  };
  const invalid = drafts.some(
    (entry) => nameError(entry) !== null || parseValues(entry.text).error !== null,
  );
  const missing = parsed?.values ? keys.filter((key) => !hasValue(parsed.values, key)) : [];
  const tableKeys = keys.filter((key) => key !== ".");

  const update = (patch: Partial<Draft>) => {
    setDrafts((list) =>
      list.map((entry) => (entry.key === current ? { ...entry, ...patch } : entry)),
    );
  };
  const add = () => {
    const names = new Set(drafts.map((entry) => entry.name));
    let n = drafts.length + 1;
    while (names.has(t("datasets.newName", { n }))) n += 1;
    const values = Object.fromEntries(keys.filter((key) => key !== ".").map((key) => [key, ""]));
    const entry = {
      key: nextKey,
      original: null,
      initial: null,
      name: t("datasets.newName", { n }),
      text: stringify(values),
    };
    setDrafts((list) => [...list, entry]);
    setNextKey(nextKey + 1);
    setCurrent(entry.key);
  };
  const remove = () => {
    if (!draft) return;
    const rest = drafts.filter((entry) => entry.key !== draft.key);
    const original = draft.original;
    if (original !== null) setRemoved((list) => [...list, original]);
    setDrafts(rest);
    setCurrent(rest[0]?.key ?? null);
  };
  const save = () => {
    if (invalid || readOnly) return;
    // Only what this editor changed since it opened is written: datasets left untouched keep
    // the edits (or the deletion) peers made meanwhile.
    const set: Record<string, DatasetValues> = {};
    const rename: Record<string, string> = {};
    const remove = new Set(removed);
    for (const entry of drafts) {
      const values = parseValues(entry.text).values ?? {};
      if (entry.original !== null && entry.original !== entry.name) {
        rename[entry.original] = entry.name;
        remove.add(entry.original);
      }
      if (entry.original !== entry.name || !sameJson(entry.initial, values)) {
        set[entry.name] = values;
      }
    }
    for (const name of Object.keys(set)) remove.delete(name);
    if (savePageDatasets(project, pageId, { set, remove: [...remove], rename })) {
      toast({ message: t("datasets.saved"), icon: "checkCircle" });
      close();
    }
  };

  return (
    <div className="pd">
      <p className="pd-keys">
        <span className="v-muted">
          {keys.length === 0
            ? t("datasets.noPlaceholders", { name: pageName })
            : t("datasets.placeholders", { name: pageName, count: keys.length })}
        </span>
        {keys.map((key) => (
          <Placeholder key={key} name={key} />
        ))}
      </p>
      <div className="pd-grid">
        <nav className="pd-list" aria-label={t("datasets.list")}>
          <span className="pd-label">{t("datasets.list")}</span>
          {drafts.map((entry) => (
            <Row
              key={entry.key}
              as="button"
              icon="dataset"
              active={entry.key === current}
              aria-current={entry.key === current ? "true" : undefined}
              onClick={() => {
                setCurrent(entry.key);
              }}
            >
              <RowLabel className="v-ellipsis">{entry.name}</RowLabel>
            </Row>
          ))}
          <Button variant="ghost" size="sm" disabled={readOnly} onClick={add}>
            <Icon name="plus" size="sm" />
            {t("datasets.add")}
          </Button>
        </nav>
        <div className="pd-edit">
          {draft && parsed ? (
            <>
              <div className="pd-row">
                <Input
                  className="pd-grow"
                  aria-label={t("datasets.name")}
                  value={draft.name}
                  maxLength={MAX_DATASET_NAME}
                  disabled={readOnly}
                  onChange={(event) => {
                    update({ name: event.target.value });
                  }}
                />
                {tableKeys.length > 0 && parsed.values ? (
                  <Segmented
                    aria-label={t("datasets.view")}
                    value={view}
                    onValueChange={setView}
                    options={[
                      { value: "table", label: t("datasets.table") },
                      { value: "json", label: t("datasets.json") },
                    ]}
                  />
                ) : null}
                <Button
                  icon
                  variant="ghost"
                  className="pd-danger"
                  aria-label={t("datasets.delete")}
                  tip={t("datasets.delete")}
                  disabled={readOnly}
                  onClick={remove}
                >
                  <Icon name="trash" />
                </Button>
              </div>
              {nameError(draft) ? (
                <p className="pd-note pd-note--error" role="alert">
                  <Icon name="error" size="sm" />
                  {nameError(draft)}
                </p>
              ) : null}
              {view === "table" && tableKeys.length > 0 && parsed.values ? (
                <table className="pd-table">
                  <thead>
                    <tr>
                      <th>{t("datasets.key")}</th>
                      <th>{t("datasets.value")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tableKeys.map((key) => (
                      <tr key={key}>
                        <td>
                          <Placeholder name={key} />
                        </td>
                        <td>
                          <Input
                            size="sm"
                            aria-label={`{{${key}}}`}
                            value={readValue(parsed.values, key)}
                            placeholder={t("datasets.missingValue")}
                            readOnly={readOnly}
                            onChange={(event) => {
                              update({
                                text: stringify(writeValue(parsed.values, key, event.target.value)),
                              });
                            }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <>
                  <label className="pd-label" htmlFor={`${id}-values`}>
                    {t("datasets.values")}
                  </label>
                  <Textarea
                    id={`${id}-values`}
                    className="pd-json"
                    spellCheck={false}
                    value={draft.text}
                    readOnly={readOnly}
                    onChange={(event) => {
                      update({ text: event.target.value });
                    }}
                  />
                </>
              )}
              {parsed.error ? (
                <p className="pd-note pd-note--error" role="alert">
                  <Icon name="error" size="sm" />
                  {parsed.error === "json"
                    ? t("datasets.errors.json")
                    : t("datasets.errors.object")}
                </p>
              ) : null}
              {parsed.values && (
                <>
                  <span className="pd-label">{t("datasets.preview", { name: draft.name })}</span>
                  <div className="pd-preview" inert>
                    <LivePage
                      project={project}
                      pageId={pageId}
                      values={parsed.values}
                      width={864}
                      height={320}
                      title={t("datasets.preview", { name: draft.name })}
                    />
                  </div>
                </>
              )}
              {missing.length > 0 ? (
                <p className="pd-note pd-note--warn">
                  <Icon name="warning" size="sm" />
                  <span>
                    {t("datasets.missing")}{" "}
                    {missing.map((key) => (
                      <Placeholder key={key} name={key} missing />
                    ))}
                  </span>
                </p>
              ) : null}
            </>
          ) : (
            <p className="pd-empty">{t("datasets.empty")}</p>
          )}
        </div>
      </div>
      <div className="pd-foot">
        <Button variant="ghost" onClick={close}>
          {t("actions.cancel")}
        </Button>
        <Button variant="primary" disabled={readOnly || invalid} onClick={save}>
          {t("datasets.save")}
        </Button>
      </div>
    </div>
  );
}

definePanel<DatasetsParams>({
  id: DATASETS_PANEL,
  titleKey: "datasets.title",
  icon: "dataset",
  placement: "modal",
  size: "lg",
  component: PageDatasets,
});
