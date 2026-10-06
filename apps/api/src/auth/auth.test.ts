import { ForbiddenError } from "@virta/schema/errors";
import { describe, expect, it, vi } from "vitest";
import { defaultNameFromEmail } from "../users/users.service";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { normalizeEmail } from "./magic-link.service";
import { OriginCheckMiddleware } from "./origin-check.middleware";
import { generateToken, hashToken } from "./tokens";
import type { Config } from "../config/config";
import type { Request, Response } from "express";

describe("tokens", () => {
  it("generates 256-bit URL-safe tokens that never repeat", () => {
    const tokens = new Set(Array.from({ length: 1000 }, generateToken));
    expect(tokens.size).toBe(1000);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
    }
  });

  it("hashes deterministically without exposing the token", () => {
    const token = generateToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toContain(token);
    expect(hashToken(`${token}x`)).not.toBe(hashToken(token));
  });
});

describe("session cookie", () => {
  it("uses the __Host- prefix only when secure", () => {
    expect(sessionCookieName(true)).toBe("__Host-virta_session");
    expect(sessionCookieName(false)).toBe("virta_session");
  });

  it("is httpOnly, SameSite=Lax and scoped to the whole host", () => {
    expect(sessionCookieOptions(true, 60)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60_000,
    });
    expect(sessionCookieOptions(false)).not.toHaveProperty("maxAge");
  });

  it("reads one cookie from a header", () => {
    const header = "a=1; virta_session=abc%2Ddef; other=virta_session=x";
    expect(readCookie(header, "virta_session")).toBe("abc-def");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(undefined, "virta_session")).toBeUndefined();
    expect(readCookie("virta_session=", "virta_session")).toBeUndefined();
    expect(readCookie("virta_session=%E0%A4%A", "virta_session")).toBeUndefined();
  });
});

describe("emails", () => {
  it("normalizes case and whitespace", () => {
    expect(normalizeEmail("  Ada.Lovelace@Example.COM ")).toBe("ada.lovelace@example.com");
  });

  it("derives a default name from the local part", () => {
    expect(defaultNameFromEmail("ada.lovelace@example.com")).toBe("ada.lovelace");
    expect(defaultNameFromEmail(`${"x".repeat(100)}@example.com`)).toHaveLength(64);
  });
});

describe("OriginCheckMiddleware", () => {
  const middleware = new OriginCheckMiddleware({
    WEB_URL: "http://localhost:5180",
    API_URL: "http://localhost:3101",
  } as Config);

  const run = (method: string, headers: Record<string, string>) => {
    const next = vi.fn<() => void>();
    middleware.use({ method, headers } as Request, {} as Response, next);
    return next;
  };

  it("lets safe methods through regardless of origin", () => {
    expect(run("GET", { origin: "https://evil.example" })).toHaveBeenCalledOnce();
  });

  it("allows writes from the web app and the API origins", () => {
    expect(run("POST", { origin: "http://localhost:5180" })).toHaveBeenCalledOnce();
    expect(run("POST", { referer: "http://localhost:3101/x?y" })).toHaveBeenCalledOnce();
  });

  it("allows writes without Origin or Referer (non-browser clients)", () => {
    expect(run("DELETE", {})).toHaveBeenCalledOnce();
  });

  it("refuses cross-origin, opaque or malformed origins", () => {
    expect(() => run("POST", { origin: "https://evil.example" })).toThrow(ForbiddenError);
    expect(() => run("PATCH", { origin: "null" })).toThrow(ForbiddenError);
    expect(() => run("POST", { referer: "not a url" })).toThrow(ForbiddenError);
    expect(() => run("POST", { origin: "http://localhost:5181" })).toThrow(ForbiddenError);
  });
});
