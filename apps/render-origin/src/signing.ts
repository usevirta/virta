import { verifyAsset, type SigningKeyring, type VerifyResult } from "@virta/schema/signing";
import { z } from "zod";
import type { Config } from "./config";
import type { AssetVariant } from "@virta/schema/storage/keys";

export type AssetVerifier = (
  assetId: string,
  query: URLSearchParams,
  variant?: AssetVariant,
) => VerifiedAsset | undefined;

/**
 * Workspace the asset was signed for, once the signature and expiry have been checked, and the
 * signature expiry (Unix time in seconds).
 */
export type VerifiedAsset = { workspaceId: string; expiresAt: number };

const SignedQuery = z.object({
  ws: z.uuid(),
  exp: z.string(),
  kid: z.string(),
  sig: z.string(),
});

export function keyringFromConfig(config: Config): SigningKeyring {
  const keyring: SigningKeyring = {
    current: { kid: config.RENDER_SIGNING_KEY_ID, secret: config.RENDER_SIGNING_SECRET },
  };
  if (config.RENDER_SIGNING_PREVIOUS_KEY_ID && config.RENDER_SIGNING_PREVIOUS_SECRET) {
    keyring.previous = [
      { kid: config.RENDER_SIGNING_PREVIOUS_KEY_ID, secret: config.RENDER_SIGNING_PREVIOUS_SECRET },
    ];
  }
  return keyring;
}

/**
 * Checks the `ws`, `exp`, `kid` and `sig` query parameters of an asset request. Only the first
 * value of each parameter is considered; anything malformed is treated as an invalid signature.
 */
export function createAssetVerifier(options: {
  keyring: SigningKeyring;
  maxTtlSeconds: number;
  now?: () => number;
}): AssetVerifier {
  return (assetId, query, variant) => {
    const parsed = SignedQuery.safeParse({
      ws: query.get("ws"),
      exp: query.get("exp"),
      kid: query.get("kid"),
      sig: query.get("sig"),
    });
    if (!parsed.success) return undefined;
    const result: VerifyResult = verifyAsset(assetId, parsed.data, {
      keyring: options.keyring,
      maxTtlSeconds: options.maxTtlSeconds,
      now: options.now?.(),
      ...(variant ? { variant } : {}),
    });
    return result.ok
      ? { workspaceId: parsed.data.ws, expiresAt: Number(parsed.data.exp) }
      : undefined;
  };
}
