import { Body, Controller, Inject, Patch } from "@nestjs/common";
import { UiPrefsPatch, type UiPrefs } from "@virta/schema";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { UsersService } from "./users.service";

/** Interface preferences of the signed-in user; `GET /auth/me` returns them as `uiPrefs`. */
@Controller("me")
export class PreferencesController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Patch("preferences")
  async update(
    @Body(new ZodValidationPipe(UiPrefsPatch)) body: UiPrefsPatch,
    @CurrentUser() userId: string,
  ): Promise<UiPrefs> {
    return this.users.setUiPrefs(userId, body);
  }
}
