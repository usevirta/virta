import { expect, it } from "vitest";
import { exportBody, preview } from "./export-model";

const pages = [
  { id: "a", kind: "screen", name: "Site", datasets: ["EN", "IT"] },
  { id: "b", kind: "email", name: "Mail", datasets: ["Demo"] },
];
const choices = {
  pages,
  publicAssets: false,
  starts: [{ boardId: "board", startId: "start", name: "Home" }],
};
const settings = {
  strip: false,
  resolve: true,
  datasets: { a: "IT" },
  assets: "public" as const,
  links: true,
  comments: true,
  start: "board/start",
};
it("only submits options applicable to the selected profile and version", () => {
  expect(exportBody("static", "", choices, settings)).toEqual({
    profile: "static",
    versionId: null,
    target: "download",
    options: {
      keepVids: true,
      staticLinks: true,
      includeComments: false,
      assetMode: "local",
      datasets: { a: "IT", b: "Demo" },
      mainFlow: { boardId: "board", startId: "start" },
    },
  });
  const result = exportBody(
    "agent",
    "release",
    { ...choices, publicAssets: true },
    { ...settings, resolve: false },
  );
  expect(result.options).toMatchObject({
    includeComments: true,
    assetMode: "public",
    datasets: {},
    staticLinks: false,
  });
  expect(result.options).not.toHaveProperty("mainFlow");
});
it("shows the profile paths, optional comments and shared email output", () => {
  const files = preview("agent", false, true, pages);
  expect(files).toEqual(
    expect.arrayContaining(["emails/", "src/pages/", "design/comments.md", "virta.json"]),
  );
  expect(files).not.toContain("public/assets/");
});
