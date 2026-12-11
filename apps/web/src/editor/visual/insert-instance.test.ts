import { describe, expect, it } from "vitest";
import { instanceMarkup } from "./insert-instance";

describe("instance markup", () => {
  it("starts with the first variant values, the prop defaults and a placeholder per slot", () => {
    expect(
      instanceMarkup({
        tag: "app-button",
        variants: [
          { name: "variant", values: ["primary", "secondary"] },
          { name: "size", values: ["md"] },
        ],
        props: [
          { name: "label", type: "string", default: 'Say "hi" & go' },
          { name: "block", type: "boolean", default: true },
          { name: "disabled", type: "boolean", default: false },
          { name: "count", type: "number", default: 3 },
          { name: "tone", type: "enum", options: ["calm", "loud"] },
          { name: "icon", type: "asset" },
        ],
        slots: [
          { name: "", default: "Place <order>" },
          { name: "badge", default: "New" },
          { name: "hint" },
        ],
      }),
    ).toBe(
      '<app-button variant="primary" size="md" label="Say &quot;hi&quot; &amp; go" block ' +
        'count="3" tone="calm">Place &lt;order&gt;<span slot="badge">New</span>' +
        '<span slot="hint">hint</span></app-button>',
    );
  });

  it("never writes a hostile name or value as markup", () => {
    expect(
      instanceMarkup({
        tag: "app-card",
        variants: [{ name: 'tone" onclick="alert(1)', values: ["a"] }],
        props: [
          { name: "title", type: "string", default: '"><script>alert(1)</script>' },
          { name: "x onmouseover=alert(1)", type: "string", default: "b" },
        ],
        slots: [
          { name: 'x" onclick="alert(1)', default: "bad" },
          { name: "media", default: "</span><img src=x onerror=alert(1)>" },
        ],
      }),
    ).toBe(
      '<app-card title="&quot;>&lt;script>alert(1)&lt;/script>">' +
        '<span slot="media">&lt;/span&gt;&lt;img src=x onerror=alert(1)&gt;</span></app-card>',
    );
    expect(() => instanceMarkup({ tag: 'x"><b', props: [], slots: [] })).toThrow();
  });

  it("writes a bare host for a component without props, variants or slots", () => {
    expect(instanceMarkup({ tag: "app-rule", props: [], slots: [] })).toBe("<app-rule></app-rule>");
  });
});
