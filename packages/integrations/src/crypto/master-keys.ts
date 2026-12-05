// Chaves-mestras: `local` (desenvolvimento e testes, LOCAL_MASTER_KEY) e `aws` (staging/produção, AWS KMS).
import { randomBytes } from "node:crypto";
import { openBytes, sealBytes, type GeneratedDataKey, type MasterKeyProvider } from "./vault.js";

const dataKeyAad = (tenantId: string) => `issue-pilot:data-key:${tenantId}`;

/**
 * Chave-mestra local: AES-256-GCM com a LOCAL_MASTER_KEY (32 bytes em base64). Só para desenvolvimento e
 * testes; em staging/produção use o KMS (KMS_PROVIDER=aws).
 */
export class LocalMasterKeyProvider implements MasterKeyProvider {
  readonly ref = "local";
  private readonly key: Buffer;

  constructor(base64Key: string) {
    const key = Buffer.from(base64Key, "base64");
    if (key.length !== 32) {
      throw new Error(
        "LOCAL_MASTER_KEY inválida: gere 32 bytes em base64 (openssl rand -base64 32).",
      );
    }
    this.key = key;
  }

  async generateDataKey(tenantId: string): Promise<GeneratedDataKey> {
    const plaintext = randomBytes(32);
    return { plaintext, encrypted: sealBytes(this.key, plaintext, dataKeyAad(tenantId)) };
  }

  async decryptDataKey(tenantId: string, encrypted: Buffer): Promise<Buffer> {
    return openBytes(this.key, encrypted, dataKeyAad(tenantId));
  }
}

/** O mínimo do cliente do KMS que usamos (o SDK real ou um falso nos testes). */
export interface KmsClientLike {
  send(command: unknown): Promise<unknown>;
}

export interface AwsKmsConfig {
  keyId: string;
  region: string;
  /** Injetável nos testes; sem ele, o SDK é carregado sob demanda. */
  client?: KmsClientLike;
}

/**
 * AWS KMS: `GenerateDataKey` (AES_256) e `Decrypt`, com o tenant no contexto de criptografia: uma chave de
 * dados só abre para o tenant dono dela (e o CloudTrail registra qual tenant).
 */
export class AwsKmsMasterKeyProvider implements MasterKeyProvider {
  readonly ref: string;
  private sdk?: Promise<{ client: KmsClientLike; kms: typeof import("@aws-sdk/client-kms") }>;

  constructor(private readonly config: AwsKmsConfig) {
    if (!config.keyId)
      throw new Error("KMS_KEY_ID não definido (obrigatório com KMS_PROVIDER=aws).");
    this.ref = config.keyId;
  }

  private load() {
    this.sdk ??= import("@aws-sdk/client-kms").then((kms) => ({
      kms,
      client: this.config.client ?? new kms.KMSClient({ region: this.config.region }),
    }));
    return this.sdk;
  }

  async generateDataKey(tenantId: string): Promise<GeneratedDataKey> {
    const { client, kms } = await this.load();
    const result = (await client.send(
      new kms.GenerateDataKeyCommand({
        KeyId: this.config.keyId,
        KeySpec: "AES_256",
        EncryptionContext: { tenant_id: tenantId },
      }),
    )) as { Plaintext?: Uint8Array; CiphertextBlob?: Uint8Array };
    if (!result.Plaintext || !result.CiphertextBlob)
      throw new Error("O KMS não devolveu a chave de dados.");
    return {
      plaintext: Buffer.from(result.Plaintext),
      encrypted: Buffer.from(result.CiphertextBlob),
    };
  }

  async decryptDataKey(tenantId: string, encrypted: Buffer): Promise<Buffer> {
    const { client, kms } = await this.load();
    const result = (await client.send(
      new kms.DecryptCommand({
        KeyId: this.config.keyId,
        CiphertextBlob: encrypted,
        EncryptionContext: { tenant_id: tenantId },
      }),
    )) as { Plaintext?: Uint8Array };
    if (!result.Plaintext) throw new Error("O KMS não devolveu a chave de dados.");
    return Buffer.from(result.Plaintext);
  }
}

export type MasterKeyConfig =
  | { provider: "local"; localMasterKey: string }
  | { provider: "aws"; keyId: string; region: string };

/**
 * Configuração da chave-mestra a partir do ambiente, igual para a API e o worker: `KMS_PROVIDER` `local`
 * (padrão) ou `aws`; qualquer outro valor é recusado na subida. A chave em si só é validada no primeiro uso.
 */
export function masterKeyConfigFromEnv(env: Record<string, string | undefined>): MasterKeyConfig {
  const provider = env.KMS_PROVIDER || "local";
  if (provider === "aws") {
    return { provider: "aws", keyId: env.KMS_KEY_ID ?? "", region: env.AWS_REGION || "sa-east-1" };
  }
  if (provider === "local")
    return { provider: "local", localMasterKey: env.LOCAL_MASTER_KEY ?? "" };
  throw new Error(`KMS_PROVIDER desconhecido: ${provider} (use local ou aws).`);
}

export function createMasterKeyProvider(config: MasterKeyConfig): MasterKeyProvider {
  return config.provider === "aws"
    ? new AwsKmsMasterKeyProvider({ keyId: config.keyId, region: config.region })
    : new LocalMasterKeyProvider(config.localMasterKey);
}

/**
 * Chave-mestra criada no primeiro uso: a API sobe sem `LOCAL_MASTER_KEY`/`KMS_KEY_ID` e só a criptografia
 * falha (com a mensagem que diz qual variável falta).
 */
export class LazyMasterKeyProvider implements MasterKeyProvider {
  private inner?: MasterKeyProvider;

  constructor(private readonly config: MasterKeyConfig) {}

  private get provider(): MasterKeyProvider {
    return (this.inner ??= createMasterKeyProvider(this.config));
  }

  get ref(): string {
    return this.provider.ref;
  }

  async generateDataKey(tenantId: string): Promise<GeneratedDataKey> {
    return this.provider.generateDataKey(tenantId);
  }

  async decryptDataKey(tenantId: string, encrypted: Buffer): Promise<Buffer> {
    return this.provider.decryptDataKey(tenantId, encrypted);
  }
}
