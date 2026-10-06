import type { CookieOptions } from "express";

/** Cookie name and parsing are shared with the collab server through the session store module. */
export { readCookie, sessionCookieName } from "@virta/schema/session";

export function sessionCookieOptions(secure: boolean, maxAgeSeconds?: number): CookieOptions {
  return {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    ...(maxAgeSeconds === undefined ? {} : { maxAge: maxAgeSeconds * 1000 }),
  };
}
