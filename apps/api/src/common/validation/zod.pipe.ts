import { Injectable, type PipeTransform } from "@nestjs/common";
import type { z } from "zod";
import { ApiError } from "../errors/api-error.js";

/**
 * Valida a entrada na borda com um schema de @issue-pilot/contracts.
 * Falha → 400 VALIDATION_ERROR; `message` é a primeira mensagem (textos da spec), `details` lista todas.
 */
@Injectable()
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    throw ApiError.validation(details[0]?.message ?? "Dados inválidos.", details);
  }
}
