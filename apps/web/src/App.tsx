import { AppRoutes } from "./app/router";
import { AuthProvider } from "./features/auth/AuthProvider";
import { AccountUiPrefsProvider } from "./shell/UiPrefsProvider";

/** Routes, session and interface preferences; the router comes from the entry point (or tests). */
export function App() {
  return (
    <AuthProvider>
      <AccountUiPrefsProvider>
        <AppRoutes />
      </AccountUiPrefsProvider>
    </AuthProvider>
  );
}
