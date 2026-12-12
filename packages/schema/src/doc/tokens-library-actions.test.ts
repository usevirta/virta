import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Action, isKnownAction, KnownAction, targetVid } from "./actions";
import { Anchor } from "./anchors";
import {
  actionFixtures,
  anchorFixtures,
  componentFixture,
  componentSourceFixture,
  flowFixture,
  importFixtures,
  libraryFixture,
  omit,
  snapshotFixture,
  tokenSetFixture,
  wireframeMetaFixture,
} from "./fixtures";
import { Flow } from "./flow";
import { ExternalImport } from "./imports";
import { Component, ComponentSource, LibraryContent } from "./library";
import { Snapshot } from "./snapshot";
import { Bindable, Collection, TokenSet, Variable } from "./tokens";
import { WireframeMeta } from "./wireframe";
import type { Vid } from "./ids";

describe("Action", () => {
  it("has a fixture for every known variant", () => {
    const variants = KnownAction.options.map((o) => o.shape.t.value).sort();
    expect(Object.keys(actionFixtures).sort()).toEqual(variants);
  });

  it.each(Object.entries(actionFixtures))("round-trips %s", (_t, fixture) => {
    const parsed = Action.parse(fixture);
    expect(parsed).toEqual(fixture);
    expect(isKnownAction(parsed)).toBe(true);
    expect(Action.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(fixture);
  });

  it("parses an unknown t as unknown, not as an error", () => {
    const future = { t: "swipe", direction: "left", target: { vid: "a8f2k1m4" } };
    const parsed = Action.parse(future);
    expect(parsed).toEqual(future);
    expect(isKnownAction(parsed)).toBe(false);
  });

  it("rejects a known t with an invalid shape", () => {
    expect(Action.safeParse({ t: "click" }).success).toBe(false);
    expect(Action.safeParse({ t: "type", target: { vid: "nope" }, text: "x" }).success).toBe(false);
  });

  it("takes a fallback-only target, with a fallback and without a vid", () => {
    const click = (target: unknown) => Action.safeParse({ t: "click", target });
    expect(click({ fallback: { css: "#save" } }).success).toBe(true);
    expect(click({ fallback: { role: "button", name: "Save" } }).success).toBe(true);
    expect(click({ fallback: {} }).success).toBe(false);
    expect(click({ fallback: { name: "Save" } }).success).toBe(false);
    expect(click({}).success).toBe(false);
    // A malformed vid fails rather than being dropped into a fallback-only target.
    expect(click({ vid: "nope", fallback: { css: "#save" } }).success).toBe(false);
    expect(targetVid({ vid: "a8f2k1m4" as Vid })).toBe("a8f2k1m4");
    expect(targetVid({ fallback: { css: "#save" } })).toBeNull();
  });

  it("rejects an action without t", () => {
    expect(Action.safeParse({ target: { vid: "a8f2k1m4" } }).success).toBe(false);
  });
});

describe("Anchor", () => {
  it.each(Object.entries(anchorFixtures))("round-trips %s", (_kind, fixture) => {
    expect(Anchor.parse(fixture)).toEqual(fixture);
  });

  it("rejects an unknown kind and out-of-range ratios", () => {
    expect(Anchor.safeParse({ ...(anchorFixtures.node as object), kind: "pin" }).success).toBe(
      false,
    );
    expect(Anchor.safeParse({ ...(anchorFixtures.node as object), rx: 1.5 }).success).toBe(false);
    expect(Anchor.safeParse(omit(anchorFixtures.element, "fallback")).success).toBe(false);
  });
});

describe("tokens", () => {
  it("parses a token set", () => {
    expect(TokenSet.parse(tokenSetFixture)).toEqual(tokenSetFixture);
  });

  it("builds Bindable schemas", () => {
    const schema = Bindable(z.number());
    expect(schema.safeParse(4).success).toBe(true);
    expect(schema.safeParse({ var: "var000000001" }).success).toBe(true);
    expect(schema.safeParse("4").success).toBe(false);
    expect(schema.safeParse({ var: "x" }).success).toBe(false);
  });

  it("rejects a value that does not match the variable type", () => {
    const variable = tokenSetFixture.collections.coll00000001.variables.var000000003;
    expect(Variable.safeParse({ ...variable, values: { mode00000001: "16px" } }).success).toBe(
      false,
    );
  });

  it("rejects a default mode that is not one of the modes", () => {
    const collection = tokenSetFixture.collections.coll00000001;
    expect(Collection.safeParse({ ...collection, defaultModeId: "mode00000009" }).success).toBe(
      false,
    );
  });
});

describe("library", () => {
  it("parses library content", () => {
    expect(LibraryContent.parse(libraryFixture)).toEqual(libraryFixture);
  });

  it("keeps sources out of component metadata", () => {
    // The source document derives from the component id: a stored reference is ignored.
    const stored = { ...componentFixture, sourceDocId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" };
    expect(Component.parse(stored)).not.toHaveProperty("sourceDocId");
    expect(Component.safeParse(omit(componentFixture, "tag")).success).toBe(false);
    expect(ComponentSource.parse(componentSourceFixture)).toEqual(componentSourceFixture);
    expect(ComponentSource.safeParse(omit(componentSourceFixture, "template")).success).toBe(false);
  });

  it("rejects the reserved virta- tag prefix", () => {
    expect(
      ExternalImport.safeParse({
        ...ExternalImport.parse(importFixtures.esm),
        registers: ["virta-icon"],
      }).success,
    ).toBe(false);
    expect(Component.safeParse({ ...componentFixture, tag: "virta-icon" }).success).toBe(false);
    const library = {
      ...libraryFixture,
      components: { comp00000001: { ...componentFixture, tag: "virta-icon" } },
    };
    expect(LibraryContent.safeParse(library).success).toBe(false);
    expect(LibraryContent.safeParse({ ...libraryFixture, prefix: "virta" }).success).toBe(false);
  });

  it("rejects tags that are not custom element names or miss the library prefix", () => {
    expect(Component.safeParse({ ...componentFixture, tag: "button" }).success).toBe(false);
    const library = {
      ...libraryFixture,
      components: { comp00000001: { ...componentFixture, tag: "acme-card" } },
    };
    expect(LibraryContent.safeParse(library).success).toBe(false);
  });
});

describe("imports and wireframe meta", () => {
  it.each(Object.entries(importFixtures))("round-trips %s import", (_kind, fixture) => {
    expect(ExternalImport.parse(fixture)).toEqual(fixture);
  });

  it("rejects an unknown import kind", () => {
    expect(ExternalImport.safeParse({ kind: "cdn", url: "x" }).success).toBe(false);
  });

  it("parses wireframe meta and rejects a bad proposal status", () => {
    expect(WireframeMeta.parse(wireframeMetaFixture)).toEqual(wireframeMetaFixture);
    const bad = {
      ...wireframeMetaFixture,
      proposals: [{ ...wireframeMetaFixture.proposals[0], status: "done" }],
    };
    expect(WireframeMeta.safeParse(bad).success).toBe(false);
  });
});

describe("vids in flow and snapshot repair", () => {
  it("rejects a malformed vid", () => {
    expect(
      Flow.safeParse({ ...flowFixture, from: { ...flowFixture.from, vid: "BAD" } }).success,
    ).toBe(false);
    const repair = [{ actionIndex: 0, proposedVid: "BAD" }];
    expect(Snapshot.safeParse({ ...snapshotFixture, repair }).success).toBe(false);
    expect(
      Snapshot.safeParse({
        ...snapshotFixture,
        repair: [{ actionIndex: 0, proposedVid: "c1d2e3f4" }],
      }).success,
    ).toBe(true);
  });
});
