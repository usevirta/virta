import {
  createParamDecorator,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { UnauthenticatedError } from "@virta/schema/errors";

/**
 * Request-user seam. The real authentication mechanism replaces `AuthGuard` and is the only
 * thing allowed to set `request.userId`. Until then nothing sets it, so every route behind
 * `AuthGuard` answers 401 in production. Tests substitute the guard with `overrideGuard`.
 */
export type AuthenticatedRequest = { userId?: string };

@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (typeof request.userId !== "string") throw new UnauthenticatedError();
    return true;
  }
}

/** Resolves the id of the authenticated user; only valid on routes behind `AuthGuard`. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (typeof request.userId !== "string") throw new UnauthenticatedError();
  return request.userId;
});
