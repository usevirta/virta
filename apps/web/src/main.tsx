import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { initI18n } from "./i18n";
import { initTheme, ThemeProvider, ToastProvider } from "./ui";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element not found");
}

initTheme();
await initI18n();

// The gallery is a development tool: the condition is a build-time constant, so production
// bundles do not contain it.
const UiGallery = import.meta.env.DEV ? lazy(() => import("./dev/UiGallery")) : null;
const showGallery = UiGallery !== null && location.pathname === "/dev/ui";

createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <ToastProvider>
        {showGallery ? (
          <Suspense>
            <UiGallery />
          </Suspense>
        ) : (
          <BrowserRouter>
            <App />
          </BrowserRouter>
        )}
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/offline.js").catch(() => undefined);
}
