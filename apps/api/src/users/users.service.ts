import { Inject, Injectable } from "@nestjs/common";
import { users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { eq } from "drizzle-orm";
import { DB } from "../db/db.module";
import type { Locale } from "@virta/schema";

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Db) {}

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
