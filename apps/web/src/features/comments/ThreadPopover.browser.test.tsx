import { BOARD } from "@virta/schema/ops/test-utils";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { CommentComposer } from "./CommentComposer";
import { Reactions } from "./Reactions";
import { ThreadPopover } from "./ThreadPopover";

it("inserts a mention node by keyboard and sends its project user id", async () => {
  const person = { id: crypto.randomUUID(), name: "Ada" };
  const send = vi.fn(() => Promise.resolve());
  const screen = await render(
    <CommentComposer selfName="Grace" name={() => person.name} people={[person]} onSend={send} />,
  );
  await expect.element(page.getByRole("img", { name: "Grace" })).toBeVisible();
  await page.getByRole("textbox").fill("Hi @ad");
  await expect.element(page.getByRole("option", { name: "Ada" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("textbox")).toHaveValue("Hi @Ada ");
  await page.getByRole("button", { name: "Send" }).click();
  expect(send).toHaveBeenCalledWith({
    nodes: [
      { type: "text", text: "Hi " },
      { type: "mention", userId: person.id },
      { type: "text", text: " " },
    ],
  });
  await screen.unmount();
});

it("toggles the current user's reaction without removing another user's count", async () => {
  const emoji = "👍";
  function Example() {
    const [mine, setMine] = useState(false);
    return (
      <Reactions
        self="me"
        reactions={[{ emoji, userId: "other" }, ...(mine ? [{ emoji, userId: "me" }] : [])]}
        writable
        onToggle={(_, add) => setMine(add)}
      />
    );
  }
  const screen = await render(<Example />);
  const button = page.getByRole("button", { name: /👍/ });
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByRole("button", { name: `${emoji} 2` })).toBeVisible();
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByRole("button", { name: `${emoji} 1` })).toBeVisible();
  await screen.unmount();
});

it("marks a view-only guest's thread read without offering writes or fetching suggestions", async () => {
  const id = crypto.randomUUID(),
    self = crypto.randomUUID();
  const path = "/projects/" + crypto.randomUUID() + "/threads";
  const anchor = { kind: "board" as const, boardId: BOARD, x: 1, y: 2 };
  const { calls, client } = fakeApi({
    ["GET " + path + "/" + id]: jsonResponse({
      people: [{ id: self, name: "Ada" }],
      comments: [
        {
          id: crypto.randomUUID(),
          authorId: self,
          authorKind: "agent",
          createdAt: new Date().toISOString(),
          editedAt: null,
          body: { nodes: [{ type: "text", text: "A note" }] },
          reactions: [],
        },
      ],
    }),
    ["PUT " + path + "/" + id + "/read"]: new Response(null, { status: 204 }),
  });
  const screen = await render(
    <ApiProvider client={client}>
      <ThreadPopover
        anchor={anchor}
        thread={{
          number: 12,
          id,
          anchor,
          creatorName: "Ada",
          authorKind: "agent",
          count: 1,
          status: "open",
          unread: true,
        }}
        missing={false}
        close={vi.fn()}
        created={vi.fn()}
        path={path}
        self={self}
        events={null}
        writable={false}
        refresh={vi.fn()}
      />
    </ApiProvider>,
  );
  await expect.element(page.getByText("#12")).toBeVisible();
  await expect.element(page.getByText("A note")).toBeVisible();
  await expect.element(page.getByText("Agent", { exact: true })).toBeVisible();
  await expect.poll(() => calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
  expect(calls.at(-1)?.url).toBe(path + "/" + id + "/read");
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  await screen.unmount();
});
