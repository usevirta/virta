import { expect, it } from "vitest";
import { placeholderSamples, templateKeys } from "./placeholders";

it("keeps literal offsets and resolves section items, dotted names and falsy values", () => {
  const text =
    "Hi {{ user.name }} {{#rows}}{{id}} {{#flags}}{{.}}{{/flags}}{{/rows}} {{user.name}}";
  expect(templateKeys(text)).toEqual(["user.name", "rows"]);
  const tags = placeholderSamples(text, {
    user: { name: "Ada" },
    rows: [{ id: 0, flags: [false] }],
  });
  expect(tags.map((tag) => text.slice(tag.start, tag.end))).toEqual([
    "{{ user.name }}",
    "{{#rows}}",
    "{{id}}",
    "{{#flags}}",
    "{{.}}",
    "{{/flags}}",
    "{{/rows}}",
    "{{user.name}}",
  ]);
  expect(tags.map((tag) => tag.sample)).toEqual([
    "Ada",
    '[{"id":0,"flags":[false]}]',
    "0",
    "[false]",
    "false",
    "[false]",
    '[{"id":0,"flags":[false]}]',
    "Ada",
  ]);
});
it("ignores malformed and unsupported tags without swallowing valid children", () => {
  const text = "{{{raw}}} {{#open}} {{/other}} {{bad key}} {{!x}} {{a..b}} {{ok}} {{partial";
  expect(templateKeys(text)).toEqual(["ok"]);
  expect(placeholderSamples(text).map((tag) => tag.name)).toEqual(["ok"]);
  expect(placeholderSamples("{{constructor}}", {})[0]?.sample).toBeUndefined();
});
