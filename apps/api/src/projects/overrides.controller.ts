import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put } from "@nestjs/common";
import { PROJECT_OVERRIDE_ROLES } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { OverridesService, type OverrideDto } from "./overrides.service";

const IdParam = z.uuid();

export const SetOverrideBody = z.object({ role: z.enum(PROJECT_OVERRIDE_ROLES) }).strict();

@Controller("projects/:id/overrides")
export class OverridesController {
  constructor(@Inject(OverridesService) private readonly overrides: OverridesService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<OverrideDto[]> {
    return this.overrides.list(id, userId);
  }

  @Put(":userId")
  set(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Param("userId", new ZodValidationPipe(IdParam)) targetId: string,
    @Body(new ZodValidationPipe(SetOverrideBody)) body: z.infer<typeof SetOverrideBody>,
    @CurrentUser() userId: string,
  ): Promise<OverrideDto> {
    return this.overrides.set(id, userId, targetId, body.role);
  }

  @Delete(":userId")
  @HttpCode(204)
  async clear(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Param("userId", new ZodValidationPipe(IdParam)) targetId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    await this.overrides.clear(id, userId, targetId);
  }
}
