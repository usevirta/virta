import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "virta:public";

/**
 * Opts a route (or every route of a controller) out of the global `AuthGuard`. Every route is
 * authenticated unless it carries this decorator; the route coverage test lists the public ones.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);
