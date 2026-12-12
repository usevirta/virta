import { randomUUID } from "node:crypto";
import {
  agentInputs,
  createComponent,
  effectiveScopes,
  newId,
  readComponent,
  readImportAllowlist,
  countAllInstances,
  projectInstanceSources,
} from "@virta/schema";
import {
  addImport,
  readTailwindImportCss,
  readVisualEditorSettings,
  setImportEnabled,
  setWriteTailwind,
} from "@virta/schema/ops";
import { projectWith } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { projectTokens } from "../read/tokens";
import { IconSources } from "./asset";
import { AddInput, checkOrigins, checkTailwindSize } from "./imports";
import { editMetadata, Metadata } from "./project-library";
import { exportTokens, parseTokens, transfer } from "./token-transfer";

it("preserves ordered item identities, preview order and atomicity on a rejected edit", () => {
  const root = projectWith([]);
  const componentId = newId<"ComponentId">();
  expect(
    createComponent(root, { id: componentId, name: "Button", tag: "app-button" }, {}, "agent").ok,
  ).toBe(true);
  const projectId = randomUUID();
  const edit = (patch: Record<string, unknown>) =>
    editMetadata(root, Metadata.parse({ projectId, componentId, ...patch }));
  const previews = [newId(), newId()];
  const first = edit({
    props: [
      { name: "label", type: "string" },
      { name: "enabled", type: "boolean" },
    ],
    previewSnapshotIds: previews,
  });
  const ordered = [...first.props].reverse();
  const second = edit({ props: ordered, previewSnapshotIds: [...previews].reverse() });
  expect(second.props).toEqual(ordered);
  expect(second.previewSnapshotIds).toEqual([...previews].reverse());
  expect(() => edit({ name: "Bad", props: [...ordered, ...ordered] })).toThrow();
  expect(readComponent(root, componentId)).toEqual(second);
  const { components } = projectInstanceSources(root, randomUUID());
  expect(
    countAllInstances(
      components,
      new Map([["page", "<app-button></app-button><app-button></app-button>"]]),
    )[componentId],
  ).toBe(2);
});

it("previews without mutation and round trips DTCG and Tailwind", () => {
  const root = projectWith([]);
  const before = projectTokens(root);
  const incoming = parseTokens(
    "tailwind",
    "@theme { --color-brand: #ff0000; --spacing: 4px; --spacing-lg: 12px; }",
  );
  expect(transfer(root, incoming, "merge", true).structuredContent).toMatchObject({
    applied: false,
  });
  expect(projectTokens(root)).toEqual(before);
  transfer(root, incoming, "merge");
  const tokens = projectTokens(root);
  expect(exportTokens(tokens, "css")).toContain("#ff0000");
  expect(exportTokens(tokens, "tailwind")).toContain("--spacing: var(--spacing)");
  expect(exportTokens(tokens, "tailwind")).not.toContain("--spacing-base");
  for (const format of ["dtcg", "tailwind"] as const) {
    const again = parseTokens(format, exportTokens(tokens, format));
    expect(
      Object.values(again.tokens.collections).flatMap((c) => Object.values(c.variables)),
    ).toHaveLength(3);
  }
  const changed = parseTokens("tailwind", "@theme { --color-brand: #0000ff; }");
  transfer(root, changed, "merge");
  expect(exportTokens(projectTokens(root), "css")).toContain("#ff0000");
  transfer(root, changed, "replace");
  expect(exportTokens(projectTokens(root), "css")).toContain("#0000ff");
  expect(exportTokens(projectTokens(root), "css")).toContain("12px");
  expect(() => transfer(root, parseTokens("figma", "not JSON"), "merge")).toThrow();
});

it("previews and applies valid tokens alongside parser errors", () => {
  const root = projectWith([]);
  const incoming = parseTokens(
    "dtcg",
    JSON.stringify({
      brand: { $type: "color", $value: "#ff0000" },
      bad: { $type: "color", $value: 42 },
    }),
  );
  expect(incoming.issues).toContainEqual(expect.objectContaining({ severity: "error" }));
  for (const dryRun of [true, false]) {
    expect(transfer(root, incoming, "merge", dryRun).structuredContent).toMatchObject({
      applied: !dryRun,
      plan: { issues: incoming.issues, entries: [{ status: "added" }] },
    });
  }
  expect(exportTokens(projectTokens(root), "css")).toContain("#ff0000");
  expect(transfer(root, incoming, "merge").structuredContent).toMatchObject({ applied: false });
});

it("uses exact workspace origins, reserved tags and the enabled Tailwind config", () => {
  const project = projectWith([]);
  const full = "a".repeat(65536);
  expect(() => checkTailwindSize(project, full)).not.toThrow();
  addImport(project, { kind: "tailwind", css: "", version: "4" }, "agent");
  expect(() => checkTailwindSize(project, full)).toThrow();
  expect(() => checkTailwindSize(project, "a".repeat(65535))).not.toThrow();
  expect(() => checkTailwindSize(project, "é".repeat(32768))).toThrow();
  const origin = "https://cdn.example";
  const rules = readImportAllowlist({ importOrigins: [{ origin, allowConnect: false }] });
  expect(() => checkOrigins(rules, [origin])).not.toThrow();
  expect(() => checkOrigins(rules, [origin, origin + ".org"])).toThrow();
  expect(
    AddInput.safeParse({
      kind: "esm",
      projectId: randomUUID(),
      assetId: randomUUID(),
      registers: ["virta-card"],
    }).success,
  ).toBe(false);
  const root = projectWith([]);
  const id = addImport(root, { kind: "tailwind", version: "4", css: "@theme {}" }, "agent");
  expect(readTailwindImportCss(root)).toBe("@theme {}");
  expect(readVisualEditorSettings(root).writesTailwind).toBe(true);
  setImportEnabled(root, id, false, "agent");
  expect(readTailwindImportCss(root)).toBe("");
  setWriteTailwind(root, false);
  setImportEnabled(root, id, true, "agent");
  expect(readVisualEditorSettings(root).writesTailwind).toBe(true);
});

it("rejects malformed SVG input and invalid alias and Git branches", () => {
  expect(IconSources.safeParse({ bad: "<html/>" }).success).toBe(false);
  expect(IconSources.safeParse({ home: "<svg/>" }).success).toBe(true);
  const projectId = randomUUID();
  expect(
    agentInputs["asset.alias"].safeParse({ projectId, op: "set", alias: "logo" }).success,
  ).toBe(false);
  expect(
    agentInputs["import.git"].safeParse({
      projectId,
      op: "update",
      id: randomUUID(),
      repo: "https://github.com/acme/ui",
    }).success,
  ).toBe(false);
});
it("caps sensitive grants by the current project role", () => {
  const scopes = ["export", "git", "write"];
  expect(effectiveScopes(scopes, "viewer")).toEqual(["read", "export"]);
  expect(effectiveScopes(scopes, "guest-comment")).toEqual(["read"]);
  expect(effectiveScopes(scopes, "guest-edit")).not.toContain("git");
  expect(effectiveScopes([], "editor")).toEqual(["read"]);
});
