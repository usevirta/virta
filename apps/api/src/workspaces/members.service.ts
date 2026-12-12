import { Inject, Injectable, Logger } from "@nestjs/common";
import { isLocale, type Locale, type WorkspaceRole } from "@virta/schema";
import { users, workspaceMembers, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, asc, count, eq, gt } from "drizzle-orm";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService, type AuditActorKind } from "../audit/audit.service";
import { MagicLinkService, normalizeEmail } from "../auth/magic-link.service";
import { RateLimiter } from "../auth/rate-limiter";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { I18nService } from "../i18n/i18n.service";
import { MailerService } from "../mail/mailer.service";
import { renderInviteMail } from "../mail/templates/invite";
import { defaultNameFromEmail } from "../users/users.service";
import {
  lockWorkspaceAsAdmin,
  lockWorkspaceAsMember,
  assertCanManage,
  assertOtherUser,
  memberRole,
  type Tx,
} from "./access";

export type MemberDto = {
  userId: string;
  email: string;
  name: string;
  avatarAssetId: string | null;
  role: WorkspaceRole;
};

/** Invitation links outlive ordinary sign-in links: people open invitations days later. */
export const INVITE_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;

const memberColumns = {
  userId: users.id,
  email: users.email,
  name: users.name,
  avatarAssetId: users.avatarAssetId,
  role: workspaceMembers.role,
};

type Invitation = {
  email: string;
  inviteeLocale: Locale | null;
  inviterName: string;
  inviterLocale: string | null;
  workspaceName: string;
};

/**
 * The account of an invited email: the existing one, or a pending one (a users row that has never
 * signed in) created for the invitation.
 */
export async function findOrCreatePendingUser(
  tx: Tx,
  email: string,
): Promise<{ user: { id: string; locale: string | null }; created: boolean }> {
  const created = await tx
    .insert(users)
    .values({ email, name: defaultNameFromEmail(email) })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id, locale: users.locale });
  if (created[0]) return { user: created[0], created: true };
  const [existing] = await tx
    .select({ id: users.id, locale: users.locale })
    .from(users)
    .where(eq(users.email, email));
  if (!existing) throw new Error("User vanished right after an email conflict");
  return { user: existing, created: false };
}

export async function assertInviteBudget(
  rateLimiter: Pick<RateLimiter, "hit">,
  config: Pick<
    Config,
    "INVITE_USER_LIMIT" | "INVITE_WORKSPACE_LIMIT" | "INVITE_RATE_WINDOW_SECONDS"
  >,
  workspaceId: string,
  actorId: string,
): Promise<void> {
  const windowSeconds = config.INVITE_RATE_WINDOW_SECONDS;
  await rateLimiter.hit({
    key: `invite:user:${actorId}`,
    limit: config.INVITE_USER_LIMIT,
    windowSeconds,
  });
  await rateLimiter.hit({
    key: `invite:workspace:${workspaceId}`,
    limit: config.INVITE_WORKSPACE_LIMIT,
    windowSeconds,
  });
}

export function assertAdminRemains(admins: number, verb: "demoted" | "removed") {
  if (admins <= 1) {
    throw new ConflictError(`The last admin cannot be ${verb}`);
  }
}

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MagicLinkService) private readonly magicLinks: MagicLinkService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(I18nService) private readonly i18n: I18nService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(AccessEventsService) private readonly accessEvents: AccessEventsService,
  ) {}

  /** Any member can see who else is in the workspace. */
  async list(
    workspaceId: string,
    actorId: string,
    page?: { cursor?: string | undefined; limit: number },
  ): Promise<MemberDto[]> {
    if ((await memberRole(this.db, workspaceId, actorId)) === null) {
      throw new ForbiddenError("Not a member of this workspace");
    }
    const query = this.db
      .select(memberColumns)
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          page?.cursor ? gt(workspaceMembers.userId, page.cursor) : undefined,
        ),
      );
    return page
      ? query.orderBy(asc(workspaceMembers.userId)).limit(page.limit + 1)
      : query.orderBy(asc(users.email));
  }

  /**
   * Adds a member by email. Unknown emails get a pending account (a users row that has never
   * signed in). Either way the person receives an invitation email whose link signs them in.
   */
  async add(
    workspaceId: string,
    actorId: string,
    input: { email: string; role: WorkspaceRole },
    actorKind: AuditActorKind = "user",
  ): Promise<MemberDto> {
    const email = normalizeEmail(input.email);
    const { member, invitation } = await this.db.transaction(async (tx) => {
      const workspace = await lockWorkspaceAsAdmin(tx, workspaceId, actorId);
      // After the admin check (strangers cannot burn a workspace's budget) and before any write,
      // so a rejected request leaves nothing behind.
      await assertInviteBudget(this.rateLimiter, this.config, workspaceId, actorId);
      const [inviter] = await tx
        .select({ name: users.name, locale: users.locale })
        .from(users)
        .where(eq(users.id, actorId));
      const { user, created } = await findOrCreatePendingUser(tx, email);

      if (actorKind === "agent") assertOtherUser(actorId, user.id);
      const inserted = await tx
        .insert(workspaceMembers)
        .values({ workspaceId, userId: user.id, role: input.role })
        .onConflictDoNothing()
        .returning({ userId: workspaceMembers.userId });
      if (inserted.length === 0) throw new ConflictError("User is already a member");

      await this.audit.record(
        {
          workspaceId,
          actorId,
          actorKind,
          action: "member.invite",
          target: user.id,
          meta: { email, role: input.role, pendingUser: created },
        },
        tx,
      );
      return {
        member: await this.loadMember(tx, workspaceId, user.id),
        invitation: {
          email,
          inviteeLocale: isLocale(user.locale) ? user.locale : null,
          inviterName: inviter?.name ?? "",
          inviterLocale: inviter?.locale ?? null,
          workspaceName: workspace.name,
        },
      };
    });

    // Membership wins over a guest invitation: an existing guest may gain access live.
    await this.accessEvents.changed({ workspaceId, userId: member.userId });
    await this.sendInvitation(invitation);
    return member;
  }

  async changeRole(
    workspaceId: string,
    actorId: string,
    targetUserId: string,
    role: WorkspaceRole,
    actorKind: AuditActorKind = "user",
  ): Promise<MemberDto> {
    const { member, changed } = await this.db.transaction(async (tx) => {
      await lockWorkspaceAsAdmin(tx, workspaceId, actorId);
      if (actorKind === "agent") assertOtherUser(actorId, targetUserId);
      const current = await this.requireTargetRole(tx, workspaceId, targetUserId);
      if (current === role) {
        return { member: await this.loadMember(tx, workspaceId, targetUserId), changed: false };
      }

      if (current === "admin") await this.assertNotLastAdmin(tx, workspaceId, "demoted");
      await tx
        .update(workspaceMembers)
        .set({ role })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, targetUserId),
          ),
        );
      await this.audit.record(
        {
          workspaceId,
          actorId,
          actorKind,
          action: "member.role_change",
          target: targetUserId,
          meta: { from: current, to: role },
        },
        tx,
      );
      return { member: await this.loadMember(tx, workspaceId, targetUserId), changed: true };
    });
    if (changed) await this.accessEvents.changed({ workspaceId, userId: targetUserId });
    return member;
  }

  /** Admins remove anyone; any member may remove themselves (leave). */
  async remove(
    workspaceId: string,
    actorId: string,
    targetUserId: string,
    actorKind: AuditActorKind = "user",
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const actor = await lockWorkspaceAsMember(tx, workspaceId, actorId);
      const leaving = actorId === targetUserId;
      if (!leaving) assertCanManage(actor.role);
      if (actorKind === "agent") assertOtherUser(actorId, targetUserId);
      const current = await this.requireTargetRole(tx, workspaceId, targetUserId);

      if (current === "admin") await this.assertNotLastAdmin(tx, workspaceId, "removed");
      await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, targetUserId),
          ),
        );
      await this.audit.record(
        {
          workspaceId,
          actorId,
          actorKind,
          action: "member.remove",
          target: targetUserId,
          meta: { role: current, left: leaving },
        },
        tx,
      );
    });
    await this.accessEvents.changed({ workspaceId, userId: targetUserId });
  }

  private async requireTargetRole(
    tx: Tx,
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceRole> {
    const [row] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      );
    if (!row) throw new NotFoundError("Member not found");
    return row.role;
  }

  /** Callers hold the workspace lock, so the count cannot change underneath them. */
  private async assertNotLastAdmin(
    tx: Tx,
    workspaceId: string,
    verb: "demoted" | "removed",
  ): Promise<void> {
    const [row] = await tx
      .select({ admins: count() })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "admin")),
      );
    assertAdminRemains(row?.admins ?? 0, verb);
  }

  private async loadMember(tx: Tx, workspaceId: string, userId: string): Promise<MemberDto> {
    const [member] = await tx
      .select(memberColumns)
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      );
    if (!member) throw new Error("Member vanished while locked");
    return member;
  }

  /**
   * Runs after the membership commits: the member exists even if mail delivery fails, so a
   * delivery error is logged instead of failing (and misreporting) the whole request.
   */
  private async sendInvitation(invitation: Invitation): Promise<void> {
    try {
      const link = await this.magicLinks.issueLink(
        invitation.email,
        invitation.inviteeLocale,
        INVITE_LINK_TTL_SECONDS,
      );
      await this.mailer.send(
        renderInviteMail(this.i18n, {
          to: invitation.email,
          locale: invitation.inviteeLocale ?? invitation.inviterLocale ?? "",
          link,
          inviter: invitation.inviterName,
          workspace: invitation.workspaceName,
        }),
      );
    } catch (error) {
      this.logger.error({
        msg: "invitation email failed",
        err: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }
}
