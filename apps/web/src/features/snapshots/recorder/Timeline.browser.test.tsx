import { Action } from "@virta/schema";
import { useState } from "react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Timeline } from "./Timeline";

it("edits text, inserts a wait and a forced state, reorders and removes steps", async () => {
  let latest: Action[] = [Action.parse({ t: "type", text: "old", target: { vid: "abcd1234" } })];
  function Harness() {
    const [actions, setActions] = useState(latest);
    return (
      <Timeline
        actions={actions}
        onChange={(next) => {
          latest = next;
          setActions(next);
        }}
      />
    );
  }
  await render(<Harness />);
  await page.getByLabelText("Typed text").fill("new");
  await page.getByRole("button", { name: "Insert wait" }).click();
  await page.getByLabelText("Wait in milliseconds").fill("300");
  await page.getByLabelText("Target vid").fill("abcd1234");
  await page.getByRole("button", { name: "Force hover" }).click();
  await page.getByRole("button", { name: "Move step up" }).nth(2).click();
  await page.getByRole("button", { name: "Move step down" }).nth(0).click();
  expect(latest).toMatchObject([
    { t: "forceState", states: ["hover"] },
    { t: "type", text: "new" },
    { t: "wait", ms: 300 },
  ]);
  await page.getByRole("button", { name: "Remove step" }).nth(2).click();
  expect(latest).toHaveLength(2);
});
