import { Controller, Get, Header, Inject, Param } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user";
import { uuid } from "./versions.controller";
import { VersionsService } from "./versions.service";
@Controller("projects/:id/versions/:version/state")
export class StateController {
  constructor(@Inject(VersionsService) private readonly service: VersionsService) {}
  @Get()
  @Header("Cache-Control", "private, no-store")
  state(
    @Param("id", uuid) id: string,
    @Param("version", uuid) version: string,
    @CurrentUser() user: string,
  ) {
    return this.service.state(id, version, user);
  }
}
