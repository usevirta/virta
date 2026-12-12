import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { zipTree } from "./export-zip";

it("round-trips UTF-8 documents and binary files in nested folders", async () => {
  const files = unzipSync(
    await zipTree(
      new Map<string, string | Uint8Array>([
        ["pages/site.html", "Caffè"],
        ["assets/file.png", new Uint8Array([0, 255, 1])],
      ]),
    ),
  );
  expect(new TextDecoder().decode(files["pages/site.html"])).toBe("Caffè");
  expect(files["assets/file.png"]).toEqual(new Uint8Array([0, 255, 1]));
});
it.each(["../outside", "a/../outside", "/root", "C:/file", "a\\b", "a//b"])(
  "rejects unsafe ZIP entry %s",
  async (path) => {
    await expect(zipTree(new Map([[path, ""]]))).rejects.toMatchObject({ code: "conflict" });
  },
);
