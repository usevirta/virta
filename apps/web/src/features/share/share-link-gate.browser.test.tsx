import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { errorResponse, jsonResponse } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";

it("asks a signed-out commenter for a name and a link password before opening a project", async () => {
  const token = "x".repeat(43);
  const { calls } = await renderApp("/s#" + token, {
    "GET /auth/me": errorResponse(401, "unauthenticated"),
    "POST /share-links/open": jsonResponse({
      status: "challenge",
      password: true,
      needName: true,
      signIn: false,
    }),
  });
  await page.getByPlaceholder("Your name").fill("Lena");
  await page.getByPlaceholder("Password").fill("secret");
  await page.getByRole("button", { name: "Open shared project" }).click();
  await expect.poll(() => calls.at(-1)?.body).toEqual({ token, name: "Lena", password: "secret" });
});
it("shows a generic denial for unavailable links", async () => {
  await renderApp("/s#" + "x".repeat(43), {
    "GET /auth/me": errorResponse(401, "unauthenticated"),
    "POST /share-links/open": errorResponse(403, "forbidden"),
  });
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This link is invalid, expired or revoked.");
});

it("explains the retry window when a share is temporarily locked", async () => {
  await renderApp("/s#" + "x".repeat(43), {
    "GET /auth/me": errorResponse(401, "unauthenticated"),
    "POST /share-links/open": errorResponse(429, "rate_limited", { "Retry-After": "120" }),
  });
  await expect
    .element(page.getByRole("alert").getByText(/Try again in 120 seconds\./))
    .toBeVisible();
});

it("offers to reopen a shared project after session expiry", async () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(errorResponse(401, "unauthenticated")));
  try {
    await renderApp("/s#" + "x".repeat(43), {
      "GET /auth/me": errorResponse(401, "unauthenticated"),
      "POST /share-links/open": jsonResponse({
        status: "ready",
        session: "share:" + "s".repeat(43),
        userId: id,
        projectId: id,
        name: "Reviewer",
        boardId: null,
        frameId: null,
        expiresAt: null,
      }),
    });
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Your session expired. Reopen the link to continue.");
    await expect.element(page.getByRole("button", { name: "Open shared project" })).toBeVisible();
  } finally {
    request.mockRestore();
  }
});
