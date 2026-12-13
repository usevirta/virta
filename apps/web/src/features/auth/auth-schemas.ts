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
export const LoginConfigSchema = z
  .object({
    methods: z.array(z.string()),
    oidcDisplayName: z.string().min(1).nullable(),
  })
  .transform(({ methods, oidcDisplayName }) => ({
    providers: OAUTH_PROVIDERS.filter((provider) => methods.includes(provider)),
    magicLink: methods.includes("email"),
    oidcDisplayName: methods.includes("oidc") ? oidcDisplayName : null,
  }));
/** Only these two identifiers can survive a round trip through provider login. */
export function invitationQuery(params: URLSearchParams): string {
  const invitation = new URLSearchParams();
  for (const key of ["invite", "project"]) {
    const value = z.uuid().safeParse(params.get(key));
    if (value.success) invitation.set(key, value.data);
  }
  return invitation.size ? `?${invitation.toString()}` : "";
}

export type LoginConfig = z.infer<typeof LoginConfigSchema>;

/** Error codes sign-in redirects can send back in `?authError=`; anything else is ignored. */
export const AUTH_ERRORS = [
  "magic_link_invalid",
  "oauth_failed",
  "oauth_denied",
  "oauth_email_unverified",
  "oauth_invalid_state",
  "oauth_domain_not_allowed",
] as const;
export type AuthError = (typeof AUTH_ERRORS)[number];

export function parseAuthError(value: string | null): AuthError | null {
  return AUTH_ERRORS.find((code) => code === value) ?? null;
}
