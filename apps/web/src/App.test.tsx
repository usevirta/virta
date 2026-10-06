import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { App } from "./App";
import { initI18n } from "./i18n";

describe("App", () => {
  beforeAll(async () => {
    await initI18n();
  });

  it("renders the placeholder from the catalog", () => {
    const html = renderToString(<App />);
    expect(html).toContain("Virta");
    expect(html).toContain("Design, prototype and ship from one canvas.");
  });
});
