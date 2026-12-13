import {
  createComponent,
  newId,
  type Component,
  type ComponentId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { matches, newComponentTag } from "../../panels/left/components/components-model";
import { openPanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  Layer,
  Search,
  Segmented,
  Select,
  Table,
  Text,
  useToast,
} from "../../ui";
import { defaultPropValue, MAX_PREVIEW_CELLS } from "../components/editor/playground";
import { librariesApi, type Library } from "./libraries-api";
import { allVariantCombos } from "./library-board";
import { LIBRARY_COMPONENT_EDITOR } from "./LibraryComponentPage";
import { LibraryPreview, useLibraryPreviews } from "./LibraryPreview";

const PROP_COLUMNS = ["name", "type", "default", "options"] as const;

type GalleryProps = {
  project: ProjectDocAccessor;
  library: Library;
  canEdit: boolean;
  close: () => void;
};

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const grid = event.currentTarget;
  if (
    !(event.target instanceof HTMLButtonElement) ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return;
  if (!event.key.startsWith("Arrow") && event.key !== "Home" && event.key !== "End") return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  const cards = Array.from(grid.querySelectorAll("button"));
  const index = cards.indexOf(event.target);
  const destinations: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - columns,
    ArrowDown: index + columns,
    Home: 0,
    End: cards.length - 1,
  };
  const next = destinations[event.key];
  if (next === undefined) return;
  event.preventDefault();
  cards[next]?.focus();
}

export function ComponentGallery({ project, library, canEdit, close }: GalleryProps) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const { components, previews } = useLibraryPreviews(project);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [selected, setSelected] = useState<ComponentId | null>(null);
  const current = components.find((c) => c.id === selected);
  const gallery = useRef<HTMLDivElement>(null);
  const last = useRef<ComponentId | null>(null);
  useLayoutEffect(() => {
    if (!current && last.current) {
      const cards = gallery.current?.querySelectorAll<HTMLButtonElement>("button");
      const button = Array.from(cards ?? []).find(
        (card) => card.dataset["component"] === last.current,
      );
      (button ?? cards?.[0])?.focus();
    }
    last.current = current?.id ?? null;
  }, [current]);
  const edit = (componentId: ComponentId) => {
    close();
    openPanel(LIBRARY_COMPONENT_EDITOR, { libraryId: library.id, componentId });
  };
  const create = async () => {
    const id: ComponentId = newId<"ComponentId">();
    setCreating(true);
    try {
      await librariesApi(api).createComponent(library.id, id);
      const result = createComponent(
        project,
        {
          id,
          tag: newComponentTag(library.prefix, new Set(components.map((c) => c.tag))),
          name: t("left.components.newName", { count: components.length + 1 }),
          slots: [{ name: "" }],
        },
        {},
        "user",
      );
      if (result.ok) edit(id);
      else toast({ message: t(`components.editor.errors.${result.error}`), icon: "warning" });
    } catch (error) {
      toast({ message: errorMessage(error), icon: "warning" });
    } finally {
      setCreating(false);
    }
  };

  if (current)
    return (
      <ComponentDetail
        project={project}
        component={current}
        previews={previews}
        onBack={() => setSelected(null)}
        onEdit={canEdit ? () => edit(current.id) : null}
      />
    );

  const add = canEdit ? (
    <Button size="sm" disabled={creating} onClick={() => void create()}>
      <Icon name="plus" />
      {t("left.components.new")}
    </Button>
  ) : null;
  if (!components.length)
    return (
      <EmptyState icon="component" title={t("libraries.components.empty")} action={add}>
        {canEdit ? t("libraries.components.emptyBody") : t("libraries.components.emptyViewer")}
      </EmptyState>
    );

  const categories = [...new Set(components.map((c) => c.category?.trim() ?? ""))].sort((a, b) =>
    a.localeCompare(b),
  );
  const active = category !== null && categories.includes(category) ? category : null;
  const shown = components
    .filter((c) => (active === null || (c.category?.trim() ?? "") === active) && matches(c, query))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <div className="cl-card__row">
        <div>
          <div className="v-title cl-hstack">
            {t("libraries.components.title")}
            <Badge>{shown.length}</Badge>
          </div>
          <Text variant="micro">{t("libraries.components.draftNote")}</Text>
        </div>
        {add}
      </div>
      <div className="cl-gallery-tools">
        <Search
          label={t("left.components.search")}
          placeholder={t("left.components.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select
          aria-label={t("libraries.components.category")}
          value={active === null ? "" : categories.indexOf(active)}
          onChange={(event) => setCategory(categories[event.target.selectedIndex - 1] ?? null)}
        >
          <option value="">{t("libraries.components.all")}</option>
          {categories.map((name, index) => (
            <option key={name} value={index}>
              {name || t("libraryPage.uncategorized")}
            </option>
          ))}
        </Select>
        <Segmented
          aria-label={t("libraries.components.view")}
          value={view}
          onValueChange={setView}
          options={[
            { value: "grid", icon: "layoutGrid", iconOnly: true, label: t("projects.grid") },
            { value: "list", icon: "layoutRow", iconOnly: true, label: t("projects.list") },
          ]}
        />
      </div>
      {shown.length === 0 ? (
        <EmptyState icon="search" title={t("left.components.noMatch.title")}>
          {t("left.components.noMatch.body")}
        </EmptyState>
      ) : (
        <div ref={gallery} className={`cl-gallery cl-gallery--${view}`} onKeyDown={navigate}>
          {shown.map((component) => (
            <div className="v-card cl-component" key={component.id}>
              <LibraryPreview project={project} component={component} previews={previews} />
              <button
                type="button"
                className="cl-component__open"
                title={`${t("libraries.components.open")} ${component.name}`}
                data-component={component.id}
                onClick={() => setSelected(component.id)}
              >
                <span className="cl-component__info">
                  <span className="cl-component__line">
                    <b>{component.name}</b>
                    <Text variant="micro">
                      {component.category?.trim() || t("libraryPage.uncategorized")}
                    </Text>
                  </span>
                  <span className="v-mono">{component.tag}</span>
                </span>
                <span className="cl-component__counts">
                  <Badge>
                    {t("libraryPage.variants", {
                      count: allVariantCombos(component.variants ?? [], 0).total,
                    })}
                  </Badge>
                  <Badge>
                    {t("libraries.components.slots", { count: component.slots.length })}
                  </Badge>
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

type DetailProps = {
  project: ProjectDocAccessor;
  previews: ReturnType<typeof useLibraryPreviews>["previews"];
  component: Component;
  onBack: () => void;
  onEdit: (() => void) | null;
};

function ComponentDetail({ project, previews, component, onBack, onEdit }: DetailProps) {
  const t = useT("common");
  const toast = useToast();
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    back.current?.focus();
    back.current?.scrollIntoView({ block: "start" });
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(component.tag);
      toast({ message: t("assets.copied", { ref: component.tag }), icon: "check" });
    } catch {
      toast({ message: t("assets.copyFailed"), icon: "warning" });
    }
  };
  return (
    <Layer
      className="cl-detail"
      onEscapeKeyDown={(event) => {
        event.preventDefault();
        onBack();
      }}
    >
      <div className="cl-card__row">
        <Button ref={back} size="sm" variant="ghost" onClick={onBack}>
          <Icon name="arrowLeft" />
          {t("libraries.components.back")}
        </Button>
        <div className="cl-hstack" role="group" aria-label={t("libraries.components.actions")}>
          <Button size="sm" onClick={() => void copy()}>
            <Icon name="copy" />
            {t("libraries.components.copy")}
          </Button>
          {onEdit && (
            <Button size="sm" variant="primary" onClick={onEdit}>
              {t("libraries.components.edit")}
            </Button>
          )}
        </div>
      </div>
      <div className="cl-hstack">
        <h3 className="v-title">
          <span className="v-visually-hidden">{t("libraries.components.name")} </span>
          {component.name}
        </h3>
        <span className="v-mono" title={t("libraries.components.tag")}>
          {component.tag}
        </span>
        <Badge>{component.category?.trim() || t("libraryPage.uncategorized")}</Badge>
      </div>
      {component.description && <Text variant="micro">{component.description}</Text>}
      <LibraryPreview project={project} component={component} previews={previews} />
      {component.variants?.length ? (
        <VariantMatrix
          key={JSON.stringify(component.variants)}
          project={project}
          component={component}
          previews={previews}
        />
      ) : (
        <Text variant="micro">
          {t("libraries.components.variants")} · {t("libraries.components.noVariants")}
        </Text>
      )}
      <h4 className="v-title">{t("components.editor.props.title")}</h4>
      {component.props.length ? (
        <div className="cl-scroll">
          <Table className="cl-table" aria-label={t("components.editor.props.title")}>
            <thead>
              <tr>
                {PROP_COLUMNS.map((field) => (
                  <th key={field}>{t(`components.editor.props.${field}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {component.props.map((prop) => (
                <tr key={prop.id ?? prop.name}>
                  <td className="v-mono">{prop.name}</td>
                  <td>{prop.type}</td>
                  <td>{String(defaultPropValue(prop)) || "—"}</td>
                  <td>{prop.options?.join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Text variant="micro">{t("components.editor.props.empty")}</Text>
      )}
      <h4 className="v-title">{t("components.editor.slots.title")}</h4>
      {component.slots.length ? (
        <div className="cl-scroll">
          <Table className="cl-table" aria-label={t("components.editor.slots.title")}>
            <thead>
              <tr>
                <th>{t("components.editor.props.name")}</th>
                <th>{t("components.editor.props.default")}</th>
              </tr>
            </thead>
            <tbody>
              {component.slots.map((slot) => (
                <tr key={slot.id ?? slot.name}>
                  <td className="v-mono">
                    {slot.name || t("components.editor.slots.defaultSlot")}
                  </td>
                  <td>{slot.default || "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Text variant="micro">{t("components.editor.slots.empty")}</Text>
      )}
    </Layer>
  );
}

function VariantMatrix({
  component,
  project,
  previews,
}: Pick<DetailProps, "component" | "project" | "previews">) {
  const t = useT("common");
  const [offset, setOffset] = useState(0);
  const { combos, total } = allVariantCombos(component.variants ?? [], MAX_PREVIEW_CELLS, offset);
  const end = offset + combos.length;
  return (
    <section aria-label={t("libraries.components.variants")}>
      <div className="cl-card__row">
        <h4 className="v-title">{t("libraryPage.variants", { count: total })}</h4>
        {total > MAX_PREVIEW_CELLS && (
          <div className="cl-hstack">
            <Button
              size="sm"
              icon
              aria-label={t("libraries.components.previous")}
              disabled={!offset}
              onClick={() => setOffset(offset - MAX_PREVIEW_CELLS)}
            >
              <Icon name="chevL" />
            </Button>
            <span aria-live="polite">{`${offset + 1}–${end} / ${total}`}</span>
            <Button
              size="sm"
              icon
              aria-label={t("libraries.components.next")}
              disabled={end >= total}
              onClick={() => setOffset(end)}
            >
              <Icon name="chevR" />
            </Button>
          </div>
        )}
      </div>
      <div className="cl-gallery cl-matrix">
        {combos.map((combo, index) => (
          <figure key={offset + index}>
            <LibraryPreview
              component={component}
              project={project}
              combo={combo}
              previews={previews}
            />
            <figcaption className="v-mono">
              {Object.entries(combo)
                .map(([name, value]) => `${name}=${value}`)
                .join(" · ")}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
