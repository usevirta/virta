import { type PipeTransform } from "@nestjs/common";
import { ValidationError } from "@virta/schema/errors";
import type { z } from "zod";

export function toValidationError(error: z.ZodError): ValidationError {
  return new ValidationError(
    error.issues.map((issue) => ({
      path: issue.path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment)),
      code: issue.code,
      message: issue.message,
    })),
  );
}

/**
 * Parses input with zod and returns the parsed value.
 *
 * Always pass the schema explicitly: `@Body(new ZodValidationPipe(Schema))`
 * (same for @Query and @Param). Schemas are never inferred from the parameter
 * type, because that relies on decorator metadata, which esbuild-based runners
 * (tsx, Vitest) do not emit, so validation would silently be skipped there.
 */
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}

  transform(value: unknown): unknown {
    const result = this.schema.safeParse(value);
    if (!result.success) throw toValidationError(result.error);
    return result.data;
  }
}
