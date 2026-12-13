import {
  can,
  type CollectionId,
  type Mode,
  type ProjectDocAccessor,
  type VariableType,
} from "@virta/schema";
import {
  addMode,
  createVariable,
  deleteMode,
  indexVariables,
  mergeTokenSets,
  renameMode,
  setDefaultMode,
} from "@virta/tokens";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { linkedTokenSets, useLinkedLibraries } from "../../canvas/frame/linked-libraries";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { BoardPreviewSwitch } from "../../panels/right/FrameModes";
import { definePanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  Menu,
  Modal,
  Row,
  RowCaret,
  RowLabel,
  Search,
  Segmented,
  Table,
} from "../../ui";
import { CollectionsList } from "./CollectionsList";
import {
  EditorContext,
  useEditor,
  type EditorValue,
  type ForceDelete,
  type RunOptions,
} from "./editor-context";
import { ImportExportMenu } from "./ImportExport";
import { EffectStyleEditor } from "./styles/EffectStyleEditor";
import { GridStyleEditor } from "./styles/GridStyleEditor";
import { TextStyleEditor } from "./styles/TextStyleEditor";
import {
  buildRows,
  describeFailure,
  freshVariableName,
  groupOf,
  rowOffsets,
  VARIABLE_TYPES,
  VIRTUALIZE_ABOVE,
  visibleRange,
} from "./token-model";
import { TOKENS_PANEL } from "./tokens-panel";
import { useTokenSet } from "./use-token-set";
import { VariableRow } from "./VariableRow";
import "./tokens.css";

type Props = { projectId?: string; project: ProjectDocAccessor; readOnly: boolean };

const VIEWS = ["variables", "text", "effects", "grid"] as const;
type View = (typeof VIEWS)[number];

/** Scroll position and height of the element the table scrolls in, tracked for row windowing. */
function useViewport() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [state, setState] = useState({ scrollTop: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      setState((previous) =>
        previous.height === element.clientHeight
          ? previous
          : { ...previous, height: element.clientHeight },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  const onScroll = useCallback(() => {
    if (element) setState((previous) => ({ ...previous, scrollTop: element.scrollTop }));
  }, [element]);
  const scrollTo = useCallback(
    (top: number) => {
      element?.scrollTo({ top });
    },
    [element],
  );
  return { setElement, onScroll, scrollTo, scrollTop: state.scrollTop, height: state.height };
}

function ModeHeader({
  collectionId,
  mode,
  isDefault,
  onlyMode,
}: {
  collectionId: CollectionId;
  mode: Mode;
  isDefault: boolean;
  onlyMode: boolean;
}) {
  const t = useT("tokens");
  const { project, readOnly, run } = useEditor();
  return (
    <th className="tk-modecol" scope="col">
      <div className="tk-modecol__in">
        {readOnly ? (
          <span>{mode.name}</span>
        ) : (
          <input
            key={mode.name}
            className="tk-input tk-modename"
            aria-label={t("modes.rename", { name: mode.name })}
            defaultValue={mode.name}
            spellCheck={false}
            onBlur={(event) => {
              const next = event.target.value.trim();
              if (next === "" || next === mode.name) {
                event.target.value = mode.name;
                return;
              }
              run(() => {
                renameMode(project, collectionId, mode.id, next, "user");
              });
            }}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        )}
        {isDefault ? <Badge tone="accent">{t("modes.default")}</Badge> : null}
        {readOnly ? null : (
          <Menu
            aria-label={t("modes.actions", { name: mode.name })}
            placement="bottom-end"
            trigger={
              <Button
                icon
                variant="ghost"
                size="sm"
                aria-label={t("modes.actions", { name: mode.name })}
              >
                <Icon name="more" />
              </Button>
            }
            items={[
              {
                label: t("modes.makeDefault"),
                icon: "check",
                disabled: isDefault,
                onSelect: () => {
                  run(() => {
                    setDefaultMode(project, collectionId, mode.id, "user");
                  });
                },
              },
              {
                label: t("modes.delete"),
                icon: "trash",
                danger: true,
                disabled: onlyMode,
                onSelect: () => {
                  run(() => {
                    deleteMode(project, collectionId, mode.id, "user");
                  });
                },
              },
            ]}
          />
        )}
      </div>
    </th>
  );
}

/** The variables table: collections, modes as columns, rows grouped by path, inline editing. */
export function TokensEditorView({ projectId, project, readOnly }: Props) {
  const t = useT("tokens");
  const tokens = useTokenSet(project);
  // Linked libraries' tokens (M5-14): read-only here, and alias targets of project variables.
  const linked = linkedTokenSets(useLinkedLibraries(project));
  const all = useMemo(
    () =>
      mergeTokenSets(
        tokens,
        linked.map((library) => library.tokens),
      ),
    [tokens, linked],
  );
  const index = useMemo(() => indexVariables(all), [all]);
  const collections = useMemo(() => Object.values(tokens.collections), [tokens]);
  // Each library collection as merged (the project's entries win on a shared id).
  const libraryCollections = useMemo(() => {
    const seen = new Set<string>(Object.keys(tokens.collections));
    return linked.flatMap((library) =>
      Object.keys(library.tokens.collections).flatMap((id) => {
        const collection = all.collections[id as CollectionId];
        if (seen.has(id) || !collection) return [];
        seen.add(id);
        return [{ collection, library: library.name }];
      }),
    );
  }, [tokens, linked, all]);
  const [chosen, setChosen] = useState<CollectionId | undefined>(undefined);
  const fromLibrary = libraryCollections.find((entry) => entry.collection.id === chosen);
  const collection =
    collections.find((candidate) => candidate.id === chosen) ??
    fromLibrary?.collection ??
    collections[0] ??
    undefined;
  // A library's collection reads like the project's, without any edit.
  const tableReadOnly = readOnly || fromLibrary !== undefined;
  const [view, setView] = useState<View>("variables");
  const [query, setQuery] = useState("");
  const [collapsedByCollection, setCollapsed] = useState<Record<string, ReadonlySet<string>>>({});
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const [forceDelete, setForceDelete] = useState<{ op: ForceDelete; count: number } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const { setElement, onScroll, scrollTo, scrollTop, height } = useViewport();

  const fail = useCallback((key: string) => {
    setFailureKey(key);
  }, []);
  const run = useCallback(
    (op: () => void, options?: RunOptions) => {
      // Viewers cannot edit: every write goes through here, so the controls are not the only guard.
      if (readOnly) return false;
      try {
        op();
        setFailureKey(null);
        return true;
      } catch (error) {
        const failure = describeFailure(error);
        if (failure.kind === "dependents" && options?.onDependents) {
          setForceDelete({
            op: options.onDependents(failure.dependents),
            count: failure.dependents.variables.length + failure.dependents.styles.length,
          });
          setFailureKey(null);
        } else {
          setFailureKey(failure.kind === "message" ? failure.key : "unknown");
        }
        return false;
      }
    },
    [readOnly],
  );

  const value = useMemo<EditorValue>(
    () => ({ project, tokens, all, linked, index, readOnly, run, fail }),
    [project, tokens, all, linked, index, readOnly, run, fail],
  );
  const tableValue = useMemo<EditorValue>(
    () => (fromLibrary ? { ...value, readOnly: true, run: () => false } : value),
    [value, fromLibrary],
  );

  const collapsed = useMemo(
    () =>
      collection ? (collapsedByCollection[collection.id] ?? new Set<string>()) : new Set<string>(),
    [collapsedByCollection, collection],
  );
  const rows = useMemo(
    () => (collection ? buildRows(collection, query, collapsed) : []),
    [collection, query, collapsed],
  );
  const total = collection ? Object.keys(collection.variables).length : 0;
  const virtual = total > VIRTUALIZE_ABOVE;
  const offsets = useMemo(() => rowOffsets(rows), [rows]);
  const range = virtual ? visibleRange(offsets, scrollTop, height) : { start: 0, end: rows.length };
  const topSpace = offsets[range.start] ?? 0;
  const bottomSpace = (offsets[rows.length] ?? 0) - (offsets[range.end] ?? 0);

  // A new variable scrolls into view (windowed rows may not be mounted yet) and takes focus.
  useEffect(() => {
    if (!focusId || !virtual) return;
    const at = rows.findIndex((row) => row.key === focusId);
    if (at >= 0) scrollTo(Math.max(0, (offsets[at] ?? 0) - 80));
  }, [focusId, virtual, rows, offsets, scrollTo]);

  const toggleGroup = (path: string) => {
    if (!collection) return;
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setCollapsed((previous) => ({ ...previous, [collection.id]: next }));
  };

  const addVariable = (type: VariableType) => {
    if (!collection) return;
    const lastGroup = groupOf(
      Object.values(collection.variables)
        .map((variable) => variable.name)
        .sort()
        .at(-1) ?? "",
    );
    const name = freshVariableName(collection, lastGroup);
    run(() => {
      const created = createVariable(project, collection.id, { name, type }, "user");
      setFocusId(created.id);
      if (lastGroup !== "") {
        setCollapsed((previous) => {
          const open = new Set<string>(previous[collection.id]);
          open.delete(lastGroup);
          return { ...previous, [collection.id]: open };
        });
      }
    });
  };

  const addModeToCollection = () => {
    if (!collection) return;
    const taken = new Set(collection.modes.map((mode) => mode.name.toLowerCase()));
    let n = collection.modes.length + 1;
    while (taken.has(t("modes.defaultName", { n }).toLowerCase())) n += 1;
    run(() => {
      addMode(project, collection.id, t("modes.defaultName", { n }), "user");
    });
  };

  const columns = (collection?.modes.length ?? 0) + 2;

  const topBar = (
    <div className="tk-top">
      <Segmented
        aria-label={t("tabs.label")}
        value={view}
        onValueChange={setView}
        options={VIEWS.map((value) => ({ value, label: t(`tabs.${value}`) }))}
      />
      <BoardPreviewSwitch project={project} />
      {view === "variables" && collections.length > 0 ? (
        <Search
          className="tk-search"
          label={t("search.label")}
          placeholder={t("search.placeholder")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      ) : null}
      {readOnly ? (
        <Badge className="tk-readonly">
          <Icon name="lock" size="sm" />
          {t("readOnly")}
        </Badge>
      ) : null}
      <ImportExportMenu projectId={projectId} collection={collection} />
    </div>
  );

  const alert = failureKey ? (
    <div className="tk-alert" role="alert">
      <Icon name="error" size="sm" />
      <span>{t(`errors.${failureKey}`)}</span>
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label={t("dismiss")}
        onClick={() => {
          setFailureKey(null);
        }}
      >
        <Icon name="close" size="sm" />
      </Button>
    </div>
  ) : null;

  let body;
  if (view !== "variables") {
    body = (
      <div className="tk-grid tk-grid--full v-scroll">
        {view === "text" ? <TextStyleEditor /> : null}
        {view === "effects" ? <EffectStyleEditor /> : null}
        {view === "grid" ? <GridStyleEditor /> : null}
      </div>
    );
  } else if (collections.length === 0 && libraryCollections.length === 0) {
    body = (
      <>
        <CollectionsList
          collections={collections}
          linked={libraryCollections}
          selectedId={undefined}
          onSelect={setChosen}
        />
        <EmptyState icon="variable" title={t("empty.title")} className="tk-empty">
          {readOnly ? t("empty.readOnly") : t("empty.body")}
        </EmptyState>
      </>
    );
  } else {
    body = (
      <>
        <CollectionsList
          collections={collections}
          linked={libraryCollections}
          selectedId={collection?.id}
          onSelect={(id) => {
            setChosen(id);
            setQuery("");
          }}
        />
        <section className="tk-main" aria-label={collection?.name}>
          {fromLibrary ? (
            <div className="tk-libnote">
              <Badge>
                <Icon name="lock" size="sm" />
                {t("library.readOnly", { library: fromLibrary.library })}
              </Badge>
              <span className="v-micro">{t("library.note")}</span>
            </div>
          ) : null}
          <EditorContext value={tableValue}>
            <div className="tk-grid v-scroll" ref={setElement} onScroll={onScroll}>
              {collection ? (
                <Table
                  className="tk-table"
                  aria-label={collection.name}
                  aria-rowcount={rows.length}
                >
                  <thead>
                    <tr>
                      <th className="tk-namecol" scope="col">
                        {t("columns.name")}
                      </th>
                      {collection.modes.map((mode) => (
                        <ModeHeader
                          key={mode.id}
                          collectionId={collection.id}
                          mode={mode}
                          isDefault={mode.id === collection.defaultModeId}
                          onlyMode={collection.modes.length === 1}
                        />
                      ))}
                      <th className="tk-addmode" scope="col">
                        {tableReadOnly ? null : (
                          <Button
                            icon
                            variant="ghost"
                            size="sm"
                            aria-label={t("modes.add")}
                            tip={t("modes.add")}
                            onClick={addModeToCollection}
                          >
                            <Icon name="plus" />
                          </Button>
                        )}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {topSpace > 0 ? (
                      <tr className="tk-spacer" aria-hidden="true">
                        <td colSpan={columns} style={{ height: topSpace }} />
                      </tr>
                    ) : null}
                    {rows.slice(range.start, range.end).map((row) =>
                      row.kind === "group" ? (
                        <tr key={row.key} className="is-group">
                          <td colSpan={columns}>
                            <Row
                              as="button"
                              className="tk-group"
                              aria-expanded={!row.collapsed}
                              aria-label={t("group.toggle", { name: row.path })}
                              onClick={() => {
                                toggleGroup(row.path);
                              }}
                            >
                              <RowCaret open={!row.collapsed} />
                              <Icon name="folder" size="sm" />
                              <RowLabel>{row.path}</RowLabel>
                              <Badge count>{row.count}</Badge>
                            </Row>
                          </td>
                        </tr>
                      ) : (
                        <VariableRow
                          key={row.key}
                          collection={collection}
                          variable={row.variable}
                          group={row.group}
                          leaf={row.leaf}
                          focusName={row.key === focusId}
                        />
                      ),
                    )}
                    {bottomSpace > 0 ? (
                      <tr className="tk-spacer" aria-hidden="true">
                        <td colSpan={columns} style={{ height: bottomSpace }} />
                      </tr>
                    ) : null}
                  </tbody>
                </Table>
              ) : null}
              {tableReadOnly || !collection ? null : (
                <Menu
                  aria-label={t("variable.create")}
                  placement="top-start"
                  trigger={
                    <Row as="button" icon="plus" className="tk-addrow">
                      <RowLabel>{t("variable.create")}</RowLabel>
                    </Row>
                  }
                  items={VARIABLE_TYPES.map((type) => ({
                    label: t(`types.${type}`),
                    onSelect: () => {
                      addVariable(type);
                    },
                  }))}
                />
              )}
              {rows.length === 0 && collection ? (
                <p className="tk-none">
                  {query.trim() === "" ? t("variable.none") : t("search.none")}
                </p>
              ) : null}
            </div>
          </EditorContext>
        </section>
      </>
    );
  }

  return (
    <EditorContext value={value}>
      <div className="tk" data-read-only={readOnly ? "true" : undefined}>
        {topBar}
        {alert}
        <div className="tk-body">{body}</div>
      </div>
      <Modal
        open={forceDelete !== null}
        onOpenChange={(open) => {
          if (!open) setForceDelete(null);
        }}
        size="sm"
        title={t("force.title")}
        description={
          forceDelete
            ? t("force.body", { name: forceDelete.op.name, count: forceDelete.count })
            : ""
        }
        footer={
          <>
            <Button
              onClick={() => {
                setForceDelete(null);
              }}
            >
              {t("force.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const pending = forceDelete;
                setForceDelete(null);
                pending?.op.force();
              }}
            >
              {t("force.confirm")}
            </Button>
          </>
        }
      >
        <p className="v-muted">{t("force.detail")}</p>
      </Modal>
    </EditorContext>
  );
}

/** The panel: reads the project and the viewer's role from the editor. */
function TokensEditor() {
  const panel = useLeftPanel();
  if (!panel) return null;
  const readOnly = panel.readOnly || !can(panel.pageOps.role, "editProject");
  return (
    <TokensEditorView
      projectId={panel.pageOps.projectId}
      project={panel.project}
      readOnly={readOnly}
    />
  );
}

definePanel({
  id: TOKENS_PANEL,
  titleKey: "tokensEditor.title",
  icon: "token",
  placement: "drawer",
  size: "xl",
  component: TokensEditor,
});
