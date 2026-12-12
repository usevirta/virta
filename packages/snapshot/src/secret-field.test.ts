import { afterEach, expect, it, vi } from "vitest";
import { runAction } from "./actions/dispatch";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["password", ""],
  ["text", "section-login ONE-TIME-CODE"],
  ["text", "new-password"],
])("rejects typing into a resolved %s field with autocomplete %s", async (type, autocomplete) => {
  class Input {
    type = type;
    getAttribute(name: string) {
      return name === "autocomplete" ? autocomplete : null;
    }
  }
  vi.stubGlobal("HTMLInputElement", Input);
  const doc = { querySelector: () => new Input() } as unknown as Document;
  await expect(
    runAction(
      doc,
      { t: "type", target: { fallback: { css: "#field" } }, replace: true, text: "123456" },
      { rejectSecretFields: true },
    ),
  ).rejects.toThrow("Cannot record a secret field");
});
