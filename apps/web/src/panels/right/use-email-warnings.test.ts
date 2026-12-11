import { emailLint, type EmailSource } from "@virta/render/email-lint";
import { describe, expect, it, vi } from "vitest";
import { sharedEmailLint } from "./use-email-warnings";

const SOURCE: EmailSource = { html: "<acme-card></acme-card>", css: "", js: "", managedCss: "" };

describe("sharedEmailLint", () => {
  it("runs once per source version for every view of the page", () => {
    const owner = {};
    const lint = vi.fn(emailLint);
    const first = sharedEmailLint(owner, SOURCE, [], lint);
    const second = sharedEmailLint(owner, { ...SOURCE }, [], lint);
    expect(lint).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    sharedEmailLint(owner, { ...SOURCE, css: ".a { color: var(--ink); }" }, [], lint);
    expect(lint).toHaveBeenCalledTimes(2);
    // New project variables are a new version too.
    sharedEmailLint(owner, { ...SOURCE, css: ".a { color: var(--ink); }" }, ["--ink"], lint);
    expect(lint).toHaveBeenCalledTimes(3);
    // Another page does not share the run.
    sharedEmailLint({}, SOURCE, [], lint);
    expect(lint).toHaveBeenCalledTimes(4);
  });

  it("keeps the last warnings of a sheet while it does not parse", () => {
    const owner = {};
    sharedEmailLint(owner, { ...SOURCE, html: "", css: ".a { float: left; }" }, [], emailLint);
    const typing = sharedEmailLint(
      owner,
      { ...SOURCE, html: "", css: ".a { float: left; } .b {" },
      [],
      emailLint,
    );
    expect(typing.map((warning) => warning.rule)).toEqual(["float"]);
  });
});
