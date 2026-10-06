import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { UnauthenticatedError } from "@virta/schema/errors";

/** `userId` is set only by `AuthGuard` after resolving the session cookie. */
export type AuthenticatedRequest = { userId?: string };

/** Resolves the id of the authenticated user; only valid on routes behind `AuthGuard`. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (typeof request.userId !== "string") throw new UnauthenticatedError();
  return request.userId;
});
