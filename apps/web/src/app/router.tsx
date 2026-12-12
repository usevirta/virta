import { Navigate, Outlet, Route, Routes } from "react-router";
import { AuthGate } from "../features/auth/AuthGate";
import { LoginPage } from "../features/auth/LoginPage";
import { OAuthConsentRoute } from "../features/oauth/ConsentScreen";
import { ProjectPage } from "../features/projects/ProjectPage";
import { PrototypeRoute } from "../features/prototype/PrototypeRoute";
import { ShareLinkGate } from "../features/share/ShareLinkGate";
import { MembersModal } from "../features/workspaces/MembersModal";
import { RootRedirect } from "../features/workspaces/RootRedirect";
import { WorkspaceHomePage } from "../features/workspaces/WorkspaceHomePage";
import { WorkspaceSettingsModal } from "../features/workspaces/WorkspaceSettingsModal";
import { WorkspacesProvider } from "../features/workspaces/WorkspacesProvider";
import { AppLayout } from "./layout/AppLayout";

export const LOGIN_PATH = "/login";
const OAUTH_CONSENT_PATH = "/oauth/consent";
const SHARE_ROUTE = "s/*";
const WORKSPACE_ROUTE = "w/:slug";
const MEMBERS_ROUTE = "members";
const SETTINGS_ROUTE = "settings";
const PROJECT_ROUTE = "p/:projectId";
const PROTOTYPE_ROUTE = PROJECT_ROUTE + "/proto/:boardId";

/** Renders its children for a signed-in user and sends everyone else to the login screen. */
export function ProtectedRoute() {
  return (
    <AuthGate>
      {(state) =>
        state.status === "authenticated" ? (
          <WorkspacesProvider>
            <Outlet />
          </WorkspacesProvider>
        ) : (
          <Navigate to={LOGIN_PATH} replace />
        )
      }
    </AuthGate>
  );
}

/** The login screen is for signed-out visitors; a signed-in user goes straight to the app. */
function PublicOnlyRoute() {
  return (
    <AuthGate>
      {(state) => (state.status === "authenticated" ? <Navigate to="/" replace /> : <LoginPage />)}
    </AuthGate>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path={SHARE_ROUTE} element={<ShareLinkGate />} />
      <Route path={LOGIN_PATH} element={<PublicOnlyRoute />} />
      <Route path={OAUTH_CONSENT_PATH} element={<OAuthConsentRoute />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<RootRedirect />} />
          <Route path={WORKSPACE_ROUTE} element={<WorkspaceHomePage />}>
            <Route path={MEMBERS_ROUTE} element={<MembersModal />} />
            <Route path={SETTINGS_ROUTE} element={<WorkspaceSettingsModal />} />
          </Route>
        </Route>
        {/* The editor is full screen: its shell replaces the app layout. */}
        <Route path={PROTOTYPE_ROUTE} element={<PrototypeRoute />} />
        <Route path={PROJECT_ROUTE} element={<ProjectPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
