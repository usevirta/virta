import { Inject, Injectable } from "@nestjs/common";
import {
  DEFAULT_UI_PREFS,
  readUiPrefs,
  type UiPrefs,
  type UiPrefsPatch,
  type Locale,
} from "@virta/schema";
import { identities, workspaceInvites, users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { and, isNull, eq, sql } from "drizzle-orm";
import { DB } from "../db/db.module";

export type UserProfile = {
  id: string;
  email: string;
  name: string;
  locale: string | null;
  avatarAssetId: string | null;
  /** Interface preferences; null while the user has never changed one. */
  uiPrefs: UiPrefs | null;
};

const profileColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  locale: users.locale,
  avatarAssetId: users.avatarAssetId,
  uiPrefs: users.uiPrefs,
};

type ProfileRow = Omit<UserProfile, "uiPrefs"> & { uiPrefs: unknown };

function toProfile({ uiPrefs, ...rest }: ProfileRow): UserProfile {
  return { ...rest, uiPrefs: readUiPrefs(uiPrefs) };
}

/** Default display name for a new account: the email's local part. */
export function defaultNameFromEmail(email: string): string {
  const local = email.slice(0, Math.max(0, email.lastIndexOf("@"))).trim();
  return (local || email).slice(0, 64);
}

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async acceptInvite(id: string, email: string) {
    const accepted = await this.db
      .update(workspaceInvites)
      .set({ acceptedAt: new Date() })
      .where(
        and(
          eq(workspaceInvites.id, id),
          eq(workspaceInvites.email, email),
          isNull(workspaceInvites.acceptedAt),
        ),
      )
      .returning({ id: workspaceInvites.id });
    return accepted.length === 1;
  }

  async findById(userId: string): Promise<UserProfile | null> {
    const rows = await this.db.select(profileColumns).from(users).where(eq(users.id, userId));
    return rows[0] ? toProfile(rows[0]) : null;
  }

  /** Email comparison is case-insensitive (citext). */
  async findByEmail(email: string, db: Pick<Db, "select"> = this.db): Promise<UserProfile | null> {
    const rows = await db.select(profileColumns).from(users).where(eq(users.email, email));
    return rows[0] ? toProfile(rows[0]) : null;
  }

  /** Returns the account for an email, creating it with a default name and the given locale. */
  async findOrCreateByEmail(
    email: string,
    locale: Locale | null,
    db: Pick<Db, "insert" | "select"> = this.db,
  ): Promise<UserProfile> {
    const created = await db
      .insert(users)
      .values({ email, name: defaultNameFromEmail(email), locale })
      .onConflictDoNothing({ target: users.email })
      .returning(profileColumns);
    const user = created[0] ? toProfile(created[0]) : await this.findByEmail(email, db);
    if (!user) throw new Error("User vanished right after an email conflict");
    return user;
  }

  /** A changed provider email must never move a binding to another Virta account. */
  async findOrLinkIdentity({
    issuer,
    subject,
    email,
  }: {
    issuer: string;
    subject: string;
    email: string;
  }): Promise<UserProfile | null> {
    return this.db.transaction(async (tx) => {
      // Serialize first logins even if concurrent tokens carry different emails.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([issuer, subject])}, 0))`,
      );
      const [linked] = await tx
        .select(profileColumns)
        .from(identities)
        .innerJoin(users, eq(users.id, identities.userId))
        .where(and(eq(identities.issuer, issuer), eq(identities.subject, subject)));
      if (linked) return toProfile(linked);

      const user = await this.findOrCreateByEmail(email, null, tx);
      const inserted = await tx
        .insert(identities)
        .values({ issuer, subject, userId: user.id })
        .onConflictDoNothing()
        .returning({ userId: identities.userId });
      // Reject a new subject claiming an email already bound at this issuer.
      return inserted.length ? user : null;
    });
  }

  async setLocale(
    userId: string,
    locale: Locale,
    db: Pick<Db, "update"> = this.db,
  ): Promise<Locale> {
    const updated = await db
      .update(users)
      .set({ locale })
      .where(eq(users.id, userId))
      .returning({ locale: users.locale });
    if (updated.length === 0) throw new NotFoundError("User not found");
    return locale;
  }

  /**
   * Merges a partial change into the stored preferences in one statement (a user without saved
   * preferences starts from the defaults) and returns the result.
   */
  async setUiPrefs(
    userId: string,
    patch: UiPrefsPatch,
    db: Pick<Db, "update"> = this.db,
  ): Promise<UiPrefs> {
    const updated = await db
      .update(users)
      .set({
        uiPrefs: sql`coalesce(${users.uiPrefs}, ${JSON.stringify(DEFAULT_UI_PREFS)}::jsonb) || ${JSON.stringify(patch)}::jsonb`,
      })
      .where(eq(users.id, userId))
      .returning({ uiPrefs: users.uiPrefs });
    const row = updated[0];
    if (!row) throw new NotFoundError("User not found");
    return readUiPrefs(row.uiPrefs) ?? DEFAULT_UI_PREFS;
  }
}
