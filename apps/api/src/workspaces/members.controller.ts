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
import { AddMemberBody, ChangeRoleBody } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { MembersService, type MemberDto } from "./members.service";
import { WorkspaceIdParam } from "./workspaces.controller";

export const UserIdParam = z.uuid();
export { AddMemberBody, ChangeRoleBody };

@Controller("workspaces/:id/members")
export class MembersController {
  constructor(@Inject(MembersService) private readonly members: MembersService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<MemberDto[]> {
    return this.members.list(id, userId);
  }

  @Get("directory")
  directory(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() user: string,
  ) {
    return this.members.directory(id, user);
  }
  @Post(":userId/invites/:inviteId/resend")
  @HttpCode(204)
  async resend(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() user: string,
    @Param("userId", new ZodValidationPipe(UserIdParam)) target: string,
    @Param("inviteId", new ZodValidationPipe(z.uuid())) invite: string,
  ) {
    await this.members.resend(id, user, target, invite);
  }
  @Delete(":userId/invites/:inviteId")
  @HttpCode(204)
  async revoke(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() user: string,
    @Param("userId", new ZodValidationPipe(UserIdParam)) target: string,
    @Param("inviteId", new ZodValidationPipe(z.uuid())) invite: string,
  ) {
    await this.members.remove(id, user, target, "user", invite);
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
