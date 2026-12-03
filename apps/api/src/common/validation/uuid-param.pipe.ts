import { Injectable, type PipeTransform } from "@nestjs/common";
import { ApiError } from "../errors/api-error.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Id de rota que não é uuid → 404, igual a um recurso inexistente (não revela o formato). */
@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!UUID.test(value)) throw ApiError.notFound();
    return value.toLowerCase();
  }
}

export const uuidParam = new UuidParamPipe();
