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
  UseGuards,
} from "@nestjs/common";
import { WORKSPACE_ROLES } from "@virta/schema";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { MembersService, type MemberDto } from "./members.service";
import { WorkspaceIdParam } from "./workspaces.controller";

export const UserIdParam = z.uuid();
const Role = z.enum(WORKSPACE_ROLES);

export const AddMemberBody = z.object({ email: z.email().max(254), role: Role }).strict();
export const ChangeRoleBody = z.object({ role: Role }).strict();

@Controller("workspaces/:id/members")
@UseGuards(AuthGuard)
export class MembersController {
  constructor(@Inject(MembersService) private readonly members: MembersService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<MemberDto[]> {
    return this.members.list(id, userId);
  }

  @Post()
  @HttpCode(201)
  add(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Body(new ZodValidationPipe(AddMemberBody)) body: z.infer<typeof AddMemberBody>,
    @CurrentUser() userId: string,
  ): Promise<MemberDto> {
    return this.members.add(id, userId, body);
  }

  @Patch(":userId")
  changeRole(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Param("userId", new ZodValidationPipe(UserIdParam)) targetId: string,
    @Body(new ZodValidationPipe(ChangeRoleBody)) body: z.infer<typeof ChangeRoleBody>,
    @CurrentUser() userId: string,
  ): Promise<MemberDto> {
    return this.members.changeRole(id, userId, targetId, body.role);
  }

  @Delete(":userId")
  @HttpCode(204)
  async remove(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Param("userId", new ZodValidationPipe(UserIdParam)) targetId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    await this.members.remove(id, userId, targetId);
  }
}
