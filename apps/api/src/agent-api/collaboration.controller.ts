import { Body, Header, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs } from "@virta/schema";
import { NotFoundError } from "@virta/schema/errors";
import { Public } from "../auth/public.decorator";
import { NotificationSettingsService } from "../comments/notification-settings.controller";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import {
  NotificationsService,
  NOTIFICATIONS_DEFAULT_LIMIT,
} from "../notifications/notifications.service";
import { ShareLinksService } from "../share-links/share-links.service";
import { UsersService } from "../users/users.service";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { Db } from "@virta/schema/db";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

export function createdLink(base: string, token: string, anonymous: boolean) {
  return {
    url: new URL("/s#" + token, base).href,
    ...(anonymous
      ? { warning: "Anyone with the link can access this project without signing in." }
      : {}),
  };
}

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class CollaborationController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(NotificationSettingsService) private readonly settings: NotificationSettingsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(ShareLinksService) private readonly links: ShareLinksService,
  ) {}
  private async preferences(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError("Account not found");
    return {
      locale: user.locale,
      uiPrefs: user.uiPrefs,
      notifications: await this.settings.get(userId),
    };
  }
  @Post("notification.list")
  @AgentScope("read")
  async inbox(
    @CurrentAgent() { userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["notification.list"]))
    input: z.infer<(typeof agentInputs)["notification.list"]>,
  ) {
    return this.notifications.list(userId, { ...input, limit: NOTIFICATIONS_DEFAULT_LIMIT });
  }
  @Post("notification.read")
  @AgentScope("read")
  async markRead(
    @CurrentAgent() { userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["notification.read"]))
    input: z.infer<(typeof agentInputs)["notification.read"]>,
  ) {
    if (input.id) {
      const { updated } = await this.notifications.markOneRead(userId, input.id);
      return { updated };
    }
    return { updated: await this.notifications.markAllRead(userId) };
  }
  @Post("preferences.get")
  @AgentScope("read")
  async getPreferences(
    @CurrentAgent() { userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["preferences.get"]))
    _input: z.infer<(typeof agentInputs)["preferences.get"]>,
  ) {
    return this.preferences(userId);
  }
  @Post("preferences.update")
  @AgentScope("read")
  async updatePreferences(
    @CurrentAgent() { userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["preferences.update"]))
    input: z.infer<(typeof agentInputs)["preferences.update"]>,
  ) {
    await this.db.transaction(async (tx) => {
      // Take the digest lock before updating the user row, as in the settings endpoint.
      if (input.notifications) await this.settings.update(userId, input.notifications, tx);
      if (input.locale) await this.users.setLocale(userId, input.locale, tx);
      if (input.uiPrefs) await this.users.setUiPrefs(userId, input.uiPrefs, tx);
    });
    return this.preferences(userId);
  }
  @Post("shareLink.list")
  @AgentScope("shareLinks")
  async listLinks(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["shareLink.list"]))
    input: z.infer<(typeof agentInputs)["shareLink.list"]>,
  ) {
    return { links: await this.links.list(input.projectId, userId, workspaceId) };
  }
  @Header("Cache-Control", "no-store")
  @Post("shareLink.create")
  @AgentScope("shareLinks")
  async createLink(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["shareLink.create"]))
    input: z.infer<(typeof agentInputs)["shareLink.create"]>,
  ) {
    const { projectId, ...options } = input;
    const link = await this.links.create(projectId, userId, options, workspaceId);
    return createdLink(this.config.WEB_URL, link.token, link.allowAnonymous);
  }
  @Post("shareLink.revoke")
  @AgentScope("shareLinks")
  async revokeLink(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["shareLink.revoke"]))
    input: z.infer<(typeof agentInputs)["shareLink.revoke"]>,
  ) {
    await this.links.revoke(input.projectId, userId, input.linkId, workspaceId);
    return { revoked: true };
  }
}
