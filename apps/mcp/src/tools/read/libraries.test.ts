import { DatabaseSync } from "node:sqlite";
import { Component, newId } from "@virta/schema";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { ByteLru, linkedLibraries, linkedLibraryComponents, versionCache } from "./libraries";
import type { Db } from "@virta/schema/db";

describe("byte-bounded cache", () => {
  const cache = () => new ByteLru<string>(10, (value) => value.length);

  it("evicts the least recently read entries to stay within its budget", () => {
    const lru = cache();
    lru.set("a", "aaaa");
    lru.set("b", "bbbb");
    expect(lru.get("a")).toBe("aaaa");
    lru.set("c", "cccc");
    expect(lru.has("b")).toBe(false);
    expect(lru.has("a")).toBe(true);
    expect(lru.has("c")).toBe(true);
    expect(lru.bytes).toBe(8);
  });

  it("never keeps a value over the whole budget, and replaces a key's weight", () => {
    const lru = cache();
    lru.set("big", "x".repeat(11));
    expect(lru.has("big")).toBe(false);
    lru.set("a", "aaaa");
    lru.set("a", "aa");
    expect(lru.bytes).toBe(2);
    lru.clear();
    expect(lru.bytes).toBe(0);
  });
});

// Exercise the actual joins, predicates and limit against in-memory rows.
function libraryDb() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE libraries (id, name, workspace_id, scope, project_id);
    CREATE TABLE project_library_links (project_id, library_id, pinned_version_id);
    CREATE TABLE library_versions (id, library_id, number, doc_checkpoint_id);
    CREATE TABLE project_library_component_pins (project_id, library_id, component_id, version_id);
  `);
  const db = drizzle((query, params: (string | number)[]) => {
    const statement = sql.prepare(query.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return Promise.resolve({ rows: statement.all(...params) });
  }) as unknown as Db;
  function link(id: string, owner: string | null = null) {
    sql
      .prepare("INSERT INTO libraries VALUES (?, ?, 'workspace', ?, ?)")
      .run(id, id, owner ? "project" : "workspace", owner);
    sql.prepare("INSERT INTO project_library_links VALUES ('project', ?, NULL)").run(id);
  }
  return { db, sql, link };
}

it("excludes invalid links to another project's private library in the same workspace", async () => {
  const { db, sql, link } = libraryDb();
  try {
    link("foreign", "other");
    link("own", "project");
    link("shared");
    const visible = await linkedLibraries(db, "project", "workspace");
    expect(visible.map(({ id }) => id)).toEqual(["own", "shared"]);
  } finally {
    sql.close();
  }
});

it("filters before the link limit and applies component additions, changes and removals from pins", async () => {
  const { db, sql, link } = libraryDb();
  try {
    for (let i = 0; i < 100; i++) link("a" + String(i));
    link("target");
    sql.exec(`
      INSERT INTO library_versions VALUES ('old', 'target', 1, 'c1'), ('latest', 'target', 2, 'c2'),
        ('foreign', 'private', 1, 'c3');
    `);
    const component = (tag: string) =>
      Component.parse({
        id: newId(),
        tag,
        name: tag,
        props: [],
        slots: [],
        encapsulation: "light",
      });
    const changed = component("app-new");
    const original = { ...changed, tag: "app-old" };
    const added = component("app-added");
    const removed = component("app-removed");
    const unchanged = component("app-unchanged");
    versionCache.set("latest", [changed, removed, unchanged]);
    versionCache.set("old", [original, added]);
    for (const { id } of [changed, added, removed]) {
      sql
        .prepare(
          "INSERT INTO project_library_component_pins VALUES ('project', 'target', ?, 'old')",
        )
        .run(id);
    }
    sql
      .prepare(
        "INSERT INTO project_library_component_pins VALUES ('project', 'target', ?, 'foreign')",
      )
      .run(unchanged.id);
    const result = await linkedLibraryComponents(db, "project", "workspace", new Set(["target"]));
    expect(result).toMatchObject([
      { component: original, versionId: "old", library: { version: 1 } },
      { component: unchanged, versionId: "latest", library: { version: 2 } },
      { component: added, versionId: "old", library: { version: 1 } },
    ]);
  } finally {
    versionCache.clear();
    sql.close();
  }
});

it("reads every requested library when more ids are requested than one query returns", async () => {
  const { db, sql, link } = libraryDb();
  try {
    const ids = new Set<string>();
    for (let i = 0; i < 101; i++) {
      const id = "l" + String(i);
      ids.add(id);
      link(id);
      sql.prepare("INSERT INTO library_versions VALUES (?, ?, 1, ?)").run("v" + id, id, "c" + id);
      versionCache.set("v" + id, [
        Component.parse({
          id: newId(),
          tag: "app-" + id,
          name: id,
          props: [],
          slots: [],
          encapsulation: "light",
        }),
      ]);
    }
    const result = await linkedLibraryComponents(db, "project", "workspace", ids);
    expect(result).toHaveLength(101);
  } finally {
    versionCache.clear();
    sql.close();
  }
});
