export const DOMAIN_ERROR_CODES = [
  "unauthenticated",
  "forbidden",
  "not_found",
  "validation",
  "conflict",
  "locked",
  "orphaned_refs",
  "rate_limited",
  "figma_token_denied",
  "figma_file_missing",
  "figma_rate_limited",
  "figma_unavailable",
  "figma_too_large",
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

/** Codes that can appear in an error body: domain codes plus the opaque server failure. */
export type ErrorCode = DomainErrorCode | "internal";

export type ValidationIssue = {
  path: (string | number)[];
  code: string;
  message: string;
};

export type LockedDetails = { holder: string; since: string };
export type OrphanedRefsDetails = { refs: string[] };
export type ValidationDetails = { issues: ValidationIssue[] };
export type RateLimitedDetails = { retryAfterSeconds: number };

export type ErrorBody = {
  error: { code: ErrorCode; message: string; details?: unknown };
};

/** Typed error with a stable machine code. `message` is for logs and developers; the UI translates `code`. */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }

  toBody(): ErrorBody {
    const { code, message, details } = this;
    return { error: details === undefined ? { code, message } : { code, message, details } };
  }
}

export class UnauthenticatedError extends DomainError {
  constructor(message = "Authentication required") {
    super("unauthenticated", message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "Not allowed") {
    super("forbidden", message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "Not found") {
    super("not_found", message);
  }
}

export class ConflictError extends DomainError {
  constructor(message = "Conflict", details?: unknown) {
    super("conflict", message, details);
  }
}

export class ValidationError extends DomainError {
  constructor(
    readonly issues: ValidationIssue[],
    message = "Validation failed",
  ) {
    super("validation", message, { issues } satisfies ValidationDetails);
  }
}

export class LockedError extends DomainError {
  constructor(
    readonly holder: string,
    readonly since: string,
    message = "Locked by another actor",
  ) {
    super("locked", message, { holder, since } satisfies LockedDetails);
  }
}

export class OrphanedRefsError extends DomainError {
  constructor(
    readonly refs: string[],
    message = "Operation would orphan references",
  ) {
    super("orphaned_refs", message, { refs } satisfies OrphanedRefsDetails);
  }
}

export class RateLimitedError extends DomainError {
  constructor(
    readonly retryAfterSeconds: number,
    message = "Too many requests",
  ) {
    super("rate_limited", message, { retryAfterSeconds } satisfies RateLimitedDetails);
  }
}
