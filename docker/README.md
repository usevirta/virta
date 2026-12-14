# Self-hosted sign-in

The Compose app profile serves Virta at `http://localhost:8180`. Email links are enabled by default and arrive in [Mailpit](http://localhost:8035). The [setup guide](../apps/site/src/Setup.tsx) covers storage, migrations and the app profile.

## Public render origin

Embedded frames require a separate render origin that browsers can reach. Compose uses `http://localhost:3105` by default and derives both web and proxy settings from `RENDER_ORIGIN_HOST_PORT`.

For a public deployment, set the web build argument `VITE_RENDER_ORIGIN_URL=https://render.example.com` and the Caddy proxy environment variable `VIRTA_FRAME_SHELL_URL=https://render.example.com/frame-shell`. Rebuild web and recreate the proxy together when the origin changes. Keep the exact path in the proxy policy so the editor can load only the shell.

To restrict which sites may embed the shell, set `RENDER_FRAME_ANCESTORS` on the render origin to a comma-separated list of web origins, for example `https://app.example.com,https://preview.example.com`. Leaving it empty omits the shell’s `frame-ancestors` directive.

## Add Authentik

1. Create a confidential OAuth2/OpenID provider and an application with the slug `virta`. Enable authorization code with PKCE (S256), select an asymmetric signing key and grant the openid, email and profile scopes.
2. Register the exact redirect URI `http://localhost:8180/api/auth/oauth/oidc/callback` for local Compose. For a public installation, use the public API URL followed by `/auth/oauth/oidc/callback`, for example `https://virta.example.com/api/auth/oauth/oidc/callback`. For standalone development the default is `http://localhost:3101/auth/oauth/oidc/callback`.
3. Set the following values in the root `.env`. Copy the issuer exactly from the discovery document, including the trailing slash. Keep the secret on the API server.

```dotenv
OIDC_ISSUER=https://auth.example.com/application/o/virta/
OIDC_CLIENT_ID=your-client-id
OIDC_CLIENT_SECRET=your-client-secret
OIDC_DISPLAY_NAME=Authentik
OIDC_SCOPES="openid email profile"
OIDC_ALLOWED_DOMAINS=example.com,corp.example.com
AUTH_MAGIC_LINK=true
```

Run `pnpm db:migrate` against your deployment database, then `docker compose --profile app up -d --build api`. Test **Sign in with Authentik** before turning off email links. For Keycloak, Google or Okta, use that provider’s HTTPS issuer, credentials and display name. The API must be able to reach discovery, the token endpoint, JWKS and, when needed, UserInfo.

Compose sets local origins explicitly. For deployment, override `API_URL` (including any `/api` prefix) and `WEB_URL` in the Compose configuration, serve over HTTPS and set `SESSION_COOKIE_SECURE=true`. Login ends on `WEB_URL`. An interrupted MCP connection resumes its consent screen.

## Account access

Only configure an issuer you trust to verify ownership of email addresses. Virta requires an email and accepts a missing `email_verified` claim. If supplied, it must be boolean true. The optional comma-separated domain list checks the exact domain on every OIDC login. Leave it empty for unrestricted domains. Other login methods are independent.

The first login links the email case-insensitively or creates an account. Later logins use the issuer and subject, preserving the original Virta email, memberships and guest access. A different subject at the same issuer cannot claim that account. Changing the issuer or subject mapping requires planning for existing bindings.

Setting `AUTH_MAGIC_LINK=false` disables email requests and verification of outstanding links. Invitations then open the login page for provider sign-in. Configure another login method first. SMTP is still used for invitations.
