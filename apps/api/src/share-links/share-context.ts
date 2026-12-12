import { AsyncLocalStorage } from "node:async_hooks";
import { SetMetadata } from "@nestjs/common";
import type { ShareGrant } from "@virta/schema/db";

export const SHARE_ACCESS = "virta:share";
export const ShareAccess = () => SetMetadata(SHARE_ACCESS, true);
export const shareContext = new AsyncLocalStorage<{ grant?: ShareGrant }>();
export const currentShare = () => shareContext.getStore()?.grant;
