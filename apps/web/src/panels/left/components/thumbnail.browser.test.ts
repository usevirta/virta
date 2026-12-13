import { compileComponents, expandHtml } from "@virta/components";
import { Component, newId } from "@virta/schema";
import { expect, it } from "vitest";
import { thumbnail } from "./thumbnail";

it("keeps slot fallbacks and defaults visible when a library card resizes", async () => {
  const component = Component.parse({
    id: newId(),
    name: "Booking",
    tag: "test-booking",
    encapsulation: "light",
    variants: [{ name: "size", values: ["large", "small"] }],
    props: [{ name: "label", type: "string", default: "Email" }],
    slots: [{ name: "brand" }, { name: "" }, { name: "menu", default: "More" }],
  });
  const { components } = compileComponents([
    {
      ...component,
      template:
        '<article><slot name="brand"><strong>Alto</strong></slot><slot>Destinations</slot><slot name="menu">Menu</slot><label>{{label}}<input></label></article>',
    },
  ]);
  const { html, css, js } = thumbnail(component);
  const expanded = expandHtml(html, components);
  const frame = document.createElement("iframe");
  frame.width = "120";
  frame.height = "58";
  frame.srcdoc = `<!doctype html><style>${css}
    :root{--surface:rgb(200, 220, 240)}
    test-booking[size=large] article{width:300px;height:120px;background:var(--surface)}
    </style>${expanded.html}<script type="module">${js}</script>`;
  document.body.append(frame);
  try {
    await expect
      .poll(() => frame.contentDocument?.querySelector("strong")?.textContent)
      .toBe("Alto");
    const article = frame.contentDocument!.querySelector("article")!;
    expect(article.textContent).toBe("AltoDestinationsMoreEmail");
    expect(frame.contentWindow!.getComputedStyle(article).backgroundColor).toBe(
      "rgb(200, 220, 240)",
    );
    for (const width of [120, 80]) {
      frame.width = String(width);
      await expect
        .poll(() => {
          const rect = article.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= width &&
            rect.bottom <= 58 &&
            rect.width > width * 0.8
          );
        })
        .toBe(true);
    }
  } finally {
    frame.remove();
  }
});
