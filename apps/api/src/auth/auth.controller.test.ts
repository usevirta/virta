import { NotFoundError, UnauthenticatedError } from "@virta/schema/errors";
import { describe, expect, it, vi } from "vitest";
import { AuthController } from "./auth.controller";
import type { MagicLinkService } from "./magic-link.service";
import type { SessionService } from "./session.service";
import type { Config } from "../config/config";
import type { UsersService } from "../users/users.service";
import type { Request, Response } from "express";

function setup() {
  const verify = vi.fn();
  const signIn = vi.fn();
  const controller = new AuthController(
    { verify } as unknown as MagicLinkService,
    { signIn } as unknown as SessionService,
    {} as UsersService,
    { WEB_URL: "https://app.example" } as Config,
  );
  const res = { setHeader: vi.fn(), redirect: vi.fn() };
  const open = (query: unknown) =>
    controller.verifyMagicLink(query, {} as Request, res as unknown as Response);
  return { verify, signIn, res, open };
}

describe("AuthController.verifyMagicLink", () => {
  it.each([
    {},
    { token: "" },
    { token: ["a", "b"] },
    { token: "x".repeat(257) },
    { token: "unknown" },
  ])("redirects invalid link %# without starting a session", async (query) => {
    const { verify, signIn, res, open } = setup();
    verify.mockRejectedValue(new UnauthenticatedError());
    await open(query);
    expect(verify).toHaveBeenCalledTimes(query.token === "unknown" ? 1 : 0);
    expect(signIn).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith("cache-control", "no-store");
    expect(res.setHeader).toHaveBeenCalledWith("referrer-policy", "no-referrer");
    expect(res.redirect).toHaveBeenCalledWith(
      303,
      "https://app.example/login?authError=magic_link_invalid",
    );
  });

  it("preserves the disabled email login error", async () => {
    const { verify, res, open } = setup();
    verify.mockRejectedValue(new NotFoundError("Email login disabled"));
    await expect(open({ token: "old-link" })).rejects.toBeInstanceOf(NotFoundError);
    expect(res.redirect).not.toHaveBeenCalled();
  });
});
