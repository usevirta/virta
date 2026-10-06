import { describe, expect, it, vi } from "vitest";
import { errorResponse, fakeApi, jsonResponse } from "../test/fake-fetch";
import { createLockApi } from "./lock-api";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OBJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATH = `/projects/${PROJECT}/locks/${OBJECT}`;
const HOLDER = {
  actorId: "11111111-1111-4111-8111-111111111111",
  actorKind: "user",
  actorName: "Maya",
  since: "2026-10-06T10:00:00.000Z",
};

describe("createLockApi", () => {
  it("maps acquire, heartbeat, release and holder onto the lock routes", async () => {
    const { client, calls } = fakeApi({
      [`POST ${PATH}`]: jsonResponse({ ...HOLDER, token: "secret" }),
      [`POST ${PATH}/heartbeat`]: jsonResponse(HOLDER),
      [`DELETE ${PATH}`]: jsonResponse({ released: true }),
      [`GET ${PATH}`]: jsonResponse({ holder: HOLDER }),
    });
    const api = createLockApi(client, PROJECT);
    expect(await api.acquire(OBJECT)).toMatchObject({ token: "secret", actorName: "Maya" });
    await api.heartbeat(OBJECT, "secret");
    await api.release(OBJECT, "secret");
    expect(await api.holder(OBJECT)).toEqual(HOLDER);
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ["POST", PATH, undefined],
      ["POST", `${PATH}/heartbeat`, { token: "secret" }],
      ["DELETE", PATH, { token: "secret" }],
      ["GET", PATH, undefined],
    ]);
  });

  it("lists every holder of the project with one read", async () => {
    const { client, calls } = fakeApi({
      [`GET /projects/${PROJECT}/locks`]: jsonResponse({
        locks: [{ objectId: OBJECT, holder: HOLDER }],
      }),
    });
    expect(await createLockApi(client, PROJECT).list()).toEqual([
      { objectId: OBJECT, holder: HOLDER },
    ]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", `/projects/${PROJECT}/locks`],
    ]);
  });

  it("rejects with the locked details when someone else holds the lock", async () => {
    const { client } = fakeApi({
      [`POST ${PATH}`]: jsonResponse(
        {
          error: {
            code: "locked",
            message: "Locked",
            details: { holder: "Maya", since: HOLDER.since },
          },
        },
        { status: 423 },
      ),
      [`POST ${PATH}/heartbeat`]: errorResponse(409, "conflict"),
    });
    const api = createLockApi(client, PROJECT);
    await expect(api.acquire(OBJECT)).rejects.toMatchObject({
      code: "locked",
      details: { holder: "Maya" },
    });
    await expect(api.heartbeat(OBJECT, "stale")).rejects.toMatchObject({ code: "conflict" });
  });

  it("releases on unload with a keepalive DELETE that ignores failures", async () => {
    const { client } = fakeApi({});
    const fetchSpy = vi.fn<typeof fetch>().mockRejectedValue(new Error("gone"));
    createLockApi(client, PROJECT, fetchSpy).releaseOnUnload(OBJECT, "secret");
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledWith(`http://api.test${PATH}`, {
      method: "DELETE",
      keepalive: true,
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "secret" }),
    });
  });
});
