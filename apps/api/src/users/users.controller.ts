import { Body, Controller, Inject, Patch, UseGuards } from "@nestjs/common";
import { SUPPORTED_LOCALES } from "@virta/schema";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { UsersService } from "./users.service";

export const SetLocaleBody = z.object({ locale: z.enum(SUPPORTED_LOCALES) }).strict();

@Controller("me")
@UseGuards(AuthGuard)
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Patch("locale")
  async setLocale(
    @Body(new ZodValidationPipe(SetLocaleBody)) body: z.infer<typeof SetLocaleBody>,
    @CurrentUser() userId: string,
  ): Promise<z.infer<typeof SetLocaleBody>> {
    return { locale: await this.users.setLocale(userId, body.locale) };
  }
}
