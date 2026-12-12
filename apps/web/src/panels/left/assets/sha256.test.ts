import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Sha256 } from "./sha256";

const reference = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const text = (value: string) => new TextEncoder().encode(value);

describe("Sha256", () => {
  it("matches the standard test vectors", () => {
    expect(new Sha256().hex()).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(new Sha256().update(text("abc")).hex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      new Sha256().update(text("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).hex(),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it("gives the same digest however the bytes are split", () => {
    for (const size of [55, 56, 63, 64, 65, 119, 120, 1000, 70_001]) {
      const data = new Uint8Array(randomBytes(size));
      const expected = reference(data);
      expect(new Sha256().update(data).hex()).toBe(expected);
      for (const chunk of [1, 7, 64, 100, 4096]) {
        const hash = new Sha256();
        for (let offset = 0; offset < data.length; offset += chunk) {
          hash.update(data.subarray(offset, offset + chunk));
        }
        expect(hash.hex()).toBe(expected);
      }
    }
  });
});
