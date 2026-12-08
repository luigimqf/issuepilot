// Storage dos documentos (feature 006): adapter S3 com cliente simulado (sem rede), storage em arquivo e fábrica.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createDocumentStorage,
  FileSystemDocumentStorage,
  S3DocumentStorage,
  StorageUnavailableError,
  type S3Client,
} from "../src/index.js";

const KEY =
  "tenants/0193a1b2-0000-7000-8000-000000000001/knowledge/0193a1b2-0000-7000-8000-000000000002/1";
const bytes = (value: string) => new TextEncoder().encode(value);

function stubS3(objects = new Map<string, Uint8Array>()) {
  const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client: S3Client = {
    send: async (command) => {
      const name = command.constructor.name;
      const input = command.input as unknown as Record<string, unknown>;
      commands.push({ name, input });
      if (name === "PutObjectCommand") {
        objects.set(String(input.Key), input.Body as Uint8Array);
        return {};
      }
      const body = objects.get(String(input.Key));
      if (!body) throw Object.assign(new Error("NoSuchKey: chave secreta"), { name: "NoSuchKey" });
      return { Body: { transformToByteArray: async () => body } };
    },
  };
  return { client, commands, objects };
}

describe("S3DocumentStorage", () => {
  it("put manda bucket, chave, corpo e tipo de conteúdo; get devolve os bytes", async () => {
    const { client, commands } = stubS3();
    const storage = new S3DocumentStorage({ bucket: "issue-pilot-knowledge", client });
    await storage.put(KEY, bytes("%PDF-1.4"), "application/pdf");
    expect(commands[0]).toEqual({
      name: "PutObjectCommand",
      input: {
        Bucket: "issue-pilot-knowledge",
        Key: KEY,
        Body: bytes("%PDF-1.4"),
        ContentType: "application/pdf",
      },
    });
    expect(await storage.get(KEY)).toEqual(bytes("%PDF-1.4"));
    expect(commands[1]).toEqual({
      name: "GetObjectCommand",
      input: { Bucket: "issue-pilot-knowledge", Key: KEY },
    });
  });

  it("falha do S3 vira indisponibilidade, sem a mensagem original", async () => {
    const { client } = stubS3();
    const storage = new S3DocumentStorage({ bucket: "b", client });
    const error = await storage.get(KEY).catch((e) => e);
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.message).not.toContain("chave secreta");
  });
});

describe("FileSystemDocumentStorage", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "ip-storage-"));

  it("grava e lê pela mesma chave, inclusive de outra instância na mesma pasta", async () => {
    const root = dir();
    await new FileSystemDocumentStorage(root).put(KEY, bytes("# Guia"), "text/markdown");
    expect(await new FileSystemDocumentStorage(root).get(KEY)).toEqual(bytes("# Guia"));
  });

  it("chave inexistente vira indisponibilidade", async () => {
    await expect(new FileSystemDocumentStorage(dir()).get(KEY)).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it("recusa chave que sai da pasta", async () => {
    const storage = new FileSystemDocumentStorage(dir());
    await expect(storage.put("../fora", bytes("x"), "text/markdown")).rejects.toThrow();
    await expect(storage.get("tenants/../../fora")).rejects.toThrow();
    await expect(storage.put("/etc/passwd", bytes("x"), "text/markdown")).rejects.toThrow();
  });
});

describe("createDocumentStorage", () => {
  it("padrão: S3, com o bucket do ambiente", () => {
    expect(createDocumentStorage({ S3_BUCKET: "issue-pilot-knowledge" })).toBeInstanceOf(
      S3DocumentStorage,
    );
    expect(() => createDocumentStorage({})).toThrow("S3_BUCKET");
  });

  it("fake só com NODE_ENV=test", () => {
    expect(createDocumentStorage({ STORAGE_PROVIDER: "fake", NODE_ENV: "test" })).toBeInstanceOf(
      FileSystemDocumentStorage,
    );
    expect(() =>
      createDocumentStorage({ STORAGE_PROVIDER: "fake", NODE_ENV: "production" }),
    ).toThrow("STORAGE_PROVIDER=fake só é aceito com NODE_ENV=test.");
  });

  it("provedor desconhecido é recusado", () => {
    expect(() => createDocumentStorage({ STORAGE_PROVIDER: "gcs" })).toThrow("STORAGE_PROVIDER");
  });
});
