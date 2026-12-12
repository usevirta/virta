import { expect, it } from "vitest";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { reviewSources } from "./review-sources";

it("invalidates confirmation on source deletions, disconnection and replica replacement", () => {
  const collab = fakeCollab(projectFixture());
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc);
  const handle = pool.acquire("other");
  const text = handle.doc.getText("css");
  text.insert(0, "body{}");
  const review = () => reviewSources(pool, ["home", "other"]);
  const initial = review();
  expect(initial.current()).toBe(true);
  text.delete(0, 6);
  expect(initial.current()).toBe(false);
  initial.release();
  const next = review();
  expect(next.current()).toBe(true);
  collab.setSubdoc("other", { status: "offline" });
  expect(next.current()).toBe(false);
  collab.setSubdoc("other", { status: "synced", rejected: true });
  expect(next.current()).toBe(false);
  next.release();
  handle.release();
  pool.destroy();
  connection.destroy();
});
