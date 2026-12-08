// Adapter S3 (AWS S3 em produção; MinIO no docker compose). Único lugar do monorepo que importa o SDK do S3.
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client as AwsS3Client,
  type GetObjectCommandInput,
  type PutObjectCommandInput,
} from "@aws-sdk/client-s3";
import { StorageUnavailableError, type DocumentStorage } from "./storage.js";

/** O que o adapter usa do SDK (os testes passam um cliente simulado, sem rede). */
export interface S3Client {
  send(command: {
    input: PutObjectCommandInput | GetObjectCommandInput;
  }): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }>;
}

export interface S3StorageEnv {
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
}

/** Cliente do SDK a partir do ambiente. Com `S3_ENDPOINT` (MinIO), usa endereçamento por caminho. */
export function createS3Client(env: S3StorageEnv): S3Client {
  const client = new AwsS3Client({
    region: env.S3_REGION || "us-east-1",
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
    // Sem chaves no ambiente (produção), vale a cadeia padrão do SDK (papel da tarefa no ECS).
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          },
        }
      : {}),
  });
  return { send: (command) => client.send(command as never) as ReturnType<S3Client["send"]> };
}

export class S3DocumentStorage implements DocumentStorage {
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(options: { bucket: string; client: S3Client }) {
    this.bucket = options.bucket;
    this.client = options.client;
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    } catch {
      throw new StorageUnavailableError("put");
    }
  }

  async get(key: string): Promise<Uint8Array> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (!response.Body) throw new Error("sem corpo");
      return await response.Body.transformToByteArray();
    } catch {
      throw new StorageUnavailableError("get");
    }
  }
}
