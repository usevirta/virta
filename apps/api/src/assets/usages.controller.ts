import { Controller, Get, Inject, Param } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { UsagesService, type AssetUsagesDto } from "./usages.service";

@Controller("projects/:id/asset-usages")
export class UsagesController {
  constructor(@Inject(UsagesService) private readonly usages: UsagesService) {}

  /** Where the project uses each asset (pages, components, image nodes, icon sets). */
  @Get()
  list(
    @Param("id", new ZodValidationPipe(z.uuid())) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<AssetUsagesDto> {
    return this.usages.usages(projectId, userId);
  }
}
