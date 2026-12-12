import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ShareAccess } from "../share-links/share-context";
import { CommentsService } from "./comments.service";
import { CommentInput, CommentRoute, ReactionRoute, ThreadRoute } from "./contracts";
import type { z } from "zod";
@ShareAccess()
@Controller("projects/:projectId/threads/:threadId/comments")
export class CommentsController {
  constructor(@Inject(CommentsService) private readonly comments: CommentsService) {}
  @Post()
  reply(
    @Param(new ZodValidationPipe(ThreadRoute)) route: ThreadRoute,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(CommentInput)) input: z.infer<typeof CommentInput>,
  ) {
    return this.comments.post(route.projectId, user, {
      threadId: route.threadId,
      body: input.body,
    });
  }
  @Patch(":commentId")
  @HttpCode(204)
  edit(
    @Param(new ZodValidationPipe(CommentRoute)) route: CommentRoute,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(CommentInput)) input: z.infer<typeof CommentInput>,
  ) {
    return this.comments.change(route, user, { kind: "edit", body: input.body });
  }
  @Delete(":commentId")
  @HttpCode(204)
  remove(
    @Param(new ZodValidationPipe(CommentRoute)) route: CommentRoute,
    @CurrentUser() user: string,
  ) {
    return this.comments.change(route, user, { kind: "delete" });
  }
  @Put(":commentId/reactions/:emoji")
  @HttpCode(204)
  react(
    @Param(new ZodValidationPipe(ReactionRoute)) route: z.infer<typeof ReactionRoute>,
    @CurrentUser() user: string,
  ) {
    return this.comments.change(route, user, { kind: "reaction", emoji: route.emoji, add: true });
  }
  @Delete(":commentId/reactions/:emoji")
  @HttpCode(204)
  unreact(
    @Param(new ZodValidationPipe(ReactionRoute)) route: z.infer<typeof ReactionRoute>,
    @CurrentUser() user: string,
  ) {
    return this.comments.change(route, user, { kind: "reaction", emoji: route.emoji, add: false });
  }
}
