import { readUiPrefs } from "@virta/schema/ui-prefs";
import { z } from "zod";

export const UserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  locale: z.string().nullable(),
  avatarAssetId: z.string().nullable(),
  /** Interface preferences; a missing or unreadable value means "not saved yet". */
  uiPrefs: z
    .unknown()
    .optional()
    .transform((value) => readUiPrefs(value ?? null)),
});
export type User = z.infer<typeof UserSchema>;

export const OAUTH_PROVIDERS = ["google", "github"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

/** Identity providers the server has enabled; unknown entries from a newer server are ignored. */
export const ProvidersSchema = z
  .array(z.string())
  .transform((entries) => OAUTH_PROVIDERS.filter((provider) => entries.includes(provider)));

/** Error codes the OAuth callback can send back in `?authError=`; anything else is ignored. */
export const AUTH_ERRORS = ["oauth_failed", "oauth_denied", "oauth_email_unverified"] as const;
export type AuthError = (typeof AUTH_ERRORS)[number];

export function parseAuthError(value: string | null): AuthError | null {
  return AUTH_ERRORS.find((code) => code === value) ?? null;
}
