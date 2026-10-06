import { PageId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { filterPages, nextPageName, type PageSummary } from "./pages-model";

const page = (id: string, name: string): PageSummary => ({
  id: PageId.parse(id),
  name,
  kind: "screen",
});

describe("pages model", () => {
  it("filters by name ignoring case and diacritics", () => {
    const pages = [page("page00000001", "Café menu"), page("page00000002", "Checkout")];
    expect(filterPages(pages, "CAFE").map((p) => p.name)).toEqual(["Café menu"]);
    expect(filterPages(pages, "  ")).toHaveLength(2);
    expect(filterPages(pages, "zzz")).toEqual([]);
  });

  it("names the next page with the first free number", () => {
    expect(nextPageName([])).toBe("Page 1");
    expect(nextPageName([page("page00000001", "Page 2")])).toBe("Page 3");
    expect(nextPageName([page("page00000001", "Page 1"), page("page00000002", "Home")])).toBe(
      "Page 3",
    );
  });
});
