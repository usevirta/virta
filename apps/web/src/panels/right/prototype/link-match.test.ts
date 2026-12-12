import { expect, it } from "vitest";
import { matchLink } from "./link-match";
const frame = { id: "checkout", pageId: "page00000001", pageName: "Order Details" };
it("matches a page id or a normalized page filename and requires a unique board frame", () => {
  for (const href of [
    "./order-details.html?tab=1#summary",
    "/pages/Order%20Details/",
    "page00000001",
  ])
    expect(matchLink(href, [frame])).toBe(frame);
  for (const href of [
    "https://example.com/order-details",
    "//outside/order-details",
    "#order-details",
    "%zz",
    "/missing",
  ])
    expect(matchLink(href, [frame])).toBeNull();
  expect(matchLink("order-details", [frame, { ...frame, id: "mobile" }])).toBeNull();
});
