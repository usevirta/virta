import { Hocuspocus, type Connection } from "@hocuspocus/server";
import { describe, expect, it } from "vitest";
import {
  HocuspocusInternalsError,
  assertHocuspocusInternals,
  discardQueuedMessages,
  pendingAddress,
  replaceSocket,
  type ClientConnection,
} from "./hocuspocus-internals";

const socket = { readyState: 3, send: () => undefined, close: () => undefined };
const config = { readOnly: false, isAuthenticated: false };

describe("Hocuspocus internals", () => {
  it("match the installed @hocuspocus/server", () => {
    expect(() => {
      assertHocuspocusInternals(new Hocuspocus({ quiet: true }));
    }).not.toThrow();
  });

  it("fail loudly when they are missing", () => {
    const connection = {} as Connection;
    expect(() => {
      discardQueuedMessages(connection);
    }).toThrow(HocuspocusInternalsError);
    expect(() => {
      replaceSocket(connection, socket);
    }).toThrow(HocuspocusInternalsError);
    expect(() => pendingAddress({} as ClientConnection, config)).toThrow(HocuspocusInternalsError);
  });

  it("find the address of a connection being authenticated", () => {
    const client = {
      hookPayloads: {
        "doc:a\0one": { connectionConfig: { ...config } },
        "doc:a\0two": { connectionConfig: config },
      },
    } as unknown as ClientConnection;
    expect(pendingAddress(client, config)).toBe("doc:a\0two");
  });
});
