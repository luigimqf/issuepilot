// Storage a partir do ambiente (.env.example). O fake só existe em teste, como o de integrações:
// `STORAGE_PROVIDER=fake` fora de `NODE_ENV=test` impede a subida.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSystemDocumentStorage } from "./file-system.js";
import { createS3Client, S3DocumentStorage, type S3StorageEnv } from "./s3.js";
import type { DocumentStorage } from "./storage.js";

export type StorageEnv = S3StorageEnv &
  Partial<Record<"STORAGE_PROVIDER" | "STORAGE_FAKE_DIR" | "S3_BUCKET" | "NODE_ENV", string>>;

/** Pasta do storage fake quando `STORAGE_FAKE_DIR` não está definida. */
export const DEFAULT_STORAGE_FAKE_DIR = join(tmpdir(), "issue-pilot-storage");

export function createDocumentStorage(env: StorageEnv): DocumentStorage {
  const provider = env.STORAGE_PROVIDER || "s3";
  if (provider === "fake") {
    if (env.NODE_ENV !== "test") {
      throw new Error("STORAGE_PROVIDER=fake só é aceito com NODE_ENV=test.");
    }
    return new FileSystemDocumentStorage(env.STORAGE_FAKE_DIR || DEFAULT_STORAGE_FAKE_DIR);
  }
  if (provider !== "s3") {
    throw new Error(`STORAGE_PROVIDER desconhecido: "${provider}" (use "s3" ou "fake").`);
  }
  if (!env.S3_BUCKET) throw new Error("Variável S3_BUCKET não definida (veja .env.example).");
  return new S3DocumentStorage({ bucket: env.S3_BUCKET, client: createS3Client(env) });
}
