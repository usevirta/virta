import { BOARD } from "@virta/schema/ops/test-utils";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { actor, presenceOn } from "../../test/fake-presence";
import { AvatarBar } from "./AvatarBar";
import { SpotlightBanner } from "./SpotlightBanner";
import type { FollowApi } from "../follow";
import type { PeerPresence } from "../presence";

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
  it("follows an actor from their card and rings the followed avatar", async () => {
    const follow = api();
    const screen = await render(<AvatarBar peers={[mayaPeer]} self={me} follow={follow} />);
    await page.getByRole("button", { name: "Maya Lin" }).click();
    await page.getByRole("button", { name: "Follow Maya" }).click();
    expect(follow.follow).toHaveBeenCalledWith(mayaPeer);

    const following = api({ following: { clientId: 7, reason: "avatar", actor: maya } });
    await screen.rerender(<AvatarBar peers={[mayaPeer]} self={me} follow={following} />);
    expect(page.getByRole("img", { name: "Maya Lin" }).element().classList).toContain(
      "is-following",
    );
    await page.getByRole("button", { name: "Maya Lin" }).click();
    await page.getByRole("button", { name: "Stop following" }).click();
    expect(following.stop).toHaveBeenCalledOnce();
  });

  it("starts a spotlight from this user's card", async () => {
    const follow = api();
    await render(<AvatarBar peers={[mayaPeer]} self={me} follow={follow} />);
    await page.getByRole("button", { name: "Gabriele Rossi (you)" }).click();
    await page.getByRole("button", { name: "Spotlight me" }).click();
    expect(follow.spotlight).toHaveBeenCalledWith(true);
  });
});
