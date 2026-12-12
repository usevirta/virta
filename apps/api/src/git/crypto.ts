import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const keyId = (key: Buffer) => createHash("sha256").update(key).digest().subarray(0, 4);

// v2 | key id | 96-bit nonce | 128-bit tag | ciphertext. v1 omitted the key id.
export function seal(key: Buffer, context: string, value: unknown) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(context));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([Buffer.from([2]), keyId(key), nonce, cipher.getAuthTag(), bytes]);
}
export function unseal(key: Buffer, context: string, bytes: Buffer, previousKey?: Buffer): unknown {
  const version = bytes[0];
  const offset = version === 2 ? 5 : 1;
  if ((version !== 1 && version !== 2) || bytes.length < offset + 29)
    throw new Error("Invalid encrypted Git credential");
  const payload = bytes.subarray(offset);
  for (const candidate of [key, previousKey]) {
    if (!candidate || (version === 2 && !keyId(candidate).equals(bytes.subarray(1, offset))))
      continue;
    const cipher = createDecipheriv("aes-256-gcm", candidate, payload.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(payload.subarray(12, 28));
    try {
      return JSON.parse(
        Buffer.concat([cipher.update(payload.subarray(28)), cipher.final()]).toString("utf8"),
      ) as unknown;
    } catch {
      // Legacy values have no key id, and short ids can collide.
    }
  }
  throw new Error("Invalid encrypted Git credential");
}
export function verified(secret: string, raw: Buffer, signature: string | undefined) {
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(
    createHmac("sha256", secret).update(raw).digest(),
    Buffer.from(signature.slice(7), "hex"),
  );
}
