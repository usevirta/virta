import { MemoryRouter } from "react-router";
import { render } from "vitest-browser-react";
import { App } from "../App";
import { ApiProvider } from "../app/api-context";
import { ThemeProvider, ToastProvider } from "../ui";
import { fakeApi, type FakeResponse } from "./fake-fetch";

/** Renders the whole app at a URL against fake API routes. */
export async function renderApp(url: string, routes: Record<string, FakeResponse>) {
  const api = fakeApi(routes);
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <ApiProvider client={api.client}>
          <MemoryRouter initialEntries={[url]}>
            <App />
          </MemoryRouter>
        </ApiProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { screen, calls: api.calls };
}
