import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ShareAccess } from "../share-links/share-context";
import { CommentsService } from "./comments.service";
import { ThreadInput, ThreadRoute, Route, Filters, Status } from "./contracts";

@ShareAccess()
@Controller("projects/:projectId/threads")
export class ThreadsController {
  constructor(@Inject(CommentsService) private readonly comments: CommentsService) {}
  @Get()
  list(
    @Param(new ZodValidationPipe(Route)) route: z.infer<typeof Route>,
    @CurrentUser() user: string,
    @Query(new ZodValidationPipe(Filters)) filters: Filters,
  ) {
    return this.comments.list(route.projectId, user, filters);
  }
  @Post()
  create(
    @Param(new ZodValidationPipe(Route)) route: z.infer<typeof Route>,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(ThreadInput)) input: ThreadInput,
  ) {
    return this.comments.post(route.projectId, user, input);
  }
  @Get("people")
  people(
    @Param(new ZodValidationPipe(Route)) route: z.infer<typeof Route>,
    @CurrentUser() user: string,
  ) {
    return this.comments.people(route.projectId, user);
  }
  @Get(":threadId")
  get(@Param(new ZodValidationPipe(ThreadRoute)) route: ThreadRoute, @CurrentUser() user: string) {
    return this.comments.get(route, user);
  }
  @Patch(":threadId")
  status(
    @Param(new ZodValidationPipe(ThreadRoute)) route: ThreadRoute,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(Status)) input: z.infer<typeof Status>,
  ) {
    return this.comments.status(route, user, input.status);
  }
  @Put(":threadId/read")
  @HttpCode(204)
  read(@Param(new ZodValidationPipe(ThreadRoute)) route: ThreadRoute, @CurrentUser() user: string) {
    return this.comments.read(route, user);
  }
}
