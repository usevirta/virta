import { Controller, Get, Inject, Param, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  AUDIT_DEFAULT_LIMIT,
  AUDIT_MAX_LIMIT,
  AuditService,
  type AuditPage,
} from "./audit.service";

export const WorkspaceIdParam = z.uuid();

export const AuditListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(AUDIT_MAX_LIMIT).default(AUDIT_DEFAULT_LIMIT),
  cursor: z.string().min(1).max(256).optional(),
});

@Controller("workspaces/:id/audit")
@UseGuards(AuthGuard)
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) workspaceId: string,
    @Query(new ZodValidationPipe(AuditListQuery)) query: z.infer<typeof AuditListQuery>,
    @CurrentUser() userId: string,
  ): Promise<AuditPage> {
    return this.audit.listForAdmin(workspaceId, userId, query);
  }
}
