import { Inject, Injectable, Logger } from "@nestjs/common";
import { isLocale, type Locale, type WorkspaceRole } from "@virta/schema";
import { workspaceInvites, users, workspaceMembers, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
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
import { memberDirectory } from "./member-directory";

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
  inviteId: string;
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

  directory(workspaceId: string, actorId: string) {
    return memberDirectory(this.db, workspaceId, actorId);
  }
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

      const [invite] = await tx
        .insert(workspaceInvites)
        .values({ workspaceId, userId: user.id, email, role: input.role, invitedBy: actorId })
        .returning({ id: workspaceInvites.id });
      if (!invite) throw new Error("Missing invitation");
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
          inviteId: invite.id,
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
    // Membership has committed. A failed initial delivery can be retried from Pending.
    try {
      await this.sendInvitation(invitation);
    } catch (error) {
      this.logger.error({
        msg: "invitation email failed",
        err: { message: error instanceof Error ? error.message : String(error) },
      });
    }
    return member;
  }

  async resend(
    workspaceId: string,
    actorId: string,
    targetId: string,
    inviteId: string,
    actorKind: AuditActorKind = "user",
  ) {
    const invitation = await this.db.transaction(async (tx) => {
      const workspace = await lockWorkspaceAsAdmin(tx, workspaceId, actorId);
      assertOtherUser(actorId, targetId);
      const invite = await this.pending(tx, workspaceId, targetId, inviteId);
      await assertInviteBudget(this.rateLimiter, this.config, workspaceId, actorId);
      const [inviter] = await tx
        .select({ name: users.name, locale: users.locale })
        .from(users)
        .where(eq(users.id, actorId));
      const [recipient] = await tx
        .select({ locale: users.locale })
        .from(users)
        .where(eq(users.id, targetId));
      await this.audit.record(
        {
          workspaceId,
          actorId,
          actorKind,
          action: "member.invite",
          target: targetId,
          meta: { email: invite.email, role: invite.role, resend: true },
        },
        tx,
      );
      return {
        inviteId,
        email: invite.email,
        workspaceName: workspace.name,
        inviterName: inviter?.name ?? "",
        inviterLocale: inviter?.locale ?? null,
        inviteeLocale: isLocale(recipient?.locale) ? recipient.locale : null,
      };
    });
    await this.sendInvitation(invitation);
  }

  private async pending(tx: Tx, workspaceId: string, userId: string, id: string) {
    const [row] = await tx
      .select()
      .from(workspaceInvites)
      .where(
        and(
          eq(workspaceInvites.workspaceId, workspaceId),
          eq(workspaceInvites.userId, userId),
          eq(workspaceInvites.id, id),
          isNull(workspaceInvites.acceptedAt),
        ),
      )
      .for("update");
    if (!row) throw new NotFoundError("Pending invitation not found");
    return row;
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
      await tx
        .update(workspaceInvites)
        .set({ role })
        .where(
          and(
            eq(workspaceInvites.workspaceId, workspaceId),
            eq(workspaceInvites.userId, targetUserId),
            isNull(workspaceInvites.acceptedAt),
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
    inviteId?: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const actor = await lockWorkspaceAsMember(tx, workspaceId, actorId);
      const leaving = actorId === targetUserId;
      if (!leaving || inviteId) assertCanManage(actor.role);
      if (inviteId) {
        assertOtherUser(actorId, targetUserId);
        await this.pending(tx, workspaceId, targetUserId, inviteId);
      }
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
          meta: { role: current, left: leaving, ...(inviteId ? { revokedInvite: inviteId } : {}) },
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

  private async sendInvitation(invitation: Invitation): Promise<void> {
    const link = await this.magicLinks.issueLink(
      invitation.email,
      invitation.inviteeLocale,
      INVITE_LINK_TTL_SECONDS,
      undefined,
      invitation.inviteId,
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
  }
}
