import { MemoryRouter } from "react-router";
import { render } from "vitest-browser-react";
import { App } from "../App";
import { ApiProvider } from "../app/api-context";
import { CollabContext } from "../collab/useProjectDoc";
import { ThemeProvider, ToastProvider } from "../ui";
import { fakeCollab, projectFixture } from "./fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "./fake-fetch";
import type { FakeCollab } from "./fake-collab";

/** Renders the whole app at a URL against fake API routes; the user has no workspace unless a route says otherwise. */
export async function renderApp(
  url: string,
  routes: Record<string, FakeResponse>,
  collab: FakeCollab = fakeCollab(projectFixture()),
) {
  const api = fakeApi({ "GET /workspaces": jsonResponse([]), ...routes });
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <ApiProvider client={api.client}>
          <CollabContext value={{ connect: collab.connect }}>
            <MemoryRouter initialEntries={[url]}>
              <App />
            </MemoryRouter>
          </CollabContext>
        </ApiProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { screen, calls: api.calls };
}
