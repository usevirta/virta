import { Inject, Injectable, Logger } from "@nestjs/common";
import { can, isLocale, type GuestPermission, type Locale } from "@virta/schema";
import { projectGuests, users, workspaces, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, asc, eq } from "drizzle-orm";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { MagicLinkService, normalizeEmail } from "../auth/magic-link.service";
import { RateLimiter } from "../auth/rate-limiter";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { I18nService } from "../i18n/i18n.service";
import { MailerService } from "../mail/mailer.service";
import { renderInviteMail } from "../mail/templates/invite";
import { assertOtherUser, memberRole, type Tx } from "../workspaces/access";
import {
  assertInviteBudget,
  findOrCreatePendingUser,
  INVITE_LINK_TTL_SECONDS,
} from "../workspaces/members.service";
import { ProjectsService } from "./projects.service";

export type GuestDto = {
  userId: string;
  email: string;
  name: string;
  avatarAssetId: string | null;
  permission: GuestPermission;
};

const guestColumns = {
  userId: users.id,
  email: users.email,
  name: users.name,
  avatarAssetId: users.avatarAssetId,
  permission: projectGuests.permission,
};

type Invitation = {
  email: string;
  inviteeLocale: Locale | null;
  inviterName: string;
  inviterLocale: string | null;
  workspaceName: string;
  projectId: string;
  projectName: string;
  permission: GuestPermission;
};

/**
 * Guests of a project (10 · Workspace e ruoli): people outside the workspace invited by email to
 * one project with `view`, `comment` or `edit`. Workspace members see the guest list; whoever may
 * create projects (admins and editors, after any per-project restriction) invites, changes and
 * removes guests. Every change re-authorizes the guest's live collab connections.
 */
@Injectable()
export class GuestsService {
  private readonly logger = new Logger(GuestsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MagicLinkService) private readonly magicLinks: MagicLinkService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(I18nService) private readonly i18n: I18nService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(AccessEventsService) private readonly accessEvents: AccessEventsService,
  ) {}

  /** Workspace members only: guests never see who else was invited. */
  async list(projectId: string, actorId: string, agentWorkspace?: string): Promise<GuestDto[]> {
    const { project, role } = await this.projects.resolveActive(
      this.db,
      projectId,
      actorId,
      false,
      agentWorkspace,
    );
    if (agentWorkspace && !can(role, "createProject")) throw new ForbiddenError();
    if ((await memberRole(this.db, project.workspaceId, actorId)) === null) {
      throw new ForbiddenError("Workspace members only");
    }
    return this.db
      .select(guestColumns)
      .from(projectGuests)
      .innerJoin(users, eq(users.id, projectGuests.userId))
      .where(eq(projectGuests.projectId, projectId))
      .orderBy(asc(users.email));
  }

  /**
   * Invites a guest by email. Unknown emails get a pending account; either way the person receives
   * an invitation whose link signs them in and opens the project. Workspace members already have
   * access (membership wins over a guest invitation), so inviting one is a conflict.
   */
  async invite(
    projectId: string,
    actorId: string,
    input: { email: string; permission: GuestPermission },
    agentWorkspace?: string,
  ): Promise<GuestDto> {
    const email = normalizeEmail(input.email);
    const { guest, invitation } = await this.db.transaction(async (tx) => {
      const project = await this.lockAsManager(tx, projectId, actorId, agentWorkspace);
      // Same budget as workspace invitations: guests are an invitation channel too.
      await assertInviteBudget(this.rateLimiter, this.config, project.workspaceId, actorId);
      const { user, created } = await findOrCreatePendingUser(tx, email);
      if (agentWorkspace) assertOtherUser(actorId, user.id);
      if ((await memberRole(tx, project.workspaceId, user.id)) !== null) {
        throw new ConflictError("Already a member of the workspace");
      }
      const inserted = await tx
        .insert(projectGuests)
        .values({ projectId, userId: user.id, permission: input.permission, invitedBy: actorId })
        .onConflictDoNothing()
        .returning({ userId: projectGuests.userId });
      if (inserted.length === 0) throw new ConflictError("Already a guest of this project");

      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "permission.guest_invite",
          target: user.id,
          meta: { projectId, email, permission: input.permission, pendingUser: created },
        },
        tx,
      );
      const [inviter] = await tx
        .select({ name: users.name, locale: users.locale })
        .from(users)
        .where(eq(users.id, actorId));
      const [workspace] = await tx
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, project.workspaceId));
      return {
        guest: await this.loadGuest(tx, projectId, user.id),
        invitation: {
          email,
          inviteeLocale: isLocale(user.locale) ? user.locale : null,
          inviterName: inviter?.name ?? "",
          inviterLocale: inviter?.locale ?? null,
          workspaceName: workspace?.name ?? "",
          projectId,
          projectName: project.name,
          permission: input.permission,
        },
      };
    });

    await this.accessEvents.changed({ projectId, userId: guest.userId });
    await this.sendInvitation(invitation);
    return guest;
  }

  async changePermission(
    projectId: string,
    actorId: string,
    guestId: string,
    permission: GuestPermission,
    agentWorkspace?: string,
  ): Promise<GuestDto> {
    const { guest, changed } = await this.db.transaction(async (tx) => {
      const project = await this.lockAsManager(tx, projectId, actorId, agentWorkspace);
      if (agentWorkspace) assertOtherUser(actorId, guestId);
      const current = await this.requireGuest(tx, projectId, guestId);
      if (current === permission) {
        return { guest: await this.loadGuest(tx, projectId, guestId), changed: false };
      }
      await tx
        .update(projectGuests)
        .set({ permission })
        .where(and(eq(projectGuests.projectId, projectId), eq(projectGuests.userId, guestId)));
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "permission.guest_change",
          target: guestId,
          meta: { projectId, from: current, to: permission },
        },
        tx,
      );
      return { guest: await this.loadGuest(tx, projectId, guestId), changed: true };
    });
    if (changed) await this.accessEvents.changed({ projectId, userId: guestId });
    return guest;
  }

  async remove(
    projectId: string,
    actorId: string,
    guestId: string,
    agentWorkspace?: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const project = await this.lockAsManager(tx, projectId, actorId, agentWorkspace);
      if (agentWorkspace) assertOtherUser(actorId, guestId);
      const current = await this.requireGuest(tx, projectId, guestId);
      await tx
        .delete(projectGuests)
        .where(and(eq(projectGuests.projectId, projectId), eq(projectGuests.userId, guestId)));
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "permission.guest_revoke",
          target: guestId,
          meta: { projectId, permission: current },
        },
        tx,
      );
    });
    // The removed guest's open connections lose read and write right away.
    await this.accessEvents.changed({ projectId, userId: guestId });
  }

  /**
   * Locks the project row, so guest changes on one project run one at a time, and requires the
   * caller's effective role on it to allow creating projects (admin or editor, not restricted).
   */
  private async lockAsManager(tx: Tx, projectId: string, actorId: string, agentWorkspace?: string) {
    const { project, role } = await this.projects.resolveActive(
      tx,
      projectId,
      actorId,
      true,
      agentWorkspace,
    );
    if (!can(role, "createProject")) {
      throw new ForbiddenError("Editor or admin role required to manage guests");
    }
    return project;
  }

  private async requireGuest(tx: Tx, projectId: string, userId: string): Promise<GuestPermission> {
    const [row] = await tx
      .select({ permission: projectGuests.permission })
      .from(projectGuests)
      .where(and(eq(projectGuests.projectId, projectId), eq(projectGuests.userId, userId)));
    if (!row) throw new NotFoundError("Guest not found");
    return row.permission;
  }

  private async loadGuest(tx: Tx, projectId: string, userId: string): Promise<GuestDto> {
    const [guest] = await tx
      .select(guestColumns)
      .from(projectGuests)
      .innerJoin(users, eq(users.id, projectGuests.userId))
      .where(and(eq(projectGuests.projectId, projectId), eq(projectGuests.userId, userId)));
    if (!guest) throw new Error("Guest vanished while locked");
    return guest;
  }

  /**
   * Runs after the invitation commits: the guest has access even if mail delivery fails, so a
   * delivery error is logged instead of failing (and misreporting) the whole request.
   */
  private async sendInvitation(invitation: Invitation): Promise<void> {
    try {
      const link = await this.magicLinks.issueLink(
        invitation.email,
        invitation.inviteeLocale,
        INVITE_LINK_TTL_SECONDS,
        `/p/${invitation.projectId}`,
      );
      await this.mailer.send(
        renderInviteMail(this.i18n, {
          to: invitation.email,
          locale: invitation.inviteeLocale ?? invitation.inviterLocale ?? "",
          link,
          inviter: invitation.inviterName,
          workspace: invitation.workspaceName,
          project: { name: invitation.projectName, permission: invitation.permission },
        }),
      );
    } catch (error) {
      this.logger.error({
        msg: "guest invitation email failed",
        err: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }
}
