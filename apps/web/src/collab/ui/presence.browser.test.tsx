import { BoardId, type NodeId, type Vid } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createCameraStore } from "../../canvas/camera";
import { actor, playPeer, presenceOn } from "../../test/fake-presence";
import { usePresencePeers, type PeerPresence } from "../presence";
import { AvatarBar } from "./AvatarBar";
import { RemoteCursors } from "./RemoteCursors";
import { RemoteSelections, type ElementRectLookup } from "./RemoteSelections";
import type { ReactNode } from "react";

const OTHER_BOARD = BoardId.parse("board0000002");
const FRAME_A = "framea000001" as NodeId;
const FRAME_B = "frameb000001" as NodeId;
const BUTTON = "button01" as Vid;

const maya = actor("user-maya", "Maya Lin");
const theo = actor("user-theo", "Theo Park");
const noa = actor("user-noa", "Noa Levi");
const deskAgent = actor("session-desk-agent", "Desk Agent · Maya", "agent");
const me = actor("user-me", "Gabriele Rossi");

let nextClient = 100;
function peer(state: ReturnType<typeof presenceOn>): PeerPresence {
  nextClient += 1;
  return { ...state, clientId: nextClient };
}

/** A fixed-size canvas, as the viewport gives its overlays. */
function Canvas({ children }: { children: ReactNode }) {
  return <div style={{ position: "relative", width: 900, height: 600 }}>{children}</div>;
}

/** The computed value of a color token, for comparing with what an element paints. */
function tokenColor(token: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(--${token})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

describe("AvatarBar", () => {
  it("collapses the avatars past the limit into +N and shows this user last", async () => {
    const people = ["a", "b", "c", "d", "e", "f"].map((id) => actor(`user-${id}`, `Person ${id}`));
    const peers = people.map((who) => peer(presenceOn(who, BOARD)));
    await render(<AvatarBar peers={peers} self={me} max={4} />);
    const bar = page.getByRole("group", { name: "People in this project" });
    await expect.element(bar).toBeVisible();
    const avatars = bar.getByRole("img").elements();
    expect(avatars.map((avatar) => avatar.getAttribute("aria-label"))).toEqual([
      "Person a",
      "Person b",
      "Person c",
      "3 more people",
      "Gabriele Rossi (you)",
    ]);
    await expect.element(bar.getByRole("img", { name: "3 more people" })).toHaveTextContent("+3");
  });

  it("shows every actor once, never this user among the others", async () => {
    const peers = [
      peer(presenceOn(maya, BOARD)),
      peer(presenceOn(maya, OTHER_BOARD)),
      peer(presenceOn(me, BOARD)),
      peer(presenceOn(deskAgent, BOARD)),
    ];
    await render(<AvatarBar peers={peers} self={me} />);
    const bar = page.getByRole("group", { name: "People in this project" });
    expect(
      bar
        .getByRole("img")
        .elements()
        .map((avatar) => avatar.getAttribute("aria-label")),
    ).toEqual(["Maya Lin", "Desk Agent · Maya", "Gabriele Rossi (you)"]);
    expect(bar.getByText("+", { exact: false }).query()).toBeNull();
  });

  it("gives agents the hexagon in the agent color and people a stable collaborator color", async () => {
    await render(
      <AvatarBar
        peers={[peer(presenceOn(maya, BOARD)), peer(presenceOn(deskAgent, BOARD))]}
        self={me}
      />,
    );
    const agent = page.getByRole("img", { name: "Desk Agent · Maya" }).element();
    expect(agent.classList).toContain("v-avatar--agent");
    expect(getComputedStyle(agent).backgroundColor).toBe(tokenColor("agent"));
    const person = page.getByRole("img", { name: "Maya Lin" }).element();
    expect(person.classList).not.toContain("v-avatar--agent");
    expect(getComputedStyle(person).backgroundColor).toBe(tokenColor(maya.color));
    expect(maya.color).toBe(actor("user-maya", "Maya").color);
    const self = page.getByRole("img", { name: "Gabriele Rossi (you)" }).element();
    expect(getComputedStyle(self).backgroundColor).toBe(tokenColor("me"));
  });
});

describe("RemoteCursors", () => {
  it("shows cursors only for actors on the same board, each with its name", async () => {
    const camera = createCameraStore({ x: 50, y: 20, zoom: 2 });
    const peers = [
      peer(presenceOn(maya, BOARD, { cursor: { x: 100, y: 40 } })),
      peer(presenceOn(theo, OTHER_BOARD, { cursor: { x: 10, y: 10 } })),
      peer(presenceOn(noa, BOARD)),
      peer(presenceOn(deskAgent, BOARD, { cursor: { x: 10, y: 10 } })),
      { ...peer(presenceOn(deskAgent, BOARD, { cursor: { x: 0, y: 0 } })), activity: 2 },
    ];
    await render(
      <Canvas>
        <RemoteCursors peers={peers} boardId={BOARD} camera={camera} />
      </Canvas>,
    );
    const cursors = page.getByTestId("remote-cursor");
    await expect.element(cursors.first()).toBeVisible();
    expect(cursors.elements().map((cursor) => cursor.textContent)).toEqual([
      "Maya",
      "Desk Agent · Maya",
    ]);
    // Board (100, 40) at zoom 2 from (50, 20) is (250, 100) on the canvas.
    expect(cursors.first().element().style.transform).toBe("translate(250px, 100px)");
    const agent = cursors.last().element();
    expect(agent.style.transform).toBe("translate(50px, 20px)");
    expect(agent.classList).toContain("pr-cursor--agent");
    expect(getComputedStyle(agent.querySelector("path") as Element).fill).toBe(tokenColor("agent"));
    expect(getComputedStyle(cursors.first().element().querySelector("path") as Element).fill).toBe(
      tokenColor(maya.color),
    );
  });

  it("follows the awareness: a peer that moves to another board or leaves loses its cursor", async () => {
    const awareness = new Awareness(new Y.Doc());
    const camera = createCameraStore();
    function Live() {
      return <RemoteCursors peers={usePresencePeers(awareness)} boardId={BOARD} camera={camera} />;
    }
    const other = playPeer(awareness);
    other.set(presenceOn(maya, BOARD, { cursor: { x: 30, y: 30 } }));
    await render(
      <Canvas>
        <Live />
      </Canvas>,
    );
    await expect.element(page.getByText("Maya")).toBeVisible();
    other.set(presenceOn(maya, OTHER_BOARD, { cursor: { x: 30, y: 30 } }));
    await expect.element(page.getByText("Maya")).not.toBeInTheDocument();
    other.set(presenceOn(maya, BOARD, { cursor: { x: 30, y: 30 } }));
    await expect.element(page.getByText("Maya")).toBeVisible();
    // A malformed presence is ignored, the cursor goes away with the peer's valid state.
    other.set({ actor: maya, cursor: { x: 1, y: 1 } });
    await expect.element(page.getByText("Maya")).not.toBeInTheDocument();
    other.leave();
  });
});

describe("RemoteSelections", () => {
  const project = () =>
    projectWith([
      frame(FRAME_A, { x: 100, y: 50, w: 400, h: 300 }),
      frame(FRAME_B, { x: 700, y: 50, w: 400, h: 300 }),
    ]);

  it("outlines the nodes other actors selected on this board, in their color, with their name", async () => {
    const camera = createCameraStore();
    const peers = [
      peer(presenceOn(maya, BOARD, { selection: { nodeIds: [FRAME_A], vid: null } })),
      peer(presenceOn(maya, BOARD, { selection: { nodeIds: [FRAME_B], vid: null } })),
      peer(presenceOn(theo, OTHER_BOARD, { selection: { nodeIds: [FRAME_B], vid: null } })),
    ];
    await render(
      <Canvas>
        <RemoteSelections project={project()} boardId={BOARD} peers={peers} camera={camera} />
      </Canvas>,
    );
    const outlines = page.getByTestId("remote-selection");
    await expect.element(outlines.first()).toHaveTextContent("Maya");
    expect(outlines.elements()).toHaveLength(1);
    const outline = outlines.first().element() as HTMLElement;
    expect(outline.dataset["kind"]).toBe("node");
    expect([outline.style.left, outline.style.top, outline.style.width]).toEqual([
      "100px",
      "50px",
      "400px",
    ]);
    expect(getComputedStyle(outline).outlineColor).toBe(tokenColor(maya.color));
  });

  it("outlines a remotely selected element on the right frame from the frame's rects", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 0.5 });
    const rects: Record<string, { x: number; y: number; w: number; h: number }> = {
      [`${FRAME_B}:${BUTTON}`]: { x: 40, y: 20, w: 120, h: 40 },
    };
    const lookups: string[] = [];
    const elementRect: ElementRectLookup = (frameId, vid) => {
      lookups.push(`${frameId}:${vid}`);
      return rects[`${frameId}:${vid}`] ?? null;
    };
    const peers = [
      peer(presenceOn(deskAgent, BOARD, { selection: { nodeIds: [FRAME_B], vid: BUTTON } })),
    ];
    await render(
      <Canvas>
        <RemoteSelections
          project={project()}
          boardId={BOARD}
          peers={peers}
          camera={camera}
          elementRect={elementRect}
        />
      </Canvas>,
    );
    const outline = page.getByTestId("remote-selection");
    await expect.element(outline).toHaveTextContent("Desk Agent · Maya");
    expect(lookups).toContain(`${FRAME_B}:${BUTTON}`);
    const element = outline.element() as HTMLElement;
    expect(element.dataset["kind"]).toBe("element");
    // Frame B at (700, 50) plus the element at (40, 20), at zoom 0.5.
    expect([
      element.style.left,
      element.style.top,
      element.style.width,
      element.style.height,
    ]).toEqual(["370px", "35px", "60px", "20px"]);
    expect(getComputedStyle(element).outlineColor).toBe(tokenColor("agent"));
  });

  it("falls back to the frame outline when the frame does not know the element", async () => {
    const peers = [
      peer(presenceOn(maya, BOARD, { selection: { nodeIds: [FRAME_A], vid: BUTTON } })),
    ];
    await render(
      <Canvas>
        <RemoteSelections
          project={project()}
          boardId={BOARD}
          peers={peers}
          camera={createCameraStore()}
          elementRect={() => null}
        />
      </Canvas>,
    );
    const outline = page.getByTestId("remote-selection");
    await expect.element(outline).toHaveAttribute("data-kind", "node");
  });
});
