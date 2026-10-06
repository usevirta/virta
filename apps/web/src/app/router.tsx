import { Navigate, Outlet, Route, Routes } from "react-router";
import { AuthGate } from "../features/auth/AuthGate";
import { LoginPage } from "../features/auth/LoginPage";
import { HomePage } from "../features/home/HomePage";
import { AppLayout } from "./layout/AppLayout";

export const LOGIN_PATH = "/login";

/** Renders its children for a signed-in user and sends everyone else to the login screen. */
export function ProtectedRoute() {
  return (
    <AuthGate>
      {(state) =>
        state.status === "authenticated" ? <Outlet /> : <Navigate to={LOGIN_PATH} replace />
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
      <Route path={LOGIN_PATH} element={<PublicOnlyRoute />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
