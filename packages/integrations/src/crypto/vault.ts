// Envelope encryption das credenciais de integração (Q13; specs/constitution.md §5).
// Uma chave de dados AES-256 por tenant, cifrada pela chave-mestra (KMS ou local). As credenciais são
// cifradas com AES-256-GCM, com o tenant como dado autenticado: um blob de um tenant não abre em outro.
// A chave de dados em claro só existe em memória durante a operação; nunca é gravada nem logada.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface GeneratedDataKey {
  plaintext: Buffer;
  encrypted: Buffer;
}

/** Chave-mestra que cifra as chaves de dados. `ref` é gravado junto (ARN/alias do KMS ou `local`). */
export interface MasterKeyProvider {
  readonly ref: string;
  generateDataKey(tenantId: string): Promise<GeneratedDataKey>;
  decryptDataKey(tenantId: string, encrypted: Buffer): Promise<Buffer>;
}

export interface StoredDataKey {
  encryptedDataKey: Buffer;
  masterKeyRef: string;
}

/** Onde a chave de dados cifrada do tenant fica (na API: `tenant_data_keys`, dentro da transação). */
export interface DataKeyStore {
  find(tenantId: string): Promise<StoredDataKey | null>;
  /** Grava se ainda não houver; devolve a que ficou valendo (outra gravação pode ter vencido a corrida). */
  insertIfAbsent(tenantId: string, key: StoredDataKey): Promise<StoredDataKey>;
}

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM: [versão 1 byte][iv 12][tag 16][texto cifrado]. */
export function sealBytes(key: Buffer, plaintext: Buffer, aad: string): Buffer {
  if (key.length !== 32) throw new Error("Chave AES-256 inválida: esperado 32 bytes.");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

export function openBytes(key: Buffer, sealed: Buffer, aad: string): Buffer {
  if (key.length !== 32) throw new Error("Chave AES-256 inválida: esperado 32 bytes.");
  if (sealed.length < 1 + IV_BYTES + TAG_BYTES || sealed[0] !== VERSION) {
    throw new Error("Conteúdo cifrado em formato desconhecido.");
  }
  const iv = sealed.subarray(1, 1 + IV_BYTES);
  const tag = sealed.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(sealed.subarray(1 + IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]);
}

const credentialsAad = (tenantId: string) => `issue-pilot:credentials:${tenantId}`;

export class CredentialVault {
  constructor(private readonly masterKey: MasterKeyProvider) {}

  /** Cifra um valor JSON com a chave de dados do tenant (criada na primeira gravação). */
  async seal(store: DataKeyStore, tenantId: string, value: unknown): Promise<Buffer> {
    const dataKey = await this.dataKey(store, tenantId, { create: true });
    try {
      return sealBytes(
        dataKey,
        Buffer.from(JSON.stringify(value), "utf8"),
        credentialsAad(tenantId),
      );
    } finally {
      dataKey.fill(0);
    }
  }

  async open<T>(store: DataKeyStore, tenantId: string, sealed: Buffer): Promise<T> {
    const dataKey = await this.dataKey(store, tenantId, { create: false });
    try {
      return JSON.parse(openBytes(dataKey, sealed, credentialsAad(tenantId)).toString("utf8")) as T;
    } finally {
      dataKey.fill(0);
    }
  }

  private async dataKey(
    store: DataKeyStore,
    tenantId: string,
    opts: { create: boolean },
  ): Promise<Buffer> {
    const existing = await store.find(tenantId);
    if (existing) return this.decrypt(tenantId, existing);
    if (!opts.create)
      throw new Error("O tenant não tem chave de dados: nada foi cifrado para ele.");
    const generated = await this.masterKey.generateDataKey(tenantId);
    const stored = await store.insertIfAbsent(tenantId, {
      encryptedDataKey: generated.encrypted,
      masterKeyRef: this.masterKey.ref,
    });
    if (stored.encryptedDataKey.equals(generated.encrypted)) return generated.plaintext;
    generated.plaintext.fill(0);
    return this.decrypt(tenantId, stored);
  }

  private decrypt(tenantId: string, stored: StoredDataKey): Promise<Buffer> {
    if (stored.masterKeyRef !== this.masterKey.ref) {
      throw new Error(
        `A chave de dados do tenant foi cifrada por outra chave-mestra (${stored.masterKeyRef}); confira KMS_PROVIDER/KMS_KEY_ID.`,
      );
    }
    return this.masterKey.decryptDataKey(tenantId, stored.encryptedDataKey);
  }
}
