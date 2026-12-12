import { expect, it } from "vitest";
import { prototypePath } from "./prototype-link";

it("keeps a named start and its fallback frame in the project viewer", () => {
  expect(
    prototypePath("team/demo", "board0000001", {
      frameId: "frame0000001",
      startId: "start0000001",
    }),
  ).toBe("/p/team%2Fdemo/proto/board0000001?frame=frame0000001&start=start0000001");
});

it("links directly to unnamed frames without adding a start parameter", () => {
  expect(prototypePath("demo", "board0000001", { frameId: "frame0000002" })).toBe(
    "/p/demo/proto/board0000001?frame=frame0000002",
  );
});
