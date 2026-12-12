import { Body, Controller, Header, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { can } from "@virta/schema";
import { DomainError, ForbiddenError } from "@virta/schema/errors";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ProjectsService } from "../projects/projects.service";

const KEY = /^[A-Za-z0-9]{1,128}$/;
const FILE_PATH = /^\/(?:file|design)\/([A-Za-z0-9]{1,128})(?:\/|$)/;
const FileKey = z
  .string()
  .trim()
  .max(2048)
  .transform((input, ctx) => {
    if (KEY.test(input)) return input;
    if (URL.canParse(input)) {
      const url = new URL(input);
      const key = FILE_PATH.exec(url.pathname)?.[1];
      if (
        key &&
        ["https://figma.com", "https://www.figma.com"].includes(url.origin) &&
        !url.username &&
        !url.password
      )
        return key;
    }
    ctx.addIssue({ code: "custom", message: "Invalid Figma file URL or key" });
    return z.NEVER;
  });

export const ImportBody = z.object({
  file: FileKey,
  token: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[!-~]+$/),
});

const MAX_BYTES = 5 * 1024 * 1024;
const unavailable = () => new DomainError("figma_unavailable", "Figma variables unavailable");
const tooLarge = () => new DomainError("figma_too_large", "Figma variables exceed the size limit");

@Controller("projects/:id/figma/variables")
export class FigmaImportController {
  constructor(
    @Inject(ProjectsService) private readonly projects: Pick<ProjectsService, "get">,
    @Inject(RateLimiter) private readonly limiter: Pick<RateLimiter, "hit">,
  ) {}

  @Post()
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async importVariables(
    @Param("id", new ZodValidationPipe(z.uuid())) projectId: string,
    @Body(new ZodValidationPipe(ImportBody)) body: z.infer<typeof ImportBody>,
    @CurrentUser() userId: string,
  ): Promise<unknown> {
    const { role } = await this.projects.get(projectId, userId);
    if (!can(role, "editProject")) throw new ForbiddenError();
    await this.limiter.hit({ key: `figma-import:${userId}`, limit: 10, windowSeconds: 60 });

    const controller = new AbortController();
    try {
      const response = await fetch(`https://api.figma.com/v1/files/${body.file}/variables/local`, {
        headers: { "X-Figma-Token": body.token },
        redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (response.status === 403)
        throw new DomainError("figma_token_denied", "Figma denied access");
      if (response.status === 404)
        throw new DomainError("figma_file_missing", "Figma file not found");
      if (response.status === 429)
        throw new DomainError("figma_rate_limited", "Figma rate limit reached");
      if (!response.ok || !response.body) throw unavailable();
      if (Number(response.headers.get("content-length")) > MAX_BYTES) throw tooLarge();

      const chunks: Uint8Array[] = [];
      let size = 0;
      const stream: ReadableStream<Uint8Array> = response.body;
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) throw tooLarge();
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown;
    } catch (error) {
      // Upstream errors and JSON parser messages can contain credentials or response excerpts.
      if (error instanceof DomainError) throw error;
      throw unavailable();
    } finally {
      controller.abort();
    }
  }
}
