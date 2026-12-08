// Recebe o arquivo do multipart em memória (até 20 MB) e troca o erro de tamanho do multer pelo 413 com o
// texto da spec. O guard de permissão roda antes: quem não pode enviar nem chega a mandar o arquivo.
import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { KNOWLEDGE_MAX_FILE_BYTES, KNOWLEDGE_MESSAGES } from "@issue-pilot/contracts";
import { ApiError } from "../../common/errors/api-error.js";

/** Arquivo recebido pelo multer com armazenamento em memória. */
export interface UploadedKnowledgeFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

const MulterFileInterceptor = FileInterceptor("file", {
  limits: { fileSize: KNOWLEDGE_MAX_FILE_BYTES, files: 1 },
});

@Injectable()
export class KnowledgeUploadInterceptor implements NestInterceptor {
  private readonly inner = new MulterFileInterceptor();

  async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await this.inner.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", KNOWLEDGE_MESSAGES.tooLarge);
      }
      throw error;
    }
  }
}

/** Caractere que o decodificador põe no lugar de bytes que não formam UTF-8 válido. */
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

/** Nome do arquivo como o usuário o vê: o multer lê o cabeçalho como latin1; nomes com acento vêm em UTF-8. */
export function originalFileName(file: UploadedKnowledgeFile): string {
  const name = Buffer.from(file.originalname, "latin1").toString("utf8");
  return (name.includes(REPLACEMENT_CHARACTER) ? file.originalname : name).trim();
}
