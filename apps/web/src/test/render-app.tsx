import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { App } from "../App";
import { ApiProvider } from "../app/api-context";
import { CollabContext } from "../collab/useProjectDoc";
import { ThemeProvider, ToastProvider } from "../ui";
import { fakeCollab, projectFixture } from "./fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "./fake-fetch";
import type { FakeCollab } from "./fake-collab";

/** Record each destination, including redirects before the final screen settles. */
function LocationLog({ locations }: { locations: string[] }) {
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    locations.push(pathname + search + hash);
  }, [locations, pathname, search, hash]);
  return null;
}

/** Renders the whole app at a URL against fake API routes; the user has no workspace unless a route says otherwise. */
export async function renderApp(
  url: string,
  routes: Record<string, FakeResponse>,
  collab: FakeCollab = fakeCollab(projectFixture()),
) {
  const api = fakeApi({ "GET /workspaces": jsonResponse([]), ...routes });
  const locations: string[] = [];
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <ApiProvider client={api.client}>
          <CollabContext value={{ connect: collab.connect }}>
            <MemoryRouter initialEntries={[url]}>
              <LocationLog locations={locations} />
              <App />
            </MemoryRouter>
          </CollabContext>
        </ApiProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { screen, calls: api.calls, locations };
}
