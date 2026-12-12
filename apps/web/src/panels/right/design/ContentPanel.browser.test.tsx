import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { assetFixture, fakeProjectAssets } from "../../left/assets/assets-test-utils";
import { contentFields } from "./ContentPanel";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";

const HTML =
  '<main data-vid="mc8r3t2n"><h1 class="title" data-vid="tl2y8c4r">Your cart</h1>' +
  '<img src="asset://product/overshirt" alt="Overshirt" data-track="hero" data-vid="im5g7h2k">' +
  '<p data-vid="pr6q2w9e">Total <b data-vid="bd3k8m1z">$12</b></p></main>';
const RECT = { x: 0, y: 0, width: 300, height: 40 };

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup(options: Parameters<typeof renderDesignTab>[1] = {}) {
  const tab = await renderDesignTab({ [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) }, options);
  cleanup = () => {
    tab.locks.stop();
    options.assets?.stop();
  };
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  const html = () => tab.source().getText("html").toJSON();
  const select = async (vid: string, tag: string) => {
    tab.modes.selectElement(FRAME, { vid, tag, rect: RECT });
    await expect.element(tab.screen.getByTestId("design-content")).toBeVisible();
    await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  };
  return { ...tab, html, select };
}

describe("ContentPanel", () => {
  it("writes asset://<id> to src when an asset is picked", async () => {
    const assetId = "c0c0c0c0-0000-4000-8000-000000000001";
    const { store } = fakeProjectAssets({
      assets: [assetFixture({ id: assetId, name: "overshirt-sand.png" })],
      aliases: [{ alias: "product-overshirt", assetId }],
    });
    store.start();
    const { screen, html, select } = await setup({ assets: store });
    await select("im5g7h2k", "img");

    await screen
      .getByTestId("design-content")
      .getByRole("button", { name: "Choose from assets" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Choose an asset" });
    await dialog.getByRole("listitem").getByText("overshirt-sand.png").click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("textbox", { name: "src" }))
      .toHaveValue(`asset://${assetId}`);
    expect(html()).toContain(`src="asset://${assetId}"`);
  });

  it("writes the edited text to html", async () => {
    const { screen, html, select } = await setup();
    await select("tl2y8c4r", "h1");
    const text = screen.getByRole("textbox", { name: "Text" });
    await expect.element(text).toHaveValue("Your cart");
    await userEvent.fill(text, "Your bag & more");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(html()).toContain('<h1 class="title" data-vid="tl2y8c4r">Your bag &amp; more</h1>');
  });

  it("offers no text field for an element with child elements", async () => {
    const { screen, select } = await setup();
    await select("pr6q2w9e", "p");
    await expect.element(screen.getByRole("textbox", { name: "Text" })).not.toBeInTheDocument();
  });

  it("edits alt and a custom attribute, adds and removes attributes", async () => {
    const { screen, html, select } = await setup();
    await select("im5g7h2k", "img");
    await expect
      .element(screen.getByRole("textbox", { name: "src" }))
      .toHaveValue("asset://product/overshirt");

    await userEvent.fill(screen.getByRole("textbox", { name: "alt" }), "Sand linen overshirt");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('alt="Sand linen overshirt"');

    await userEvent.fill(screen.getByRole("textbox", { name: "data-track" }), "hero-image");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('data-track="hero-image"');

    await screen.getByRole("button", { name: "Add attribute" }).click();
    await userEvent.keyboard("loading");
    await userEvent.fill(screen.getByRole("textbox", { name: "Value" }), "lazy");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('loading="lazy"');

    await screen.getByRole("button", { name: "Remove data-track" }).click();
    expect(html()).not.toContain("data-track");
    // An empty alt stays: it marks a decorative image.
    await userEvent.fill(screen.getByRole("textbox", { name: "alt" }), "");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('alt=""');
  });

  it("shows data-vid read-only and never edits it", async () => {
    const { screen, html, select } = await setup();
    await select("im5g7h2k", "img");
    const vid = screen.getByRole("textbox", { name: "data-vid" });
    await expect.element(vid).toHaveValue("im5g7h2k");
    await expect.element(vid).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Remove data-vid" }))
      .not.toBeInTheDocument();
    // Typing it as a new attribute is refused as well.
    await screen.getByRole("button", { name: "Add attribute" }).click();
    await userEvent.keyboard("data-vid");
    await userEvent.fill(screen.getByRole("textbox", { name: "Value" }), "zzzzzzzz");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText(/not valid here/)).toBeVisible();
    expect(html()).toContain('data-vid="im5g7h2k"');
    expect(html()).not.toContain("zzzzzzzz");
  });

  it("keeps the managed class when the classes are edited", async () => {
    const { screen, html, select, source } = await setup();
    source().getText("html").delete(0, html().length);
    source()
      .getText("html")
      .insert(0, '<h1 class="title virta-tl2y8c4r" data-vid="tl2y8c4r">Hi</h1>');
    await select("tl2y8c4r", "h1");
    const classes = screen.getByRole("textbox", { name: "class" });
    await expect.element(classes).toHaveValue("title");
    await expect.element(screen.getByText(".virta-tl2y8c4r")).toBeVisible();
    await userEvent.fill(classes, "title hero");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('class="title hero virta-tl2y8c4r"');
  });

  it("never turns an added class attribute against the managed class", async () => {
    const { screen, html, select, source } = await setup();
    source().getText("html").delete(0, html().length);
    source()
      .getText("html")
      .insert(0, '<h1 class="title virta-tl2y8c4r" data-vid="tl2y8c4r">Hi</h1>');
    await select("tl2y8c4r", "h1");
    await screen.getByRole("button", { name: "Add attribute" }).click();
    await userEvent.keyboard("class");
    await userEvent.fill(screen.getByRole("textbox", { name: "Value" }), "x");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('class="x virta-tl2y8c4r"');
  });

  it("shows a peer's edit in a focused field and leaves it alone on blur", async () => {
    const { screen, html, select, source } = await setup();
    await select("im5g7h2k", "img");
    const alt = screen.getByRole("textbox", { name: "alt" });
    await alt.click();
    expect(document.activeElement).toBe(alt.element());
    const text = source().getText("html");
    const at = html().indexOf("Overshirt");
    source().transact(() => {
      text.delete(at, "Overshirt".length);
      text.insert(at, "Peer alt");
    });
    await expect.element(alt).toHaveValue("Peer alt");
    await userEvent.keyboard("{Tab}");
    expect(html()).toContain('alt="Peer alt"');
  });

  it("writes nothing when the lock is lost while a field is being edited", async () => {
    const { screen, html, select, locks } = await setup();
    await select("im5g7h2k", "img");
    const alt = screen.getByRole("textbox", { name: "alt" });
    await userEvent.fill(alt, "Typed before the lock went");
    locks.stop();
    await expect.element(alt).toBeDisabled();
    await expect.element(alt).toHaveValue("Overshirt");
    await userEvent.keyboard("{Tab}");
    expect(html()).toContain('alt="Overshirt"');
  });

  it("commits a focused field to its own element when another one is selected", async () => {
    const { screen, html, select, modes } = await setup();
    await select("im5g7h2k", "img");
    await userEvent.fill(screen.getByRole("textbox", { name: "alt" }), "Hero image");
    await screen.getByRole("button", { name: "Select main" }).click();
    expect(modes.getSnapshot().element?.vid).toBe("mc8r3t2n");
    expect(html()).toContain('alt="Hero image" data-track="hero" data-vid="im5g7h2k"');
    expect(html()).toContain('<main data-vid="mc8r3t2n">');
  });

  it("escapes quotes and ampersands in attribute values", async () => {
    const { screen, html, select } = await setup();
    await select("im5g7h2k", "img");
    const track = screen.getByRole("textbox", { name: "data-track" });
    await userEvent.fill(track, 'say "hi" & <bye>');
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('data-track="say &quot;hi&quot; &amp; &lt;bye&gt;"');
    await expect.element(track).toHaveValue('say "hi" & <bye>');
  });
});

describe("content fields", () => {
  it("lists the attributes that matter for the tag first", () => {
    expect(contentFields("img")).toEqual(["src", "alt", "id", "aria-label"]);
    expect(contentFields("a")).toEqual(["href", "id", "aria-label"]);
    expect(contentFields("div")).toEqual(["id", "aria-label"]);
  });
});
