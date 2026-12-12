/** Error codes of the OAuth endpoints (RFC 6749 §4.1.2.1 and §5.2, RFC 8707). */
export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "unsupported_response_type"
  | "invalid_scope"
  | "invalid_target"
  | "access_denied"
  | "server_error"
  // Dynamic Client Registration (RFC 7591 §3.2.2)
  | "invalid_redirect_uri"
  | "invalid_client_metadata";

/** An OAuth protocol error, answered in the OAuth format rather than the API's error envelope. */
export class OAuthProtocolError extends Error {
  constructor(
    readonly error: OAuthErrorCode,
    readonly description: string,
  ) {
    super(description);
    this.name = "OAuthProtocolError";
  }
}
