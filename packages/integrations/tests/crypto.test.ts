import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AwsKmsMasterKeyProvider,
  CredentialVault,
  LazyMasterKeyProvider,
  LocalMasterKeyProvider,
  masterKeyConfigFromEnv,
  openBytes,
  sealBytes,
  type DataKeyStore,
  type StoredDataKey,
} from "../src/index.js";

const masterKey = () => randomBytes(32).toString("base64");

/** Store em memória que imita `insert ... on conflict do nothing` + releitura. */
class MemoryStore implements DataKeyStore {
  readonly keys = new Map<string, StoredDataKey>();
  async find(tenantId: string) {
    return this.keys.get(tenantId) ?? null;
  }
  async insertIfAbsent(tenantId: string, key: StoredDataKey) {
    if (!this.keys.has(tenantId)) this.keys.set(tenantId, key);
    return this.keys.get(tenantId)!;
  }
}

describe("sealBytes/openBytes", () => {
  const key = randomBytes(32);

  it("ida e volta", () => {
    const sealed = sealBytes(key, Buffer.from("segredo"), "aad");
    expect(openBytes(key, sealed, "aad").toString()).toBe("segredo");
  });

  it("IV nunca se repete", () => {
    const ivs = new Set(
      Array.from({ length: 200 }, () =>
        sealBytes(key, Buffer.from("x"), "a").subarray(1, 13).toString("hex"),
      ),
    );
    expect(ivs.size).toBe(200);
  });

  it("chave errada, aad errado ou conteúdo alterado falham", () => {
    const sealed = sealBytes(key, Buffer.from("segredo"), "aad");
    expect(() => openBytes(randomBytes(32), sealed, "aad")).toThrow();
    expect(() => openBytes(key, sealed, "outro")).toThrow();
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => openBytes(key, tampered, "aad")).toThrow();
  });
});

describe("LocalMasterKeyProvider", () => {
  it("recusa chave que não tem 32 bytes", () => {
    expect(() => new LocalMasterKeyProvider("curta")).toThrow(/LOCAL_MASTER_KEY/);
  });

  it("chave de dados de um tenant não abre como de outro", async () => {
    const provider = new LocalMasterKeyProvider(masterKey());
    const { plaintext, encrypted } = await provider.generateDataKey("t1");
    expect((await provider.decryptDataKey("t1", encrypted)).equals(plaintext)).toBe(true);
    await expect(provider.decryptDataKey("t2", encrypted)).rejects.toThrow();
  });
});

describe("CredentialVault", () => {
  it("cria a chave de dados na primeira gravação e reaproveita depois", async () => {
    const store = new MemoryStore();
    const vault = new CredentialVault(new LocalMasterKeyProvider(masterKey()));
    const tenantId = randomUUID();
    const a = await vault.seal(store, tenantId, { accessToken: "a" });
    const firstKey = store.keys.get(tenantId)!.encryptedDataKey;
    const b = await vault.seal(store, tenantId, { accessToken: "b" });
    expect(store.keys.get(tenantId)!.encryptedDataKey.equals(firstKey)).toBe(true);
    expect(await vault.open(store, tenantId, a)).toEqual({ accessToken: "a" });
    expect(await vault.open(store, tenantId, b)).toEqual({ accessToken: "b" });
    expect(store.keys.get(tenantId)!.masterKeyRef).toBe("local");
  });

  it("o blob não contém o segredo em claro", async () => {
    const vault = new CredentialVault(new LocalMasterKeyProvider(masterKey()));
    const sealed = await vault.seal(new MemoryStore(), randomUUID(), {
      refreshToken: "segredo-123",
    });
    expect(sealed.toString("latin1")).not.toContain("segredo-123");
  });

  it("credencial de um tenant não abre com o tenant de outro", async () => {
    const store = new MemoryStore();
    const vault = new CredentialVault(new LocalMasterKeyProvider(masterKey()));
    const [t1, t2] = [randomUUID(), randomUUID()];
    const sealed = await vault.seal(store, t1, { accessToken: "a" });
    await vault.seal(store, t2, { accessToken: "b" });
    await expect(vault.open(store, t2, sealed)).rejects.toThrow();
  });

  it("corrida: se outra gravação criou a chave antes, usa a dela", async () => {
    const provider = new LocalMasterKeyProvider(masterKey());
    const vault = new CredentialVault(provider);
    const tenantId = randomUUID();
    const winner = await provider.generateDataKey(tenantId);
    const store = new MemoryStore();
    const racing: DataKeyStore = {
      find: async () => null, // a leitura aconteceu antes da outra gravação
      insertIfAbsent: async (id) => {
        store.keys.set(id, { encryptedDataKey: winner.encrypted, masterKeyRef: "local" });
        return store.keys.get(id)!;
      },
    };
    const sealed = await vault.seal(racing, tenantId, { accessToken: "x" });
    expect(
      openBytes(winner.plaintext, sealed, `issue-pilot:credentials:${tenantId}`).toString(),
    ).toBe(JSON.stringify({ accessToken: "x" }));
  });

  it("abrir sem chave de dados ou com outra chave-mestra falha com mensagem clara", async () => {
    const vault = new CredentialVault(new LocalMasterKeyProvider(masterKey()));
    await expect(vault.open(new MemoryStore(), randomUUID(), Buffer.alloc(40))).rejects.toThrow(
      /não tem chave de dados/,
    );
    const store = new MemoryStore();
    const tenantId = randomUUID();
    store.keys.set(tenantId, {
      encryptedDataKey: Buffer.alloc(40),
      masterKeyRef: "arn:aws:kms:outra",
    });
    await expect(vault.open(store, tenantId, Buffer.alloc(40))).rejects.toThrow(
      /outra chave-mestra/,
    );
  });
});

describe("AwsKmsMasterKeyProvider", () => {
  it("usa GenerateDataKey/Decrypt com AES_256 e o tenant no contexto", async () => {
    const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
    const plaintext = randomBytes(32);
    const client = {
      send: async (command: unknown) => {
        const c = command as { constructor: { name: string }; input: Record<string, unknown> };
        sent.push({ name: c.constructor.name, input: c.input });
        return c.constructor.name === "GenerateDataKeyCommand"
          ? { Plaintext: plaintext, CiphertextBlob: Buffer.from("blob") }
          : { Plaintext: plaintext };
      },
    };
    const provider = new AwsKmsMasterKeyProvider({
      keyId: "alias/issue-pilot",
      region: "sa-east-1",
      client,
    });
    const generated = await provider.generateDataKey("t1");
    expect(generated.encrypted.toString()).toBe("blob");
    expect((await provider.decryptDataKey("t1", generated.encrypted)).equals(plaintext)).toBe(true);
    expect(sent[0]).toEqual({
      name: "GenerateDataKeyCommand",
      input: {
        KeyId: "alias/issue-pilot",
        KeySpec: "AES_256",
        EncryptionContext: { tenant_id: "t1" },
      },
    });
    expect(sent[1]?.name).toBe("DecryptCommand");
    expect(sent[1]?.input.EncryptionContext).toEqual({ tenant_id: "t1" });
    expect(provider.ref).toBe("alias/issue-pilot");
  });

  it("exige KMS_KEY_ID", () => {
    expect(() => new AwsKmsMasterKeyProvider({ keyId: "", region: "sa-east-1" })).toThrow(
      /KMS_KEY_ID/,
    );
  });
});

describe("LazyMasterKeyProvider", () => {
  it("só valida a chave no primeiro uso", async () => {
    const lazy = new LazyMasterKeyProvider({ provider: "local", localMasterKey: "" });
    await expect(lazy.generateDataKey("t1")).rejects.toThrow(/LOCAL_MASTER_KEY/);
    const ok = new LazyMasterKeyProvider({ provider: "local", localMasterKey: masterKey() });
    const { plaintext, encrypted } = await ok.generateDataKey("t1");
    expect((await ok.decryptDataKey("t1", encrypted)).equals(plaintext)).toBe(true);
    expect(ok.ref).toBe("local");
  });
});

describe("masterKeyConfigFromEnv (API e worker)", () => {
  it("local por padrão; aws com KMS_KEY_ID e região padrão", () => {
    expect(masterKeyConfigFromEnv({ LOCAL_MASTER_KEY: "k" })).toEqual({
      provider: "local",
      localMasterKey: "k",
    });
    expect(masterKeyConfigFromEnv({ KMS_PROVIDER: "aws", KMS_KEY_ID: "alias/x" })).toEqual({
      provider: "aws",
      keyId: "alias/x",
      region: "sa-east-1",
    });
  });

  it("KMS_PROVIDER desconhecido é recusado (não cai em local sem avisar)", () => {
    expect(() => masterKeyConfigFromEnv({ KMS_PROVIDER: "gcp" })).toThrow(
      "KMS_PROVIDER desconhecido: gcp",
    );
  });
});
