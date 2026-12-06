import { createPresencePublisher, NodeId, type Node } from "@virta/schema";
import { BOARD, projectWith } from "@virta/schema/ops/test-utils";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createPeerStore } from "../../collab/presence";
import { RemoteSelections } from "../../collab/ui/RemoteSelections";
import { actor, playPeer, presenceOn } from "../../test/fake-presence";
import { ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { TextLockContext, useTextLock } from "./cooperative-lock";

const STICKY = NodeId.parse("sticky000001");
const maya = actor("user-maya", "Maya Lin");
const me = actor("user-me", "Gabriele Rossi");

const sticky = {
  id: STICKY,
  type: "sticky",
  x: 100,
  y: 80,
  w: 240,
  h: 240,
  rotation: 0,
  locked: false,
  text: "Ship it",
  color: "#ffe58a",
} as Node;

describe("text lock indicator", () => {
  it("tags a node another actor is editing with their name, once", async () => {
    const editing = presenceOn(maya, BOARD, {
      selection: { nodeIds: [STICKY], vid: null },
      editing: { kind: "node", id: STICKY },
    });
    await render(
      <div style={{ position: "relative", width: 900, height: 600 }}>
        <RemoteSelections
          project={projectWith([sticky])}
          boardId={BOARD}
          peers={[{ ...editing, clientId: 3 }]}
          camera={createCameraStore()}
        />
      </div>,
    );
    const outlines = page.getByTestId("remote-selection");
    await expect.element(outlines.first()).toHaveTextContent("Maya is editing");
    expect(outlines.elements()).toHaveLength(1);
    expect((outlines.first().element() as HTMLElement).dataset["kind"]).toBe("editing");
  });
});

describe("useTextLock", () => {
  function Sticky() {
    const lock = useTextLock(STICKY);
    const [open, setOpen] = useState(false);
    return (
      <div>
        <span data-testid="holder">{lock.holder?.actor.name ?? "free"}</span>
        <button
          type="button"
          onClick={() => {
            setOpen(lock.begin());
          }}
        >
          Edit
        </button>
        <span data-testid="editor">{open ? "open" : "closed"}</span>
      </div>
    );
  }

  it("does not open the editor while a peer edits the node and says who does", async () => {
    const awareness = new Awareness(new Y.Doc());
    const publisher = createPresencePublisher(awareness, me, { intervalMs: 0 });
    const other = playPeer(awareness);
    other.set(presenceOn(maya, BOARD, { editing: { kind: "node", id: STICKY } }));
    await render(
      <ToastProvider>
        <TextLockContext value={{ peers: createPeerStore(awareness), publisher }}>
          <Sticky />
        </TextLockContext>
      </ToastProvider>,
    );
    await expect.element(page.getByTestId("holder")).toHaveTextContent("Maya Lin");
    await page.getByRole("button", { name: "Edit" }).click();
    await expect.element(page.getByText("Maya is editing this text")).toBeVisible();
    await expect.element(page.getByTestId("editor")).toHaveTextContent("closed");
    expect(publisher.getState().editing).toBeNull();

    other.set(presenceOn(maya, BOARD));
    await expect.element(page.getByTestId("holder")).toHaveTextContent("free");
    await page.getByRole("button", { name: "Edit" }).click();
    await expect.element(page.getByTestId("editor")).toHaveTextContent("open");
    expect(publisher.getState().editing).toEqual({ kind: "node", id: STICKY });
  });
});
