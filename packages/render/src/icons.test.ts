import { IconSet } from "@virta/schema";
import { expect, it } from "vitest";
import { composeFrameDocument } from "./compose";
import { iconReferences } from "./icons";

it("places resolved icons in the frame before the runtime, escaping the signed URL", () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const iconRefs = iconReferences([
    IconSet.parse({ id: "icons0000001", name: "ui", icons: { home: id } }),
  ]);
  const html = composeFrameDocument({
    mode: "editor",
    renderOrigin: "https://render.test",
    runtimeVersion: "1234567890abcdef",
    source: { html: '<virta-icon name="ui/home"></virta-icon>', js: "", css: "", managedCss: "" },
    iconRefs,
    resolveAsset: (ref) =>
      ref.kind === "id" && ref.id === id ? "https://render.test/signed?x=1&y=2" : undefined,
  });
  expect(html).toContain(
    'data-virta-icons="{&quot;ui/home&quot;:&quot;https://render.test/signed?x=1&amp;y=2&quot;}"',
  );
  expect(html.indexOf("data-virta-icons")).toBeLessThan(html.indexOf("<script"));
});
