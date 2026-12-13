import { BOARD } from "@virta/schema/ops/test-utils";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { ApiProvider } from "../../app/api-context";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { actor, playPeer, presenceOn } from "../../test/fake-presence";
import { usePresencePeers, type PeerPresence } from "../presence";
import { AvatarBar } from "./AvatarBar";
import { SpotlightBanner } from "./SpotlightBanner";
import type { FollowApi } from "../follow";

const maya = actor("user-maya", "Maya Lin");
const me = actor("user-me", "Gabriele Rossi");
const mayaPeer: PeerPresence = { ...presenceOn(maya, BOARD), clientId: 7 };

function api(patch: Partial<FollowApi> = {}): FollowApi {
  return {
    following: null,
    spotlighting: false,
    follow: vi.fn(),
    stop: vi.fn(),
    spotlight: vi.fn(),
    ...patch,
  };
}

function tokenColor(token: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(--${token})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

describe("SpotlightBanner", () => {
  it("frames the canvas in the followed actor's color and stops on demand", async () => {
    const follow = api({ following: { clientId: 7, reason: "avatar", actor: maya } });
    await render(
      <div style={{ position: "relative", width: 900, height: 600 }}>
        <SpotlightBanner follow={follow} />
      </div>,
    );
    const banner = page.getByRole("status");
    await expect.element(banner.getByText(/Following/)).toHaveTextContent("Following Maya");
    const frame = document.querySelector(".pr-follow-frame") as HTMLElement;
    expect(getComputedStyle(frame).borderTopColor).toBe(tokenColor(maya.color));
    await banner.getByRole("button", { name: "Stop" }).click();
    expect(follow.stop).toHaveBeenCalledOnce();
  });

  it("names the presenter during a spotlight, and offers the presenter a way to end it", async () => {
    const screen = await render(
      <SpotlightBanner
        follow={api({ following: { clientId: 7, reason: "spotlight", actor: maya } })}
      />,
    );
    await expect
      .element(page.getByRole("status").getByText(/presenting/))
      .toHaveTextContent("Maya is presenting");

    const presenter = api({ spotlighting: true });
    await screen.rerender(<SpotlightBanner follow={presenter} />);
    const chip = page.getByRole("status");
    await expect.element(chip.getByText("Spotlight on: everyone sees your view")).toBeVisible();
    await chip.getByRole("button", { name: "Stop" }).click();
    expect(presenter.spotlight).toHaveBeenCalledWith(false);
  });
});

describe("AvatarBar with follow", () => {
  it("counts five agent connections once and scrolls the directory below spotlight", async () => {
    const awareness = new Awareness(new Y.Doc());
    const follow = api();
    const clients = Array.from({ length: 25 }, () => playPeer(awareness));
    const name = "test · maya";
    clients.forEach((client, i) => {
      const who =
        i < 5
          ? { ...actor(`session-${i}`, name, "agent"), agentId: "shared" }
          : actor(`user-${i}`, `Person ${i}`);
      client.set(presenceOn(who, BOARD));
    });
    function Live() {
      return <AvatarBar peers={usePresencePeers(awareness)} self={me} max={1} follow={follow} />;
    }
    const screen = await render(<Live />);
    try {
      await page.getByRole("button", { name: "21 more people" }).click();
      const modal = page.getByRole("dialog", { name: "People & spotlight" });
      await expect.element(modal.getByText("Who is here · 22")).toBeVisible();
      expect(modal.getByText(name, { exact: true }).elements()).toHaveLength(1);
      expect(modal.getByRole("button", { name: "Follow " + name }).elements()).toHaveLength(1);
      await expect.element(modal.getByText("5 connections")).toBeInTheDocument();
      const dialog = modal.element();
      const list = dialog.querySelector<HTMLElement>(".pr-list")!;
      const card = dialog.querySelector<HTMLElement>(".pr-spotlight")!;
      const header = modal.getByRole("heading").element();
      await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
      expect(dialog.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
      expect(getComputedStyle(list).overflowY).toBe("auto");
      const tops = () => [header, card].map((node) => node.getBoundingClientRect().top);
      const before = tops();
      list.scrollTop = list.scrollHeight;
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(tops()).toEqual(before);
      expect(list.lastElementChild!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        list.getBoundingClientRect().bottom + 1,
      );
    } finally {
      await screen.unmount();
      clients.forEach((client) => client.leave());
      awareness.destroy();
    }
  });

  it("follows an actor from People & spotlight and rings the followed avatar", async () => {
    const follow = api();
    const screen = await render(<AvatarBar peers={[mayaPeer]} self={me} follow={follow} />);
    await page.getByRole("button", { name: "Maya Lin" }).click();
    await page.getByRole("button", { name: "Follow Maya" }).click();
    expect(follow.follow).toHaveBeenCalledWith(mayaPeer);

    const following = api({ following: { clientId: 7, reason: "avatar", actor: maya } });
    await screen.rerender(<AvatarBar peers={[mayaPeer]} self={me} follow={following} />);
    expect(document.querySelector(".pr-avatars .is-following")).not.toBeNull();
    await page.getByRole("button", { name: "Stop following" }).click();
    expect(following.stop).toHaveBeenCalledOnce();
  });

  it("starts a spotlight from the current user's avatar", async () => {
    const follow = api();
    await render(<AvatarBar peers={[mayaPeer]} self={me} follow={follow} />);
    await page.getByRole("button", { name: "Gabriele Rossi (you)" }).click();
    await page.getByRole("button", { name: "Start spotlight" }).click();
    expect(follow.spotlight).toHaveBeenCalledWith(true);
  });
});

it("opens the directory from overflow and moves a member offline when their last tab leaves", async () => {
  const path = "/projects/demo/threads/people";
  const { client, calls } = fakeApi({
    ["GET " + path]: () =>
      jsonResponse([
        { id: me.id, name: me.name },
        { id: maya.id, name: maya.name },
        { id: "noa", name: "Noa" },
      ]),
  });
  const follow = api();
  const view = (peers: PeerPresence[]) => (
    <ApiProvider client={client}>
      <AvatarBar directoryPath={path} peers={peers} max={1} self={me} follow={follow} />
    </ApiProvider>
  );
  const extra = { ...mayaPeer, clientId: 9, actor: actor("user-lin", "Lin") };
  const screen = await render(view([mayaPeer, { ...mayaPeer, clientId: 8 }, extra]));
  expect(calls).toHaveLength(0);
  await page.getByRole("button", { name: "2 more people" }).click();
  const modal = page.getByRole("dialog", { name: "People & spotlight" });
  await expect.element(modal.getByText("Noa")).toBeVisible();
  await expect.element(modal.getByText("Who is here · 3")).toBeVisible();
  await expect.element(modal.getByRole("button", { name: "Follow Noa" })).not.toBeInTheDocument();
  await screen.rerender(view([]));
  await expect.element(modal.getByText("Maya Lin")).toBeVisible();
  await expect.element(modal.getByRole("button", { name: "Follow Maya" })).not.toBeInTheDocument();
});
