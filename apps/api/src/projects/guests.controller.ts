import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { GUEST_PERMISSIONS } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { GuestsService, type GuestDto } from "./guests.service";

const IdParam = z.uuid();
const Permission = z.enum(GUEST_PERMISSIONS);

export const InviteGuestBody = z
  .object({ email: z.email().max(254), permission: Permission })
  .strict();
export const ChangeGuestBody = z.object({ permission: Permission }).strict();

@Controller("projects/:id/guests")
export class GuestsController {
  constructor(@Inject(GuestsService) private readonly guests: GuestsService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<GuestDto[]> {
    return this.guests.list(id, userId);
  }

  @Post()
  @HttpCode(201)
  invite(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Body(new ZodValidationPipe(InviteGuestBody)) body: z.infer<typeof InviteGuestBody>,
    @CurrentUser() userId: string,
  ): Promise<GuestDto> {
    return this.guests.invite(id, userId, body);
  }

  @Patch(":userId")
  changePermission(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Param("userId", new ZodValidationPipe(IdParam)) guestId: string,
    @Body(new ZodValidationPipe(ChangeGuestBody)) body: z.infer<typeof ChangeGuestBody>,
    @CurrentUser() userId: string,
  ): Promise<GuestDto> {
    return this.guests.changePermission(id, userId, guestId, body.permission);
  }

  @Delete(":userId")
  @HttpCode(204)
  async remove(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Param("userId", new ZodValidationPipe(IdParam)) guestId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    await this.guests.remove(id, userId, guestId);
  }
}
