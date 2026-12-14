import { BoardId, can } from "@virta/schema";
import { useContext } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { AssetUrlStoreContext, useProjectAssetUrls } from "../../canvas/frame/useAssetResolver";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useT } from "../../i18n/hooks";
import { useSmallScreen } from "../../ui";
import { useUser } from "../auth/auth-context";
import {
  ImportAllowlistContext,
  ImportOriginsResponse,
  importOriginsPath,
} from "../imports/import-allowlist";
import { LinkedLibrariesLoader } from "../libraries/LinkedLibrariesLoader";
import { ProjectSchema, projectPath, type Project } from "../projects/project-schemas";
import { ShareNavigation } from "../share/share-navigation";
import { PrototypeViewer } from "./PrototypeViewer";
import { useWebAppMeta } from "./web-app-meta";

export function PrototypeRoute() {
  const { projectId, boardId } = useParams();
  const errorMessage = useErrorMessage();
  const board = BoardId.safeParse(boardId);
  const t = useT("common");
  const { resource } = useApiResource(
    projectId ? "/projects/" + encodeURIComponent(projectId) : null,
    ProjectSchema,
  );
  if (resource.status === "loading") return <p role="status">{t("auth.loading")}</p>;
  if (resource.status === "error" && resource.error.code === "forbidden")
    return <p role="alert">{errorMessage(resource.error)}</p>;
  if (
    !board.success ||
    resource.status !== "ready" ||
    resource.data.archivedAt ||
    !can(resource.data.role, "view")
  )
    return <p role="alert">{t("viewer.unavailable")}</p>;
  return (
    <Connected key={resource.data.id + board.data} project={resource.data} boardId={board.data} />
  );
}

function Connected({ project, boardId }: { project: Project; boardId: BoardId }) {
  const share = useContext(ShareNavigation);
  const small = useSmallScreen();
  useWebAppMeta({ title: project.name, capable: share !== null });
  const doc = useProjectDoc(project.rootDocId);
  const { id: userId } = useUser();
  const assets = useProjectAssetUrls(useApi(), {
    userId,
    projectId: project.id,
    workspaceId: project.workspaceId,
  });
  const { resource } = useApiResource(
    share ? null : importOriginsPath(project.workspaceId),
    ImportOriginsResponse,
  );
  const t = useT("common");
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const frame = params.get("frame");
  const start = params.get("start");
  if (doc.denied || doc.failure || doc.openable === false)
    return <p role="alert">{t("viewer.unavailable")}</p>;
  if (!doc.project || !doc.openable) return <p role="status">{t("auth.loading")}</p>;
  return (
    <ProjectDocIdContext value={project.rootDocId}>
      <SubdocPoolContext value={doc.subdocs}>
        <AssetUrlStoreContext value={assets}>
          <ImportAllowlistContext
            value={{
              workspaceId: project.workspaceId,
              rules: resource.status === "ready" ? resource.data.origins : [],
            }}
          >
            <LinkedLibrariesLoader projectId={project.id} project={doc.project} />
            <PrototypeViewer
              session={{ role: project.role, self: userId, events: doc.events }}
              projectId={project.id}
              project={doc.project}
              boardId={boardId}
              frame={frame}
              start={start}
              close={(frameId) => {
                const params = new URLSearchParams({
                  board: boardId,
                  ...(small ? { frame: frameId } : {}),
                });
                const path = `${projectPath(project.id)}?${params}`;
                if (share) return share(path);
                void navigate(path, { replace: true });
              }}
            />
          </ImportAllowlistContext>
        </AssetUrlStoreContext>
      </SubdocPoolContext>
    </ProjectDocIdContext>
  );
}
