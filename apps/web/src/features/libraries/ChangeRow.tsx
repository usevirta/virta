import { htmlAttributes, normalizeTokenSet } from "@virta/tokens";
import { useMemo, useState, type ReactNode } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { tokenSheetOf } from "../../canvas/frame/useTokenSheet";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useT } from "../../i18n/hooks";
import { Badge, Button, Icon, type BadgeTone } from "../../ui";
import { useTokenSet } from "../tokens/use-token-set";
import {
  librariesApi,
  LibraryChangesSchema,
  type Library,
  type LibraryChange,
  type LibraryChanges,
  type LibraryVersion,
} from "./libraries-api";
import { LibraryPreview, useLibraryPreviews } from "./LibraryPreview";
import { useTokenValues } from "./LibraryTokens";

const TONES: Record<LibraryChange["change"], BadgeTone> = {
  added: "success",
  changed: "flow",
  removed: "danger",
};

/** One change of a library draft: the component tag (or token name), how it changed, what it is. */
export function ChangeRow({ change, children }: { change: LibraryChange; children?: ReactNode }) {
  const t = useT("common");
  return (
    <div className="cl-draftrow">
      {children}
      <span className="v-mono cl-tag cl-tag--sm">
        {change.kind === "component" ? `<${change.tag}>` : change.name}
      </span>
      <Badge tone={TONES[change.change]}>{t(`libraries.change.${change.change}`)}</Badge>
      <span className="cl-upd__note">
        {change.kind === "component" ? change.name : t(`libraries.tokenType.${change.type}`)}
      </span>
    </div>
  );
}

export function DraftRows({ library, draft }: { library: Library; draft: LibraryChanges }) {
  const doc = useProjectDoc(library.docId);
  const project = doc.openable && !doc.denied && !doc.failure ? doc.project : null;
  const { components, previews } = useLibraryPreviews(project);
  const live = useTokenValues(useTokenSet(project));
  const previous = useMemo(
    () => normalizeTokenSet(draft.removed?.tokens ?? {}).tokens,
    [draft.removed],
  );
  const removed = useTokenValues(previous);
  const publishedTokens = useMemo(
    () => ({ css: tokenSheetOf(previous).css, attributes: htmlAttributes(previous, {}) }),
    [previous],
  );
  const currentById = new Map<string, (typeof components)[number]>(
    components.map((c) => [c.id, c]),
  );
  const removedById = new Map<string, (typeof components)[number]>(
    draft.removed?.components.map((c) => [c.id, c]),
  );
  return (
    <ProjectDocIdContext value={library.docId}>
      <SubdocPoolContext value={doc.subdocs}>
        {draft.changes.map((change) => {
          const old = change.change === "removed";
          const master = (old ? removedById : currentById).get(change.id);
          const value = (old ? removed : live).values.get(change.id);
          return (
            <ChangeRow key={`${change.kind}:${change.id}`} change={change}>
              {change.kind === "component"
                ? project &&
                  master && (
                    <LibraryPreview
                      project={project}
                      previews={previews}
                      component={master}
                      {...(old && draft.removed
                        ? { definitions: draft.removed.components, publishedTokens }
                        : {})}
                    />
                  )
                : value != null && <span className="cl-draftvalue">{value}</span>}
            </ChangeRow>
          );
        })}
      </SubdocPoolContext>
    </ProjectDocIdContext>
  );
}

export function VersionChanges({
  libraryId,
  version,
}: {
  libraryId: string;
  version: LibraryVersion;
}) {
  const t = useT("common");
  const api = useApi();
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState(false);
  const { resource, reload } = useApiResource(
    requested ? librariesApi(api).versionChangesPath(libraryId, version.id) : null,
    LibraryChangesSchema,
  );
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => {
          setRequested(true);
          setExpanded(!expanded);
        }}
      >
        <Icon name={expanded ? "chevD" : "chevR"} />
        {t("libraries.versions.changes", { version: version.number })}
      </Button>
      {expanded &&
        (resource.status === "ready" ? (
          <div className="cl-draftlist">
            {resource.data.changes.map((change) => (
              <ChangeRow key={`${change.kind}:${change.id}`} change={change} />
            ))}
          </div>
        ) : resource.status === "error" ? (
          <Button size="sm" onClick={reload}>
            {t("libraries.retry")}
          </Button>
        ) : (
          <p role="status">{t("libraries.loading")}</p>
        ))}
    </>
  );
}
