import { Inject, Injectable } from "@nestjs/common";
import { users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { eq } from "drizzle-orm";
import { DB } from "../db/db.module";
import type { Locale } from "@virta/schema";

export type UserProfile = {
  id: string;
  email: string;
  name: string;
  locale: string | null;
  avatarAssetId: string | null;
};

const profileColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  locale: users.locale,
  avatarAssetId: users.avatarAssetId,
};

/** Default display name for a new account: the email's local part. */
export function defaultNameFromEmail(email: string): string {
  const local = email.slice(0, Math.max(0, email.lastIndexOf("@"))).trim();
  return (local || email).slice(0, 64);
}

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findById(userId: string): Promise<UserProfile | null> {
    const rows = await this.db.select(profileColumns).from(users).where(eq(users.id, userId));
    return rows[0] ?? null;
  }

  /** Email comparison is case-insensitive (citext). */
  async findByEmail(email: string): Promise<UserProfile | null> {
    const rows = await this.db.select(profileColumns).from(users).where(eq(users.email, email));
    return rows[0] ?? null;
  }

  /** Returns the account for an email, creating it with a default name and the given locale. */
  async findOrCreateByEmail(email: string, locale: Locale | null): Promise<UserProfile> {
    const created = await this.db
      .insert(users)
      .values({ email, name: defaultNameFromEmail(email), locale })
      .onConflictDoNothing({ target: users.email })
      .returning(profileColumns);
    const user = created[0] ?? (await this.findByEmail(email));
    if (!user) throw new Error("User vanished right after an email conflict");
    return user;
  }

  async setLocale(userId: string, locale: Locale): Promise<Locale> {
    const updated = await this.db
      .update(users)
      .set({ locale })
      .where(eq(users.id, userId))
      .returning({ locale: users.locale });
    if (updated.length === 0) throw new NotFoundError("User not found");
    return locale;
  }
}
