import { can, ComponentId } from "@virta/schema";
import { useContext, useEffect, useMemo } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useT } from "../../i18n/hooks";
import { createLibraryLockApi } from "../../locks/lock-api";
import { createPageLocks } from "../../locks/page-locks";
import { PageLocksContext } from "../../locks/usePageLock";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import { EmptyState } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { ComponentEditor } from "../components/editor/ComponentEditor";
import { LibrarySchema, type Library } from "./libraries-api";

export const LIBRARY_COMPONENT_EDITOR = "library.component";

export type LibraryComponentParams = { libraryId?: string; componentId?: string };

/**
 * A component of a workspace library draft, in the same editor as the project's components
 * (07 · Global library): the library document and its component sources are opened here, with
 * locks scoped by the library. Editing needs the workspace admin or editor role.
 */
function LibraryComponentPanel({ params }: PanelProps<LibraryComponentParams>) {
  const t = useT("common");
  const id = ComponentId.safeParse(params?.componentId);
  const libraryId = params?.libraryId ?? null;
  const { resource } = useApiResource(
    libraryId === null ? null : `/libraries/${libraryId}`,
    LibrarySchema,
  );
  if (!id.success || libraryId === null || resource.status === "error") {
    return (
      <EmptyState icon="component" title={t("components.editor.missing.title")}>
        {t("components.editor.missing.body")}
      </EmptyState>
    );
  }
  if (resource.status === "loading") {
    return <p role="status">{t("libraries.loading")}</p>;
  }
  return <LibraryComponent library={resource.data} componentId={id.data} />;
}

function LibraryComponent({
  library,
  componentId,
}: {
  library: Library;
  componentId: ComponentId;
}) {
  const t = useT("common");
  const api = useApi();
  const auth = useContext(AuthContext);
  const selfId = auth?.state.status === "authenticated" ? auth.state.user.id : null;
  const doc = useProjectDoc(library.docId);
  const locks = useMemo(
    () => createPageLocks({ api: createLibraryLockApi(api, library.id), selfId }),
    [api, library.id, selfId],
  );
  useEffect(() => {
    locks.start();
    return () => {
      locks.stop();
    };
  }, [locks]);
  const locksContext = useMemo(
    () => (doc.project ? { locks, project: doc.project, role: library.role } : null),
    [locks, doc.project, library.role],
  );

  if (doc.denied || doc.failure !== null || doc.openable === false) {
    return (
      <EmptyState icon="warning" title={t("libraries.unavailable.title")}>
        {t("libraries.unavailable.body")}
      </EmptyState>
    );
  }
  if (!doc.project || !locksContext || doc.openable === null) {
    return <p role="status">{t("libraries.loading")}</p>;
  }
  return (
    <ProjectDocIdContext value={library.docId}>
      <SubdocPoolContext value={doc.subdocs}>
        <PageLocksContext value={locksContext}>
          <ComponentEditor
            project={doc.project}
            componentId={componentId}
            projectId={null}
            projectDocId={library.docId}
            canEdit={can(library.role, "editGlobalLibrary")}
            libraryName={library.name}
          />
        </PageLocksContext>
      </SubdocPoolContext>
    </ProjectDocIdContext>
  );
}

definePanel<LibraryComponentParams>({
  id: LIBRARY_COMPONENT_EDITOR,
  titleKey: "components.editor.title",
  icon: "component",
  placement: "page",
  component: LibraryComponentPanel,
});
