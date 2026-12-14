import {
  FrameNode,
  Page,
  PageKind,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  addPageMetaTag,
  MAX_PAGE_META_TAGS,
  removePageMetaTag,
  renamePage,
  setPageAllowFrames,
  setPageDeterministic,
  setPageKind,
  setPageMetaTag,
  setPageTitle,
  type PageOpsContext,
} from "@virta/schema/ops";
import { useId, useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Input, Prop, Section, Select, Toggle } from "../../ui";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  /** Page operations bound to the project and the user's role. */
  pageOps: PageOpsContext;
  /** Viewers read the properties but cannot change them. */
  readOnly?: boolean;
};

const KINDS = PageKind.options;

const samePage = (a: Page | null, b: Page | null) =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

function readPage(project: ProjectDocAccessor, pageId: PageId | null): Page | null {
  if (pageId === null) return null;
  const page = Page.safeParse(project.pages.get(pageId));
  return page.success ? page.data : null;
}

type TextFieldProps = {
  id?: string;
  label: string;
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
};

/**
 * Text property: what is typed stays local and is written on Enter or blur; Esc puts the stored
 * value back. The stored value shows again when it changes elsewhere while the field is idle.
 */
export function TextField({ id, label, value, onCommit, placeholder, disabled }: TextFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) onCommit(draft);
  };
  return (
    <Input
      id={id}
      size="sm"
      aria-label={label}
      value={draft ?? value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft !== null) {
          event.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

/**
 * Page section of a selected frame (04 · Page structure): the properties of the page it shows,
 * shared by every frame of that page. Each change to the metadata, replay or embedded frame
 * permission is one user transaction.
 */
export function PageProperties({ project, boardId, frameId, pageOps, readOnly = false }: Props) {
  const t = useT("common");
  const framesHint = useId();
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  // The frame may switch to another page: follow it.
  const pageId =
    useYValue(node, () => {
      const frame = FrameNode.safeParse(node?.toJSON());
      return frame.success ? frame.data.pageId : null;
    }) ?? null;
  const page = useYValue(project.pages.y, () => readPage(project, pageId), samePage) ?? null;
  if (!page) return null;
  const id: PageId = page.id;
  // Every tag is edited through its own entry, by id: a concurrent edit, add or removal of
  // another tag is never overwritten. Tags always carry an id when read.
  const tags = page.meta.tags.flatMap((tag) =>
    tag.id === undefined ? [] : [{ ...tag, id: tag.id }],
  );

  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name={page.kind === "email" ? "mail" : "page"} size="sm" />
          {t("pageProps.section")}
        </span>
      }
      aria-label={t("pageProps.section")}
    >
      <Prop label={t("pageProps.name")} htmlFor="page-name">
        <TextField
          id="page-name"
          label={t("pageProps.name")}
          value={page.name}
          disabled={readOnly}
          onCommit={(name) => {
            if (name.trim()) renamePage(pageOps, id, name.trim());
          }}
        />
      </Prop>
      <Prop label={t("pageProps.kind")} htmlFor="page-kind">
        <Select
          id="page-kind"
          size="sm"
          value={page.kind}
          disabled={readOnly}
          onChange={(event) => {
            const kind = PageKind.safeParse(event.target.value);
            if (kind.success) setPageKind(pageOps, id, kind.data);
          }}
        >
          {KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(`pageProps.kinds.${kind}`)}
            </option>
          ))}
        </Select>
      </Prop>
      <Prop label={t("pageProps.title")} htmlFor="page-title">
        <TextField
          id="page-title"
          label={t("pageProps.title")}
          value={page.meta.title ?? ""}
          placeholder={t("pageProps.titlePlaceholder")}
          disabled={readOnly}
          onCommit={(title) => {
            setPageTitle(pageOps, id, title);
          }}
        />
      </Prop>
      <div className="pgp-label">{t("pageProps.metaTags")}</div>
      {tags.length === 0 ? <p className="v-micro pgp-empty">{t("pageProps.noTags")}</p> : null}
      <ul className="pgp-tags" aria-label={t("pageProps.metaTags")}>
        {tags.map((tag, index) => (
          <li key={tag.id} className="pgp-tag">
            <TextField
              label={t("pageProps.tagName", { n: index + 1 })}
              value={tag.name}
              placeholder={t("pageProps.tagNamePlaceholder")}
              disabled={readOnly}
              onCommit={(name) => {
                setPageMetaTag(pageOps, id, tag.id, { name });
              }}
            />
            <TextField
              label={t("pageProps.tagContent", { n: index + 1 })}
              value={tag.content}
              placeholder={t("pageProps.tagContentPlaceholder")}
              disabled={readOnly}
              onCommit={(content) => {
                setPageMetaTag(pageOps, id, tag.id, { content });
              }}
            />
            {readOnly ? null : (
              <Button
                icon
                variant="ghost"
                size="sm"
                aria-label={t("pageProps.removeTag", { n: index + 1 })}
                tip={t("pageProps.removeTag", { n: index + 1 })}
                onClick={() => {
                  removePageMetaTag(pageOps, id, tag.id);
                }}
              >
                <Icon name="minus" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {readOnly ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="fp-link"
          disabled={tags.length >= MAX_PAGE_META_TAGS}
          onClick={() => {
            addPageMetaTag(pageOps, id);
          }}
        >
          <Icon name="plus" size="sm" />
          {t("pageProps.addTag")}
        </Button>
      )}
      <Prop label={t("pageProps.deterministic")} className="pgp-toggle">
        <Toggle
          label={t("pageProps.deterministic")}
          checked={page.deterministic}
          disabled={readOnly}
          onChange={(event) => {
            setPageDeterministic(pageOps, id, event.target.checked);
          }}
        />
      </Prop>
      <p className="v-micro pgp-hint">{t("pageProps.deterministicHint")}</p>
      <Prop label={t("pageProps.allowFrames")} className="pgp-toggle">
        <Toggle
          label={t("pageProps.allowFrames")}
          aria-describedby={framesHint}
          checked={page.allowFrames === true}
          disabled={readOnly}
          onChange={(event) => {
            setPageAllowFrames(pageOps, id, event.target.checked);
          }}
        />
      </Prop>
      <p id={framesHint} className="v-micro pgp-hint">
        {t("pageProps.allowFramesHint")}
      </p>
    </Section>
  );
}
