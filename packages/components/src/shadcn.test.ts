import { Component, ComponentSource } from "@virta/schema";
import { expect, it } from "vitest";
import recipes from "../recipes/shadcn/recipes.json";
import { compileComponents } from "./definition";
import { expandHtml } from "./expand";

it.each(recipes)(
  "validates the $component.tag recipe and its light DOM template",
  ({ component, source }) => {
    expect(Component.parse(component)).toEqual(component);
    expect(ComponentSource.parse(source)).toEqual(source);
    expect(source.css).toContain(":host { display:");
    expect(component.encapsulation).toBe("light");
    const { components, diagnostics } = compileComponents([{ ...component, ...source }]);
    expect(diagnostics).toEqual([]);
    expect(components.get(component.tag)?.template.slotNames).toEqual(
      component.slots.map((slot) => slot.name),
    );
    const vids = Array.from(source.template.matchAll(/data-vid="([a-z0-9]{8})"/g), (m) => m[1]);
    expect(new Set(vids).size).toBe(source.template.match(/<[a-z]/g)?.length);
  },
);
it("has unique ids and compiles as one library", () => {
  expect(new Set(recipes.map((r) => r.component.id)).size).toBe(recipes.length);
  const compiled = compileComponents(
    recipes.map(({ component, source }) => ({ ...component, ...source })),
  );
  expect(compiled.diagnostics).toEqual([]);
  expect(compiled.components.size).toBe(recipes.length);
});

const library = compileComponents(
  recipes.map(({ component, source }) => ({ ...component, ...source })),
);
function render(html: string) {
  const result = expandHtml(html, library.components, { markers: false });
  expect(result.diagnostics).toEqual([]);
  return result.html;
}
it("renders native button state, type and accessible name", () => {
  expect(render("<ui-button></ui-button>")).not.toMatch(/ disabled=| aria-label=/);
  expect(render('<ui-button disabled type="submit" aria-label="Save"></ui-button>')).toContain(
    '<button type="submit" disabled="" aria-label="Save"',
  );
});
it.each(["input", "textarea"])("links visible labels and forwards native %s attributes", (tag) => {
  const html = render(
    `<ui-${tag} field-id="mail" label="Email" name="address" placeholder="Type here" required disabled></ui-${tag}>`,
  );
  expect(html).toContain('<label for="mail"');
  expect(html).toContain(`>Email<${tag}`);
  expect(html).toContain(
    'id="mail" name="address" required="" disabled="" placeholder="Type here"',
  );
  expect(render(`<ui-${tag}></ui-${tag}>`)).not.toMatch(/ required=| disabled=/);
});
it("defaults to polite status, decorative separators and initials", () => {
  const html = render("<ui-alert></ui-alert><ui-separator></ui-separator><ui-avatar></ui-avatar>");
  expect(html).toContain('role="status"');
  expect(html).toContain('role="none"');
  expect(html).toContain(">JD<");
  expect(html).not.toContain('src=""');
  const custom = render(
    '<ui-alert variant="alert"></ui-alert><ui-separator variant="separator"></ui-separator><ui-card heading-level="2"></ui-card><ui-avatar src="/ada.png" alt="Ada"></ui-avatar>',
  );
  for (const value of [
    'role="alert"',
    'role="separator"',
    'role="heading" aria-level="2"',
    'src="/ada.png" alt="Ada"',
  ])
    expect(custom).toContain(value);
});
