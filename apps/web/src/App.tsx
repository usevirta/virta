import { AppRoutes } from "./app/router";
import { AuthProvider } from "./features/auth/AuthProvider";

/** Routes and session; the router itself is provided by the entry point (or by tests). */
export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
