import { expect, it, vi } from "vitest";
import { sweepPage } from "./sweep-thumbnails";

it("keeps live previews regardless of age and removes abandoned writes and deleted projects", async () => {
  const storage = { delete: vi.fn(() => Promise.resolve()) };
  const old = new Date(0);
  const referenced = vi.fn(() => Promise.resolve(new Set(["thumbs/live"])));
  await sweepPage(
    {
      Contents: [
        { Key: "thumbs/live", LastModified: old },
        { Key: "thumbs/deleted-project", LastModified: old },
        { Key: "thumbs/orphan", LastModified: old },
        { Key: "thumbs/uploading", LastModified: new Date() },
        { Key: "ws/asset", LastModified: old },
      ],
    },
    storage,
    referenced,
  );
  expect(referenced).toHaveBeenCalledWith([
    "thumbs/live",
    "thumbs/deleted-project",
    "thumbs/orphan",
  ]);
  expect(storage.delete.mock.calls).toEqual([["thumbs/deleted-project"], ["thumbs/orphan"]]);
});
